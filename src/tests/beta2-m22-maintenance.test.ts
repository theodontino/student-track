import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getDuplicatesRoute, POST as postDuplicatesRoute } from "@/app/api/questions/duplicates/route";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import { batchEditQuestionAnnotations } from "@/services/question-maintenance-service";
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
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m22-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
    if (cleanup.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionAnnotation.updateMany({
        where: { questionId: { in: cleanup.questionIds } },
        data: { supersedesId: null },
      });
      await prisma.question.updateMany({
        where: { id: { in: cleanup.questionIds } },
        data: { parentQuestionId: null, currentVersionId: null },
      });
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
      pageCount: 2,
    },
  });
  cleanup.materialIds.push(material.id);
  return material;
}

async function seedQuestion(params: {
  materialId: string;
  questionNo: string;
  stemText: string;
  options?: string[];
  answerText?: string | null;
  analysisText?: string | null;
  level?: string;
  locatorFingerprint?: string;
}) {
  const q = await prisma.question.create({
    data: {
      subject: "chemistry",
      level: params.level ?? "L2",
      analysisStatus: params.analysisText ? "complete" : "pending_supplement",
    },
  });
  const v = await prisma.questionVersion.create({
    data: {
      questionId: q.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: params.stemText,
      optionsJson: JSON.stringify(params.options ?? []),
      answerText: params.answerText ?? "B",
      analysisText: params.analysisText ?? "合成解析",
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: q.id }, data: { currentVersionId: v.id } });
  const app = await prisma.questionSourceAppearance.create({
    data: {
      materialId: params.materialId,
      questionId: q.id,
      locatorFingerprint: params.locatorFingerprint ?? `m22-${params.materialId}-${params.questionNo}`,
      questionNo: params.questionNo,
      pageStart: 1,
      pageEnd: 1,
      regionsJson: JSON.stringify([{ page: 1, x: 10, y: 10, w: 120, h: 80 }]),
    },
  });
  cleanup.questionIds.push(q.id);
  return { question: q, version: v, appearance: app };
}

describe("M2.2 duplicate review, adaptation lineage, and batch annotation maintenance", () => {
  it("surfaces cross-paper duplicates side-by-side without silent merge and executes keep_separate", async () => {
    const suffix = randomUUID().slice(0, 8);
    const matA = await seedMaterial("高一化学周测A", suffix);
    const matB = await seedMaterial("高一化学月考B", suffix);

    const qA = await seedQuestion({
      materialId: matA.id,
      questionNo: "12",
      stemText: "12. 常温下，向饱和氯水中加入过量碳酸钙固体，充分反应后溶液中漂白性增强的主要原因是（ ）",
      options: ["A. CaCO3与HCl反应使平衡右移", "B. CaCO3直接氧化Cl2"],
      answerText: "A",
    });
    const qB = await seedQuestion({
      materialId: matB.id,
      questionNo: "（3）",
      stemText: "（3）常温下，向饱和氯水中加入过量碳酸钙固体，充分反应后溶液中漂白性增强的主要原因是（　）",
      options: ["A、CaCO3与HCl反应使平衡右移", "B、CaCO3直接氧化Cl2"],
      answerText: "A",
    });
    const qOther = await seedQuestion({
      materialId: matB.id,
      questionNo: "9",
      stemText: "9. 下列关于原电池电极反应与电子流向的说法正确的是",
      options: ["A. 阳离子向负极移动", "B. 电子经导线从负极流向正极"],
      answerText: "B",
    });

    const dupRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "find_duplicate_questions",
      materialId: matA.id,
      minSimilarity: 0.6,
    }));
    expect(dupRes.state).toBe("completed");
    const dupPayload = dupRes.resource as {
      candidates: Array<{
        pairKey: string;
        similarityScore: number;
        sameAnswer: boolean;
        left: { questionId: string; appearances: Array<{ materialTitle: string }> };
        right: { questionId: string; appearances: Array<{ materialTitle: string }> };
        differenceSummary: string;
      }>;
    };

    expect(dupPayload.candidates.length).toBeGreaterThanOrEqual(1);
    const matchedPair = dupPayload.candidates.find(
      (p) =>
        [p.left.questionId, p.right.questionId].sort().join("::")
        === [qA.question.id, qB.question.id].sort().join("::"),
    );
    expect(matchedPair).toBeDefined();
    expect(matchedPair!.similarityScore).toBeGreaterThanOrEqual(0.6);
    expect(matchedPair!.sameAnswer).toBe(true);
    expect([matchedPair!.left.questionId, matchedPair!.right.questionId]).not.toContain(qOther.question.id);

    // Zero silent merge: both questions remain in DB
    expect(await prisma.question.count({ where: { id: { in: [qA.question.id, qB.question.id] } } })).toBe(2);

    // HTTP GET /api/questions/duplicates agrees
    const httpGetRes = await getDuplicatesRoute(
      new NextRequest(`http://127.0.0.1:3000/api/questions/duplicates?questionId=${qA.question.id}&minSimilarity=0.6`),
    );
    expect(httpGetRes.status).toBe(200);
    const httpGetJson = (await httpGetRes.json()) as typeof dupPayload;
    expect(httpGetJson.candidates.some((c) => c.pairKey === matchedPair!.pairKey)).toBe(true);

    // Teacher confirmation is strictly required
    expect(
      AgentOperationSchema.safeParse({
        operation: "resolve_duplicate_question",
        keepQuestionId: qA.question.id,
        mergeQuestionId: qB.question.id,
        decision: "keep_separate",
        teacherConfirmed: false,
      }).success,
    ).toBe(false);

    // keep_separate hides pair from subsequent queries without deleting either question
    const keepSepRes = await postDuplicatesRoute(
      new NextRequest("http://127.0.0.1:3000/api/questions/duplicates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          keepQuestionId: qA.question.id,
          mergeQuestionId: qB.question.id,
          decision: "keep_separate",
          teacherConfirmed: true,
          note: "两题设问情境独立保留",
        }),
      }),
    );
    expect(keepSepRes.status).toBe(200);
    expect(await prisma.question.count({ where: { id: { in: [qA.question.id, qB.question.id] } } })).toBe(2);

    const afterSep = await runAgentOperation(AgentOperationSchema.parse({
      operation: "find_duplicate_questions",
      questionId: qA.question.id,
      minSimilarity: 0.6,
    }));
    const afterSepPairs = (afterSep.resource as typeof dupPayload).candidates;
    expect(afterSepPairs.some((p) => p.pairKey === matchedPair!.pairKey)).toBe(false);
  });

  it("creates adapted questions, retrieves rootOriginal via lineage, and links adaptations", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `m22-sem-lin-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: `M22L-${suffix}`, name: "M22谱系班" },
    });
    const session = await prisma.classSession.create({
      data: {
        code: `20990601${suffix.slice(0, 4)}01`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 1,
        date: "2099-06-01",
        classId: klass.id,
      },
    });

    const matRoot = await seedMaterial("母题原卷", suffix);
    const root = await seedQuestion({
      materialId: matRoot.id,
      questionNo: "5",
      stemText: "原题：将 SO2 通入 BaCl2 溶液中未见明显现象，再通入 NH3 后产生白色沉淀，写出反应离子方程式。",
      answerText: "SO2 + 2NH3 + H2O + Ba2+ = BaSO3↓ + 2NH4+",
      level: "L2",
    });
    await prisma.questionUsageRecord.create({
      data: {
        questionId: root.question.id,
        questionVersionId: root.version.id,
        sessionId: session.id,
        usageKind: "taught",
        occurredAt: "2099-06-01",
      },
    });

    const adapted1Res = await runAgentOperation(AgentOperationSchema.parse({
      operation: "create_adapted_question",
      parentQuestionId: root.question.id,
      stemText: "改编1：将 SO2 通入 BaCl2 溶液中未见沉淀，若改为通入 NO2 气体，产生白色沉淀的离子方程式是？",
      answerText: "SO2 + 2NO2 + 2H2O + Ba2+ = BaSO4↓ + 2NO + 4H+",
      changeNote: "改为氧化性气体情境",
      level: "L3",
    }));
    const adapted1Q = (adapted1Res.resource as { question: { id: string; parentQuestionId: string } }).question;
    cleanup.questionIds.push(adapted1Q.id);
    expect(adapted1Q.parentQuestionId).toBe(root.question.id);

    const adapted2Res = await runAgentOperation(AgentOperationSchema.parse({
      operation: "create_adapted_question",
      parentQuestionId: adapted1Q.id,
      stemText: "改编2：在改编1基础上，比较生成沉淀在稀硝酸中的溶解性差异。",
      changeNote: "二阶追问变式",
      level: "L4",
    }));
    const adapted2Q = (adapted2Res.resource as { question: { id: string; parentQuestionId: string } }).question;
    cleanup.questionIds.push(adapted2Q.id);

    // Retrieve rootOriginal from 2nd-generation adapted question ("取回原题")
    const lineageRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_lineage",
      questionId: adapted2Q.id,
    }));
    expect(lineageRes.state).toBe("completed");
    const lineage = lineageRes.resource as {
      questionId: string;
      isAdapted: boolean;
      isRootOriginal: boolean;
      rootOriginal: {
        questionId: string;
        currentVersion: { stemText: string } | null;
        appearances: Array<{ materialTitle: string; questionNo: string }>;
        usageRecords: Array<{ sessionId: string | null; usageKind: string }>;
      };
      ancestors: Array<{ questionId: string }>;
      tree: Array<{ questionId: string; depth: number }>;
    };

    expect(lineage.isAdapted).toBe(true);
    expect(lineage.isRootOriginal).toBe(false);
    expect(lineage.rootOriginal.questionId).toBe(root.question.id);
    expect(lineage.rootOriginal.currentVersion?.stemText).toContain("原题：将 SO2 通入 BaCl2");
    expect(lineage.rootOriginal.appearances).toHaveLength(1);
    expect(lineage.rootOriginal.appearances[0]).toMatchObject({ materialTitle: "母题原卷", questionNo: "5" });
    expect(lineage.rootOriginal.usageRecords).toHaveLength(1);
    expect(lineage.ancestors.map((a) => a.questionId)).toEqual([root.question.id, adapted1Q.id]);
    expect(lineage.tree.map((n) => n.questionId)).toEqual([root.question.id, adapted1Q.id, adapted2Q.id]);

    // Link an independent similar question as adaptation and confirm excluded from duplicate search
    const matVar = await seedMaterial("变式卷", suffix);
    const qLike = await seedQuestion({
      materialId: matVar.id,
      questionNo: "8",
      stemText: "将 SO2 通入 BaCl2 溶液中未见明显现象，再通入氨气后产生白色沉淀，写出离子方程式并说明原因。",
      answerText: "SO2 + 2NH3 + H2O + Ba2+ = BaSO3↓ + 2NH4+",
    });
    const linked = await runAgentOperation(AgentOperationSchema.parse({
      operation: "resolve_duplicate_question",
      keepQuestionId: root.question.id,
      mergeQuestionId: qLike.question.id,
      decision: "link_as_adaptation",
      teacherConfirmed: true,
      note: "增设原因解释小问",
    }));
    expect(linked.state).toBe("completed");

    const dupAfterLink = await runAgentOperation(AgentOperationSchema.parse({
      operation: "find_duplicate_questions",
      questionId: root.question.id,
      minSimilarity: 0.5,
    }));
    const linkedPairs = (dupAfterLink.resource as { candidates: Array<{ left: { questionId: string }; right: { questionId: string } }> }).candidates;
    expect(linkedPairs.some((p) => p.left.questionId === qLike.question.id || p.right.questionId === qLike.question.id)).toBe(false);
  });

  it("rejects destructive merge_appearances and protects teacher source on duplicate resolution and annotations", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `m22-sem-nodel-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: `M22M-${suffix}`, name: "M22无损班" },
    });
    const session1 = await prisma.classSession.create({
      data: {
        code: `20990610${suffix.slice(0, 4)}01`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 1,
        date: "2099-06-10",
        classId: klass.id,
      },
    });
    const stu = await prisma.student.create({
      data: { name: "林同学", studentId: `m22-stu-${suffix}`, gender: "女" },
    });
    cleanup.studentIds.push(stu.id);
    await prisma.studentClassEnrollment.create({
      data: { studentId: stu.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
    });

    const mat1 = await seedMaterial("期中复习卷1", suffix);
    const mat2 = await seedMaterial("期末复习卷2", suffix);

    const qKeep = await seedQuestion({
      materialId: mat1.id,
      questionNo: "4",
      stemText: "在密闭容器中发生可逆反应 N2 + 3H2 ⇌ 2NH3，达到平衡状态的标志是",
      answerText: "C",
    });
    const qOther = await seedQuestion({
      materialId: mat2.id,
      questionNo: "6",
      stemText: "（6）在密闭容器中发生可逆反应 N2 + 3H2 ⇌ 2NH3，判断达到化学平衡状态的标志是",
      answerText: "C",
    });

    const rec = await recordQuestionResponses([
      {
        idempotencyKey: `m22-resp-${suffix}`,
        questionId: qOther.question.id,
        questionVersionId: qOther.version.id,
        sourceAppearanceId: qOther.appearance.id,
        studentId: stu.id,
        classId: klass.id,
        sessionId: session1.id,
        occurredAt: "2099-06-10",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "错误选项",
        prompts: [{ step: 1, promptText: "看正逆速率比" }],
        revisedAnswerText: "C",
      },
    ]);
    expect(rec[0]!.status).toBe("created");

    // 1. Agent schema & HTTP route both reject destructive merge_appearances
    expect(
      AgentOperationSchema.safeParse({
        operation: "resolve_duplicate_question",
        keepQuestionId: qKeep.question.id,
        mergeQuestionId: qOther.question.id,
        decision: "merge_appearances",
        teacherConfirmed: true,
      }).success,
    ).toBe(false);

    const mergeRouteRes = await postDuplicatesRoute(
      new NextRequest("http://127.0.0.1:3000/api/questions/duplicates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          keepQuestionId: qKeep.question.id,
          mergeQuestionId: qOther.question.id,
          decision: "merge_appearances",
          teacherConfirmed: true,
        }),
      }),
    );
    expect(mergeRouteRes.status).toBe(400);
    expect(await prisma.question.count({ where: { id: { in: [qKeep.question.id, qOther.question.id] } } })).toBe(2);

    // 2. Agent resolve_duplicate_question writes source: "ai" (never "teacher")
    const agentSep = await runAgentOperation(AgentOperationSchema.parse({
      operation: "resolve_duplicate_question",
      keepQuestionId: qKeep.question.id,
      mergeQuestionId: qOther.question.id,
      decision: "keep_separate",
      teacherConfirmed: true,
      note: "Agent记录独立保留",
    }));
    expect(agentSep.state).toBe("completed");
    const agentSepIds = (agentSep.resource as { annotationIds: string[] }).annotationIds;
    const agentSepAnns = await prisma.questionAnnotation.findMany({ where: { id: { in: agentSepIds } } });
    expect(agentSepAnns.every((a) => a.source === "ai")).toBe(true);

    // 3. External Agent cannot spoof source: "teacher" or confirm annotations or supersede teacher annotations
    expect(
      AgentOperationSchema.safeParse({
        operation: "annotate_question",
        questionId: qKeep.question.id,
        dimension: "capability",
        tag: "伪造教师标签",
        source: "teacher",
      }).success,
    ).toBe(false);
    expect(
      AgentOperationSchema.safeParse({
        operation: "annotate_question",
        questionId: qKeep.question.id,
        dimension: "capability",
        tag: "伪造课堂标签",
        source: "classroom",
      }).success,
    ).toBe(false);
    expect(
      AgentOperationSchema.safeParse({
        operation: "confirm_question_annotation",
        annotationId: agentSepIds[0]!,
      }).success,
    ).toBe(false);
    expect(
      AgentOperationSchema.safeParse({
        operation: "batch_edit_annotations",
        questionIds: [qKeep.question.id],
        source: "teacher",
        addAnnotations: [{ dimension: "capability", tag: "伪造批量教师" }],
      }).success,
    ).toBe(false);

    const teacherLockedAnn = await prisma.questionAnnotation.create({
      data: {
        questionId: qKeep.question.id,
        dimension: "prerequisite_knowledge",
        tag: "化学平衡",
        source: "teacher",
        isActive: true,
      },
    });
    await expect(
      runAgentOperation(AgentOperationSchema.parse({
        operation: "annotate_question",
        questionId: qKeep.question.id,
        dimension: "prerequisite_knowledge",
        tag: "AI尝试替代",
        source: "ai",
        supersedesId: teacherLockedAnn.id,
      })),
    ).rejects.toMatchObject({ status: 403 });
    expect((await prisma.questionAnnotation.findUniqueOrThrow({ where: { id: teacherLockedAnn.id } })).isActive).toBe(true);
  });

  it("batch edits annotations across multiple questions with teacher-lock protection and receipts", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedMaterial("批量标注测试卷", suffix);
    const q1 = await seedQuestion({ materialId: mat.id, questionNo: "1", stemText: "批量标注测试题1" });
    const q2 = await seedQuestion({ materialId: mat.id, questionNo: "2", stemText: "批量标注测试题2" });

    await prisma.questionAnnotation.createMany({
      data: [
        { questionId: q1.question.id, dimension: "capability", tag: "旧标签", source: "ai", isActive: true },
        { questionId: q1.question.id, dimension: "capability", tag: "教师锁定标签", source: "teacher", isActive: true },
        { questionId: q2.question.id, dimension: "capability", tag: "旧标签", source: "teacher", isActive: true },
      ],
    });

    // Agent batch_edit_annotations forces source: "ai" and cannot deactivate or overwrite teacher-locked rows
    const aiBatch = await runAgentOperation(AgentOperationSchema.parse({
      operation: "batch_edit_annotations",
      questionIds: [q1.question.id, q2.question.id],
      source: "ai",
      addAnnotations: [
        { dimension: "capability", tag: "教师锁定标签", evidence: "AI尝试新增同名标签" },
        { dimension: "prerequisite_knowledge", tag: "离子反应", evidence: "AI候选证据" },
      ],
      deactivateTags: [{ dimension: "capability", tag: "旧标签" }],
    }));
    expect(aiBatch.state).toBe("completed");
    const aiPayload = aiBatch.resource as {
      receipts: Array<{
        questionId: string;
        addedCount: number;
        skippedCount: number;
        deactivatedCount: number;
        protectedTeacherSkippedCount: number;
        addedAnnotationIds: string[];
      }>;
      summary: { totalAdded: number; totalDeactivated: number; totalProtectedTeacherSkipped: number };
    };
    expect(aiPayload.summary.totalAdded).toBe(3); // 1 on q1 ("离子反应") + 2 on q2 ("教师锁定标签", "离子反应")
    expect(aiPayload.summary.totalDeactivated).toBe(1); // only q1's AI "旧标签" deactivated; q2's teacher "旧标签" protected
    expect(aiPayload.summary.totalProtectedTeacherSkipped).toBe(2); // 1 add lock on q1 + 1 deactivate lock on q2

    const createdByAgent = await prisma.questionAnnotation.findMany({
      where: { id: { in: aiPayload.receipts.flatMap((r) => r.addedAnnotationIds) } },
    });
    expect(createdByAgent.every((a) => a.source === "ai")).toBe(true);

    // Local teacher service call can add & deactivate both
    const teacherPayload = await batchEditQuestionAnnotations({
      questionIds: [q1.question.id, q2.question.id],
      source: "teacher",
      addAnnotations: [{ dimension: "capability", tag: "图表读取", evidence: "教师统一补标" }],
      deactivateTags: [{ dimension: "capability", tag: "旧标签" }],
    });
    expect(teacherPayload.summary.totalAdded).toBe(2);
    expect(teacherPayload.summary.totalDeactivated).toBe(1); // q2's teacher "旧标签" now deactivated

    const activeQ2 = await prisma.questionAnnotation.findMany({
      where: { questionId: q2.question.id, isActive: true },
    });
    expect(activeQ2.map((a) => a.tag).sort()).toEqual(["图表读取", "教师锁定标签", "离子反应"].sort());
  });
});
