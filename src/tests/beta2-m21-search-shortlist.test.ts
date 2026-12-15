import { execFileSync } from "node:child_process";
import { exportSessionShortlistWord } from "@/services/bank-word";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import { confirmQuestionAnnotation } from "@/services/question-capture-service";
import { recordQuestionResponses } from "@/services/question-response-service";

let runtimeRoot = "";
const cleanup = {
  questionIds: [] as string[],
  materialIds: [] as string[],
  studentIds: [] as string[],
  semesterIds: [] as string[],
};

beforeEach(async () => {
  cleanup.questionIds = [];
  cleanup.materialIds = [];
  cleanup.studentIds = [];
  cleanup.semesterIds = [];
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m21-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
    if (cleanup.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.question.deleteMany({ where: { id: { in: cleanup.questionIds } } });
    }
    if (cleanup.materialIds.length > 0) {
      await prisma.sourceMaterial.deleteMany({ where: { id: { in: cleanup.materialIds } } });
    }
    if (cleanup.studentIds.length > 0) {
      await prisma.student.deleteMany({ where: { id: { in: cleanup.studentIds } } });
    }
    if (cleanup.semesterIds.length > 0) {
      await prisma.classSession.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.class.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.semester.deleteMany({ where: { id: { in: cleanup.semesterIds } } });
    }
  } finally {
    vi.unstubAllEnvs();
    if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true });
  }
});

async function seedMaterial(title: string, suffix: string) {
  const bytes = Buffer.from(`%PDF-1.4 ${title}-${suffix}`);
  const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      title,
      sourceKind: "pdf",
      fileAssetId: asset.id,
      mimeType: "application/pdf",
      pageCount: 1,
    },
  });
  cleanup.materialIds.push(material.id);
  return material;
}

async function seedQuestion(materialId: string, questionNo: string, stemText: string) {
  const q = await prisma.question.create({
    data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
  });
  const v = await prisma.questionVersion.create({
    data: {
      questionId: q.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText,
      optionsJson: "[]",
      answerText: "略",
      analysisText: "合成解析",
      createdBy: "teacher",
    },
  });
  const updatedQ = await prisma.question.update({ where: { id: q.id }, data: { currentVersionId: v.id } });
  await prisma.questionSourceAppearance.create({
    data: {
      materialId,
      questionId: q.id,
      locatorFingerprint: `m21-${materialId}-${questionNo}`,
      questionNo,
      pageStart: 1,
      pageEnd: 1,
      regionsJson: JSON.stringify([{ page: 1, x: 10, y: 10, w: 100, h: 60 }]),
    },
  });
  cleanup.questionIds.push(q.id);
  return updatedQ;
}

describe("M2.1 hard-exclusion search, annotation lifecycle, and shortlist ordering", () => {
  it("executes hard-exclusion search with prerequisite verification and shortfall accounting", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `m21-sem-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({ data: { semesterId: sem.id, code: `M21-${suffix}`, name: "M21班" } });
    const pastSession = await prisma.classSession.create({
      data: { code: `20990501${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-05-01", classId: klass.id },
    });
    const student = await prisma.student.create({ data: { name: "周同学", studentId: `m21-stu-${suffix}`, gender: "男" } });
    cleanup.studentIds.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: { studentId: student.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
    });

    const mat1 = await seedMaterial("校本卷一", suffix);
    const mat2 = await seedMaterial("校本卷二", suffix);
    const matOutside = await seedMaterial("未指定材料三", suffix);

    const q1 = await seedQuestion(mat1.id, "1", "陌生情境：Fe2+ 与 Cl2 反应信息提取与价态推导");
    const q2 = await seedQuestion(mat2.id, "2", "陌生情境：SO2 吸收流程信息提取与价态推导");
    const qUsed = await seedQuestion(mat1.id, "3", "陌生情境：MnO2 氧化过程价态推导（已做）");
    const qElectro = await seedQuestion(mat2.id, "4", "陌生情境：原电池工作时价态推导");
    const qUnverified = await seedQuestion(mat1.id, "5", "陌生情境下铁元素信息提取与价态推导（未标注前置知识）");
    const qOutside = await seedQuestion(matOutside.id, "6", "陌生情境：Cu2+ 价态推导（材料外）");

    await prisma.questionAnnotation.createMany({
      data: [
        ...[q1, q2, qUsed, qElectro, qOutside].flatMap((q) => [
          { questionId: q.id, dimension: "capability", tag: "陌生情境信息提取", source: "teacher" },
          { questionId: q.id, dimension: "capability", tag: "价态推导", source: "teacher" },
        ]),
        { questionId: q1.id, questionVersionId: q1.currentVersionId, dimension: "prerequisite_knowledge", tag: "氧化还原", source: "ai" },
        { questionId: q1.id, questionVersionId: q1.currentVersionId, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "ai" },
        { questionId: q2.id, questionVersionId: q2.currentVersionId, dimension: "prerequisite_knowledge", tag: "离子反应", source: "teacher" },
        { questionId: q2.id, questionVersionId: q2.currentVersionId, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" },
        { questionId: qUsed.id, questionVersionId: qUsed.currentVersionId, dimension: "prerequisite_knowledge", tag: "氧化还原", source: "teacher" },
        { questionId: qUsed.id, questionVersionId: qUsed.currentVersionId, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" },
        { questionId: qElectro.id, questionVersionId: qElectro.currentVersionId, dimension: "prerequisite_knowledge", tag: "电化学", source: "teacher" },
        { questionId: qElectro.id, questionVersionId: qElectro.currentVersionId, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" },
        { questionId: qOutside.id, questionVersionId: qOutside.currentVersionId, dimension: "prerequisite_knowledge", tag: "氧化还原", source: "teacher" },
        { questionId: qOutside.id, questionVersionId: qOutside.currentVersionId, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" },
      ],
    });

    await recordQuestionResponses([
      {
        idempotencyKey: `m21-used-${suffix}`,
        questionId: qUsed.id,
        studentId: student.id,
        classId: klass.id,
        sessionId: pastSession.id,
        occurredAt: "2099-05-01",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "已做题答案",
      },
    ]);

    const res = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      materialIds: [mat1.id, mat2.id],
      targetCount: 3,
      requiredTags: ["陌生情境", "信息提取", "价态推导"],
      excludedKnowledgeTags: ["硝酸根", "电化学"],
      excludeUsedForStudentIds: [student.id],
    }));

    expect(res.state).toBe("completed");
    const payload = res.resource as {
      total: number;
      detailLevel?: string;
      questions?: unknown;
      items: Array<{ questionId: string; selectionEvidence: { matchedTags: string[]; verifiedPrerequisites: unknown[] } }>;
      unverifiedQuestions: Array<{ questionId: string; reason: string }>;
      shortfall: { requested: number; matched: number; gap: number; reason: string } | null;
      excludedSummary: { byUsage: number; byKnowledgeExclusion: number; outsideMaterials: number; unverified: number };
    };

    expect(payload.detailLevel).toBe("L1");
    expect(payload.questions).toBeUndefined();
    expect(payload.total).toBe(2);
    expect(payload.items.map((q) => q.questionId).sort()).toEqual([q1.id, q2.id].sort());
    expect(payload.items[0]!.selectionEvidence.matchedTags).toEqual(["陌生情境", "信息提取", "价态推导"]);
    expect(payload.items[0]!.selectionEvidence.verifiedPrerequisites.length).toBeGreaterThan(0);
    expect(payload.unverifiedQuestions).toHaveLength(1);
    expect(payload.unverifiedQuestions[0]).toMatchObject({
      questionId: qUnverified.id,
      reason: "missing_prerequisite_check",
    });
    expect(payload.shortfall).toMatchObject({ requested: 3, matched: 2, gap: 1 });
    expect(payload.excludedSummary).toEqual({
      byUsage: 1,
      byKnowledgeExclusion: 1,
      outsideMaterials: 1,
      unverified: 1,
    });

    const teacherOnlyRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      materialIds: [mat1.id, mat2.id],
      targetCount: 3,
      requiredTags: ["陌生情境", "信息提取", "价态推导"],
      excludedKnowledgeTags: ["硝酸根", "电化学"],
      excludeUsedForStudentIds: [student.id],
      verificationMode: "teacher_only",
    }));
    const teacherOnlyPayload = teacherOnlyRes.resource as typeof payload;
    expect(teacherOnlyPayload.items.map((q) => q.questionId)).toEqual([q2.id]);
    expect(teacherOnlyPayload.unverifiedQuestions.map((q) => q.questionId).sort()).toEqual([q1.id, qUnverified.id].sort());
  });

  it("handles batch AI annotations, teacher confirmation lineage, and shortlist reorder/replace", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `m21-sem2-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({ data: { semesterId: sem.id, code: `M21B-${suffix}`, name: "M21B班" } });
    const futureSession = await prisma.classSession.create({
      data: { code: `20990510${suffix.slice(0, 4)}02`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-05-10", classId: klass.id },
    });
    const stu = await prisma.student.create({ data: { name: "吴同学", studentId: `m21-stu2-${suffix}`, gender: "女" } });
    cleanup.studentIds.push(stu.id);
    await prisma.studentClassEnrollment.create({
      data: { studentId: stu.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
    });

    const mat = await seedMaterial("备选测试卷", suffix);
    const q1 = await seedQuestion(mat.id, "1", "题1：氧化还原配平");
    const q2 = await seedQuestion(mat.id, "2", "题2：陌生情境信息提取");
    const q3 = await seedQuestion(mat.id, "3", "题3：离子共存判断");
    const q4 = await seedQuestion(mat.id, "4", "题4：价态推导替换题");

    // Batch AI annotate + idempotency
    const batch1 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "batch_annotate_questions",
      items: [
        { questionId: q1.id, dimension: "prerequisite_knowledge", tag: "氧化还原", evidence: "涉及电子转移", source: "ai" },
        { questionId: q2.id, dimension: "capability", tag: "陌生情境信息提取", evidence: "题干新信息", source: "ai" },
      ],
    }));
    const batch1Res = batch1.resource as { receipts: Array<{ status: string; annotationId?: string }>; summary: { createdCount: number } };
    expect(batch1Res.summary.createdCount).toBe(2);
    const aiAnnId = batch1Res.receipts[0]!.annotationId!;

    const batchDup = await runAgentOperation(AgentOperationSchema.parse({
      operation: "batch_annotate_questions",
      items: [
        { questionId: q1.id, dimension: "prerequisite_knowledge", tag: "氧化还原", evidence: "涉及电子转移" },
      ],
    }));
    expect((batchDup.resource as { receipts: Array<{ status: string }> }).receipts[0]!.status).toBe("skipped_existing");

    // External Agent cannot confirm annotations into teacher source
    expect(
      AgentOperationSchema.safeParse({
        operation: "confirm_question_annotation",
        annotationId: aiAnnId,
      }).success,
    ).toBe(false);

    // Local teacher confirmation -> teacher annotation supersedes AI
    const confirmedRes = await confirmQuestionAnnotation({
      annotationId: aiAnnId,
      teacherEvidence: "教师核对电子得失守恒",
    });
    expect(confirmedRes.annotation).toMatchObject({ source: "teacher", supersedesId: aiAnnId, isActive: true });
    expect(confirmedRes.superseded).toMatchObject({ id: aiAnnId, isActive: false });

    // Re-confirming old or unchanged teacher annotation rejects
    await expect(confirmQuestionAnnotation({ annotationId: aiAnnId })).rejects.toMatchObject({ status: 409 });
    await expect(confirmQuestionAnnotation({ annotationId: confirmedRes.annotation.id })).rejects.toMatchObject({ status: 409 });

    // Subsequent batch AI annotation strictly skips teacher-locked (questionId, dimension, tag)
    const batchAfterLock = await runAgentOperation(AgentOperationSchema.parse({
      operation: "batch_annotate_questions",
      items: [
        { questionId: q1.id, dimension: "prerequisite_knowledge", tag: "氧化还原", evidence: "不同AI证据也不得覆盖" },
      ],
    }));
    expect((batchAfterLock.resource as { receipts: Array<{ status: string }> }).receipts[0]!.status).toBe("skipped_teacher_locked");

    const listedAnns = await runAgentOperation(AgentOperationSchema.parse({
      operation: "list_question_annotations",
      questionId: q1.id,
      activeOnly: true,
    }));
    expect((listedAnns.resource as { annotations: Array<{ id: string }> }).annotations.map((a) => a.id)).toEqual([confirmedRes.annotation.id]);

    // Shortlist 3 questions -> reorder -> replace q1 slot with q4
    await runAgentOperation(AgentOperationSchema.parse({ operation: "shortlist_question", targetSessionId: futureSession.id, questionId: q1.id }));
    await runAgentOperation(AgentOperationSchema.parse({ operation: "shortlist_question", targetSessionId: futureSession.id, questionId: q2.id }));
    await runAgentOperation(AgentOperationSchema.parse({ operation: "shortlist_question", targetSessionId: futureSession.id, questionId: q3.id }));

    const reordered = await runAgentOperation(AgentOperationSchema.parse({
      operation: "reorder_shortlist",
      targetSessionId: futureSession.id,
      orderedQuestionIds: [q3.id, q1.id, q2.id],
    }));
    const reorderedItems = (reordered.resource as { items: Array<{ item: { questionId: string; sortOrder: number } }> }).items;
    expect(reorderedItems.map((entry) => [entry.item.questionId, entry.item.sortOrder])).toEqual([
      [q3.id, 1],
      [q1.id, 2],
      [q2.id, 3],
    ]);

    const replaced = await runAgentOperation(AgentOperationSchema.parse({
      operation: "replace_shortlist_item",
      targetSessionId: futureSession.id,
      removeQuestionId: q1.id,
      newQuestionId: q4.id,
      selectionReason: "替换为同思维要求新题",
    }));
    const replacedPayload = replaced.resource as {
      items: Array<{ item: { questionId: string; sortOrder: number }; seenSummary: Array<{ seenStatus: string }> }>;
      replaced: { removeQuestionId: string; newQuestionId: string; sortOrder: number };
    };
    expect(replacedPayload.replaced).toEqual({ removeQuestionId: q1.id, newQuestionId: q4.id, sortOrder: 2 });
    expect(replacedPayload.items.map((entry) => [entry.item.questionId, entry.item.sortOrder])).toEqual([
      [q3.id, 1],
      [q4.id, 2],
      [q2.id, 3],
    ]);
    expect(replacedPayload.items[1]!.seenSummary[0]!.seenStatus).toBe("no_record");
    expect(await prisma.questionUsageRecord.count({ where: { questionId: { in: [q1.id, q2.id, q3.id, q4.id] } } })).toBe(0);
    expect(await prisma.question.findUnique({ where: { id: q1.id } })).not.toBeNull();
  });
});

describe("M3 lesson preparation", () => {
  it("prepares a scoped draft, preserves evidence and pins only an explicitly accepted question", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: {
        name: "test-m3-" + suffix,
        startDate: "2099-01-01",
        endDate: "2099-12-31",
      },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: "test-m3-" + suffix, name: "测试班" },
    });
    const sessions = await Promise.all(
      [1, 2].map((lessonNumber) =>
        prisma.classSession.create({
          data: {
            semesterId: sem.id,
            classId: klass.id,
            lessonNumber,
            semesterNumber: 1,
            date: "2099-05-0" + lessonNumber,
            code: "test-m3-" + suffix + lessonNumber,
          },
        }),
      ),
    );
    const student = await prisma.student.create({
      data: { name: "张三", studentId: "test-m3-" + suffix, gender: "男" },
    });
    cleanup.studentIds.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: {
        studentId: student.id,
        semesterId: sem.id,
        classId: klass.id,
        rosterStatus: "ACTIVE",
      },
    });
    const mat = await seedMaterial("test-m3", suffix);
    const tag = "test-redox-" + suffix;
    const [used, fresh, extra] = await Promise.all(
      ["1", "2", "3"].map((n) => seedQuestion(mat.id, n, "测试氧化还原" + n)),
    );
    for (const q of [used, fresh, extra])
      await prisma.questionAnnotation.createMany({
        data: [
          { questionId: q.id, dimension: "capability", tag, source: "teacher" },
          {
            questionId: q.id,
            questionVersionId: q.currentVersionId,
            dimension: "prerequisite_check",
            tag: "checked_with_prerequisites",
            source: "teacher",
          },
          {
            questionId: q.id,
            questionVersionId: q.currentVersionId,
            dimension: "prerequisite_knowledge",
            tag: q === extra ? "电化学" : "氧化还原",
            source: "teacher",
          },
        ],
      });
    await recordQuestionResponses([
      {
        idempotencyKey: "test-m3-" + suffix,
        questionId: used.id,
        studentId: student.id,
        classId: klass.id,
        sessionId: sessions[0].id,
        occurredAt: "2099-05-01",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        initialAnswerText: "测试",
      },
    ]);
    const req = {
      operation: "prepare_lesson",
      targetSessionId: sessions[1].id,
      focusTags: [tag],
      semesterGoal: "掌握氧化还原",
      materialIds: [mat.id],
      excludedKnowledgeTags: ["电化学"],
      targetCount: 2,
    };
    const run = (overrides: object = {}) =>
      runAgentOperation(AgentOperationSchema.parse({ ...req, ...overrides }));
    await expect(run({ studentIds: ["test-outsider"] })).rejects.toThrow(
      "本班",
    );
    const result = await run();
    const draft = result.resource as Awaited<
      ReturnType<
        typeof import("@/services/lesson-preparation-service").prepareLesson
      >
    >;
    expect(result.state).toBe("needs_attention");
    expect(draft.proposal.issues).toContain("school_progress_missing");
    expect(draft.evidence[0].classification).toBe("independent_wrong");
    expect(draft.proposal.shortfall).toBe(1);
    expect(draft.proposal.activities[0].question.questionId).toBe(fresh.id);
    expect(await run({ coveredPrerequisites: [] })).toMatchObject({
      resource: { proposal: { activities: [], beyondProgress: [fresh.id] } },
    });
    expect(
      await run({ targetCount: 1, coveredPrerequisites: ["氧化还原"] }),
    ).toMatchObject({ state: "completed" });
    expect(await run({ omitQuestionIds: [fresh.id] })).toMatchObject({
      resource: { proposal: { activities: [] } },
    });
    expect(
      await run({ targetCount: 1, schoolProgress: "已学氧化还原" }),
    ).toMatchObject({
      state: "needs_attention",
      resource: {
        proposal: {
          deliverable: false,
          issues: expect.arrayContaining(["prerequisite_scope_unconfirmed"]),
        },
      },
    });
    expect(
      await prisma.lessonQuestionShortlistItem.count({
        where: { targetSessionId: req.targetSessionId },
      }),
    ).toBe(0);
    await runAgentOperation(
      AgentOperationSchema.parse(draft.proposal.activities[0].shortlistRequest),
    );
    expect(await run()).toMatchObject({
      resource: {
        existing: [
          { questionId: fresh.id, pinnedVersionId: fresh.currentVersionId },
        ],
        proposal: { activities: [] },
      },
    });
    for (const mode of ["student", "teacher"] as const) {
      const doc = await exportSessionShortlistWord(req.targetSessionId, mode);
      const xml = execFileSync("python3", [
        "-c",
        "import io,sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('word/document.xml'))",
      ], { input: doc, encoding: "utf8" });
      expect(xml).toContain("测试氧化还原2");
      expect(xml.includes("合成解析")).toBe(mode === "teacher");
    }
    expect(
      await prisma.questionUsageRecord.count({
        where: { questionId: fresh.id },
      }),
    ).toBe(0);
  });
});
