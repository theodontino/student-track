import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import {
  buildQuestionResponseMatrix,
  createReportSelectionSnapshot,
  resolveReportSelectionSnapshot,
} from "@/services/question-matrix-service";
import {
  getQuestionDetail,
  getSessionQuestionShortlist,
  queryQuestions,
  recordQuestionResponses,
  removeShortlistedQuestion,
  shortlistQuestionForSession,
} from "@/services/question-response-service";

let runtimeRoot = "";

async function createSyntheticPngBuffer(labelByte: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 24,
      height: 24,
      channels: 3,
      background: { r: labelByte % 255, g: 120, b: 200 },
    },
  })
    .png()
    .toBuffer();
}

async function createBaseQuestionFixture() {
  const suffix = randomUUID().slice(0, 8);
  const semester = await prisma.semester.create({
    data: {
      name: `test-题库学期-${suffix}`,
      startDate: "2099-01-01",
      endDate: "2099-12-31",
    },
  });
  const classA = await prisma.class.create({
    data: { semesterId: semester.id, code: `TEST-A-${suffix}`, name: "测试A班" },
  });
  const classB = await prisma.class.create({
    data: { semesterId: semester.id, code: `TEST-B-${suffix}`, name: "测试B班" },
  });
  const sessionA = await prisma.classSession.create({
    data: {
      code: `20990101${suffix.slice(0, 4)}01`,
      semesterId: semester.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-01-10",
      classId: classA.id,
    },
  });
  const nextSessionA = await prisma.classSession.create({
    data: {
      code: `20990108${suffix.slice(0, 4)}02`,
      semesterId: semester.id,
      semesterNumber: 2,
      lessonNumber: 2,
      date: "2099-01-17",
      classId: classA.id,
    },
  });

  const pdfBytes = Buffer.from(`%PDF-1.4 synthetic chem paper ${suffix}`);
  const materialAsset = await storeQuestionAsset(pdfBytes, "source_material", "application/pdf");
  const questionCrop = await storeQuestionAsset(
    await createSyntheticPngBuffer(42),
    "question_crop",
    "image/png",
  );
  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(pdfBytes).digest("hex"),
      title: `test-化学氯气性质卷-${suffix}`,
      sourceKind: "pdf",
      fileAssetId: materialAsset.id,
      mimeType: "application/pdf",
      pageCount: 2,
      usageScope: "private_teaching",
      pagesJson: JSON.stringify([{ page: 1, text: "第3题 Cl2 通入品红溶液" }]),
    },
  });

  const question = await prisma.question.create({
    data: {
      subject: "chemistry",
      level: "L2",
      analysisStatus: "pending_supplement",
    },
  });
  const v1 = await prisma.questionVersion.create({
    data: {
      questionId: question.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      sharedStemText: "【共用实验背景】氯水性质探究实验",
      stemText: "将 Cl2 通入品红溶液后褪色，加热后颜色是否恢复？原因是什么？",
      optionsJson: JSON.stringify(["A. 恢复，仅物理吸附", "B. 不恢复，HClO强氧化漂白"]),
      answerText: "B",
      analysisText: null,
      analysisStatus: "pending_supplement",
      originalImageAssetId: questionCrop.id,
      diagramAssetIdsJson: JSON.stringify([]),
      createdBy: "agent",
    },
  });
  await prisma.question.update({
    where: { id: question.id },
    data: { currentVersionId: v1.id },
  });
  const appearance = await prisma.questionSourceAppearance.create({
    data: {
      materialId: material.id,
      questionId: question.id,
      locatorFingerprint: `fp-${suffix}-p1-q3`,
      questionNo: "3",
      sectionTitle: "实验探究",
      pageStart: 1,
      pageEnd: 2,
      hasCrossPage: true,
      hasSharedStem: true,
      regionsJson: JSON.stringify([{ page: 1, x: 10, y: 20, w: 300, h: 120 }]),
      maxScore: 4,
    },
  });
  await prisma.questionAnnotation.createMany({
    data: [
      {
        questionId: question.id,
        dimension: "misconception",
        tag: "混淆Cl2与HClO漂白原理",
        description: "学生易把褪色直接归因于漂白粉或Cl2本身",
        source: "ai",
      },
      {
        questionId: question.id,
        dimension: "teaching_goal",
        tag: "区分SO2可逆漂白与HClO不可逆氧化漂白",
        source: "teacher",
      },
    ],
  });

  return {
    suffix,
    semester,
    classA,
    classB,
    sessionA,
    nextSessionA,
    material,
    question,
    v1,
    appearance,
  };
}

beforeEach(async () => {
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-qresp-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
  vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", path.join(runtimeRoot, "student-media"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(runtimeRoot, { recursive: true, force: true });
});

async function createEnrolledStudent(
  semesterId: string,
  classId: string,
  code: string,
  name: string,
) {
  const student = await prisma.student.create({
    data: { studentId: code, name, gender: "未知" },
  });
  await prisma.studentClassEnrollment.create({
    data: { semesterId, classId, studentId: student.id, rosterStatus: "ACTIVE" },
  });
  return student;
}

describe("question response, evidence, shortlist, and matrix services", () => {
  it("separates four response layers, prevents collapsing prompted_correct into independent_correct, and pins v1 on v2 update", async () => {
    const fx = await createBaseQuestionFixture();
    const zhangSan = await createEnrolledStudent(fx.semester.id, fx.classA.id, `test-zs-${fx.suffix}`, "张三");
    const liSi = await createEnrolledStudent(fx.semester.id, fx.classA.id, `test-ls-${fx.suffix}`, "李四");
    const initialCrop = await createSyntheticPngBuffer(10);
    const revisedCrop = await createSyntheticPngBuffer(88);

    const receipts = await recordQuestionResponses([
      {
        idempotencyKey: `resp-zs-${fx.suffix}`,
        questionId: fx.question.id,
        sourceAppearanceId: fx.appearance.id,
        studentId: zhangSan.id,
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "选B，HClO将品红氧化褪色，加热不恢复",
        score: 4,
        maxScore: 4,
        aiDiagnosis: { mastery: "solid", confidence: 0.92 },
        teacherComment: "表述完整",
      },
      {
        idempotencyKey: `resp-ls-${fx.suffix}`,
        questionId: fx.question.id,
        sourceAppearanceId: fx.appearance.id,
        studentId: liSi.id,
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        // Even if caller passes independent, non-empty prompts normalize to prompted -> prompted_correct.
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "褪色直接解释为漂白，认为加热会恢复",
        initialImageBuffer: initialCrop,
        initialLocator: { page: 1, x: 50, y: 80, w: 200, h: 60 },
        prompts: [
          { step: 1, promptText: "对比SO2与HClO的漂白机理是否可逆", hintType: "mechanism_hint" },
        ],
        revisedAnswerText: "选B，HClO为强氧化性永久漂白，加热不恢复",
        revisedImageBuffer: revisedCrop,
        score: 3,
        maxScore: 4,
        aiDiagnosis: { stuckPoint: "混淆物理/化合漂白与氧化漂白" },
        teacherComment: "提示后能自行改对，下节复测独立迁移",
      },
    ]);

    expect(receipts).toHaveLength(2);
    expect(receipts[0]).toMatchObject({
      idempotencyKey: `resp-zs-${fx.suffix}`,
      status: "created",
      classification: "independent_correct",
      questionVersionId: fx.v1.id,
    });
    expect(receipts[1]).toMatchObject({
      idempotencyKey: `resp-ls-${fx.suffix}`,
      status: "created",
      classification: "prompted_correct",
      questionVersionId: fx.v1.id,
    });

    // Reusing a key without the original evidence is a conflict.
    const dupReceipts = await recordQuestionResponses([
      {
        idempotencyKey: `resp-ls-${fx.suffix}`,
        questionId: fx.question.id,
        studentId: liSi.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
      },
    ]);
    expect(dupReceipts[0]).toMatchObject({
      status: "conflict",
    });

    const matrixBefore = await buildQuestionResponseMatrix({
      classIds: [fx.classA.id],
      questionIds: [fx.question.id],
    });
    expect(matrixBefore.summary.independentCorrectCount).toBe(1);
    expect(matrixBefore.summary.classificationCounts.prompted_correct).toBe(1);

    // Zero FeedbackPlan exists yet queryQuestions still retrieves prompted_correct evidence.
    expect(await prisma.feedbackPlan.count()).toBe(0);
    const queryHit = await queryQuestions({ classification: "prompted_correct" });
    expect(queryHit.total).toBe(1);
    const hit = queryHit.items[0]!;
    expect(hit.matchedResponses).toHaveLength(1);
    expect(hit.matchedResponses[0]!.studentName).toBe("李四");
    expect(hit.responses).toHaveLength(2);
    expect(hit.comparisonSummary.summaryText).toContain("张三(independent_correct)");
    expect(hit.comparisonSummary.summaryText).toContain("李四(prompted_correct)");
    expect(hit.comparisonSummary.summaryText).toContain("对比SO2与HClO");
    expect(hit.evidenceLocators.appearances[0]!.pageStart).toBe(1);
    expect(hit.evidenceLocators.responses.find((r) => r.studentId === liSi.id)?.initialImageAssetId).toBeTruthy();

    // Update Question to v2 (OCR correction): historical responses remain pinned to v1.
    const v2 = await prisma.questionVersion.create({
      data: {
        questionId: fx.question.id,
        versionNumber: 2,
        changeKind: "ocr_correction",
        sharedStemText: fx.v1.sharedStemText,
        stemText: "将 Cl2 通入品红溶液后褪色，充分加热后颜色是否恢复？请写出原因。",
        optionsJson: fx.v1.optionsJson,
        answerText: "B",
        analysisText: "HClO 具有强氧化性，使有机色素不可逆氧化褪色。",
        analysisStatus: "complete",
        createdBy: "teacher",
        changeNote: "补充“充分”二字与解析",
      },
    });
    await prisma.question.update({
      where: { id: fx.question.id },
      data: { currentVersionId: v2.id, analysisStatus: "complete" },
    });

    const detail = await getQuestionDetail(fx.question.id);
    expect(detail.versions.map((v) => v.versionNumber)).toEqual([1, 2]);
    expect(detail.annotationsBySource.ai).toHaveLength(1);
    expect(detail.annotationsBySource.teacher).toHaveLength(1);
    expect(detail.responses).toHaveLength(2);
    for (const r of detail.responses) {
      expect(r.questionVersionId).toBe(fx.v1.id);
      expect(r.versionComparison.isOutdated).toBe(true);
      expect(r.versionComparison.notice).toContain("v1");
      expect(r.versionComparison.notice).toContain("v2");
    }
    const serializedDetail = JSON.stringify(detail);
    expect(serializedDetail).not.toContain("relativeLocator");
    expect(serializedDetail).not.toContain(runtimeRoot);

    const matrixAfterV2 = await buildQuestionResponseMatrix({
      classIds: [fx.classA.id],
      questionIds: [fx.question.id],
    });
    expect(matrixAfterV2.rows.every((row) => row.cells[fx.question.id]?.questionVersionId === fx.v1.id)).toBe(true);
    expect(matrixAfterV2.rows.every((row) => row.cells[fx.question.id]?.isOutdatedVersion === true)).toBe(true);
  });

  it("handles shortlist seen status ('未查到记录'), keeps actualUsageCount +0, and protects question/responses on removal", async () => {
    const fx = await createBaseQuestionFixture();
    const zhangSan = await createEnrolledStudent(fx.semester.id, fx.classA.id, `test-s1-${fx.suffix}`, "张三");
    const wangWu = await createEnrolledStudent(fx.semester.id, fx.classA.id, `test-s2-${fx.suffix}`, "王五");

    await recordQuestionResponses([
      {
        idempotencyKey: `shortlist-resp-${fx.suffix}`,
        questionId: fx.question.id,
        studentId: zhangSan.id,
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        prompts: [{ promptText: "注意氧化漂白" }],
      },
    ]);

    const usageBefore = await prisma.questionUsageRecord.count({ where: { questionId: fx.question.id } });
    const shortlisted = await shortlistQuestionForSession({
      targetSessionId: fx.nextSessionA.id,
      questionId: fx.question.id,
      selectionReason: "下节复测提示后改对迁移",
      selectionSourceRef: (await createReportSelectionSnapshot({ filters: { questionIds: [fx.question.id] } })).selectionId,
    });

    expect(shortlisted.actualUsageCount).toBe(usageBefore);
    expect(await prisma.questionUsageRecord.count({ where: { questionId: fx.question.id } })).toBe(usageBefore);

    const zhangSeen = shortlisted.seenSummary.find((s) => s.studentId === zhangSan.id);
    const wangSeen = shortlisted.seenSummary.find((s) => s.studentId === wangWu.id);
    expect(zhangSeen).toMatchObject({ seenStatus: "seen", lastClassification: "prompted_correct" });
    expect(wangSeen).toMatchObject({ seenStatus: "no_record", displayLabel: "未查到记录" });
    expect(JSON.stringify(shortlisted)).not.toContain("从未见过");

    const list = await getSessionQuestionShortlist(fx.nextSessionA.id);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.item.selectionReason).toBe("下节复测提示后改对迁移");

    const removed = await removeShortlistedQuestion({
      targetSessionId: fx.nextSessionA.id,
      questionId: fx.question.id,
    });
    expect(removed.status).toBe("removed");
    expect((await getSessionQuestionShortlist(fx.nextSessionA.id)).items).toHaveLength(0);
    expect(await prisma.question.findUnique({ where: { id: fx.question.id } })).not.toBeNull();
    expect(await prisma.studentQuestionResponse.count({ where: { questionId: fx.question.id } })).toBe(1);
  });
  it("matches Section 5 hand-calculable regression sample, sel_ snapshot immutability, change detection, and authorization bounds", async () => {
    const fx = await createBaseQuestionFixture();
    const sessionB = await prisma.classSession.create({
      data: {
        code: `20990101${fx.suffix.slice(0, 4)}09`,
        semesterId: fx.semester.id,
        semesterNumber: 1,
        lessonNumber: 1,
        date: "2099-01-11",
        classId: fx.classB.id,
      },
    });

    type PlanSpec = {
      classId: string;
      sessionId: string;
      label: string;
      submissionStatus: "submitted" | "missing";
      assistLevel: "independent" | "prompted" | "unknown";
      outcome: "correct" | "wrong" | "ungraded";
      initialAnswerText: string | null;
      prompts: Array<{ promptText: string }>;
    };

    const specs: PlanSpec[] = [];
    // Class A (6): 3 independent_correct, 2 prompted_correct, 1 prompted_wrong, 0 missing
    for (let i = 1; i <= 3; i += 1) {
      specs.push({
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        label: `A独立对${i}`,
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "选B，HClO不可逆氧化漂白",
        prompts: [],
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      specs.push({
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        label: `A提示对${i}`,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "把褪色直接解释为漂白",
        prompts: [{ promptText: "请区分漂白类型与可逆性" }],
      });
    }
    specs.push({
      classId: fx.classA.id,
      sessionId: fx.sessionA.id,
      label: "A提示错1",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "wrong",
      initialAnswerText: "认为Cl2物理吸附加热恢复",
      prompts: [{ promptText: "回忆氯水成分" }],
    });

    // Class B (20): 13 independent_correct, 4 prompted_correct (2 explained + 2 option-only), 1 prompted_wrong, 2 missing
    for (let i = 1; i <= 13; i += 1) {
      specs.push({
        classId: fx.classB.id,
        sessionId: sessionB.id,
        label: `B独立对${i}`,
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "选B，HClO强氧化性",
        prompts: [],
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      specs.push({
        classId: fx.classB.id,
        sessionId: sessionB.id,
        label: `B提示对有解释${i}`,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "把褪色直接解释为漂白",
        prompts: [{ promptText: "提示区分HClO氧化漂白" }],
      });
    }
    for (let i = 1; i <= 2; i += 1) {
      specs.push({
        classId: fx.classB.id,
        sessionId: sessionB.id,
        label: `B提示对仅选项${i}`,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: i === 1 ? "A" : "选A",
        prompts: [{ promptText: "提示重新审题" }],
      });
    }
    specs.push({
      classId: fx.classB.id,
      sessionId: sessionB.id,
      label: "B提示错1",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "wrong",
      initialAnswerText: "A",
      prompts: [{ promptText: "考虑加热条件" }],
    });
    for (let i = 1; i <= 2; i += 1) {
      specs.push({
        classId: fx.classB.id,
        sessionId: sessionB.id,
        label: `B未交${i}`,
        submissionStatus: "missing",
        assistLevel: "unknown",
        outcome: "ungraded",
        initialAnswerText: null,
        prompts: [],
      });
    }

    const students = await Promise.all(
      specs.map((spec, idx) =>
        createEnrolledStudent(
          fx.semester.id,
          spec.classId,
          `test-reg-${fx.suffix}-${idx + 1}`,
          `测试学生${idx + 1}-${spec.label}`,
        )),
    );

    const batchReceipts = await recordQuestionResponses(
      specs.map((spec, idx) => ({
        idempotencyKey: `reg-${fx.suffix}-${idx + 1}`,
        questionId: fx.question.id,
        questionVersionId: fx.v1.id,
        sourceAppearanceId: fx.appearance.id,
        studentId: students[idx]!.id,
        classId: spec.classId,
        sessionId: spec.sessionId,
        occurredAt: "2099-01-11",
        submissionStatus: spec.submissionStatus,
        assistLevel: spec.assistLevel,
        outcome: spec.outcome,
        initialAnswerText: spec.initialAnswerText,
        prompts: spec.prompts,
      })),
    );
    expect(batchReceipts.every((r) => r.status === "created")).toBe(true);

    const matrix = await buildQuestionResponseMatrix({
      classIds: [fx.classA.id, fx.classB.id],
      questionIds: [fx.question.id],
    });

    expect(matrix.rows).toHaveLength(26);
    expect(matrix.summary.submittedCount).toBe(24);
    expect(matrix.summary.assignedCount).toBe(26);
    expect(matrix.summary.independentCorrectCount).toBe(16);
    expect(matrix.summary.independentCorrectRateBySubmitted.display).toBe("16/24");
    expect(matrix.summary.independentCorrectRateByAssigned.display).toBe("16/26");
    expect(matrix.summary.classificationCounts).toEqual({
      independent_correct: 16,
      prompted_correct: 6,
      prompted_wrong: 2,
      independent_wrong: 0,
      missing: 2,
      unknown: 0,
    });
    expect(matrix.summary.evidenceCredibilitySummary.promptedCorrectBreakdown).toMatchObject({
      total: 6,
      withExplanationCount: 4,
      optionOnlyCount: 2,
      insufficientEvidenceCount: 2,
    });
    expect(
      matrix.summary.evidenceCredibilitySummary.promptedCorrectBreakdown.commonInitialExpressions[0],
    ).toMatchObject({
      expression: "把褪色直接解释为漂白",
      count: 4,
    });

    // Filtering prompted_correct selects strictly the 6 students.
    const promptedOnly = await buildQuestionResponseMatrix({
      classIds: [fx.classA.id, fx.classB.id],
      questionIds: [fx.question.id],
      classifications: ["prompted_correct"],
    });
    expect(promptedOnly.rows).toHaveLength(6);

    // Create sel_... snapshot over full 26-student cohort, then mutate data.
    const snapshot = await createReportSelectionSnapshot({
      filters: {
        classIds: [fx.classA.id, fx.classB.id],
        questionIds: [fx.question.id],
      },
      denominatorMode: "submitted",
    });
    expect(snapshot.selectionId).toMatch(/^sel_[A-Za-z0-9]{6,16}$/);

    // Add a late response for one missing student -> dataFingerprint must change while original snapshot stays 16/24 & 16/26.
    const missingStudent = students[24]!;
    await recordQuestionResponses([
      {
        idempotencyKey: `reg-late-${fx.suffix}`,
        questionId: fx.question.id,
        questionVersionId: fx.v1.id,
        studentId: missingStudent.id,
        classId: fx.classB.id,
        sessionId: sessionB.id,
        occurredAt: "2099-01-12",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "选B，补交独立作答",
      },
    ]);

    const resolved = await resolveReportSelectionSnapshot(snapshot.selectionId);
    expect(resolved.dataChangedSinceSnapshot).toBe(true);
    expect(resolved.originalSnapshot.summary.submittedCount).toBe(24);
    expect(resolved.originalSnapshot.summary.independentCorrectRateBySubmitted.display).toBe("16/24");
    expect(resolved.originalSnapshot.summary.independentCorrectRateByAssigned.display).toBe("16/26");
    expect(resolved.currentSnapshot.summary.submittedCount).toBe(25);
    expect(resolved.currentSnapshot.summary.independentCorrectCount).toBe(17);

    // Authorization check: unauthorized class/student cannot resolve or expand scope via sel_...
    const unrelatedClass = await prisma.class.create({
      data: { semesterId: fx.semester.id, code: `TEST-OTHER-${fx.suffix}`, name: "无权班级" },
    });
    await expect(
      resolveReportSelectionSnapshot(snapshot.selectionId, {
        authorizedClassIds: [unrelatedClass.id],
      }),
    ).rejects.toThrow("无权访问");

    const classAOnly = await resolveReportSelectionSnapshot(snapshot.selectionId, {
      authorizedClassIds: [fx.classA.id],
    });
    expect(classAOnly.restrictedByAuthorization).toBe(true);
    expect(classAOnly.originalSnapshot.rows).toHaveLength(6);
    expect(classAOnly.originalSnapshot.rows.every((r) => r.classId === fx.classA.id)).toBe(true);
    expect(classAOnly.currentSnapshot.rows.every((r) => r.classId === fx.classA.id)).toBe(true);
  });

  it("supports per-item error receipts in batch writes and excludeUsedForStudentIds / excludeSessionIds filtering", async () => {
    const fx = await createBaseQuestionFixture();
    const zhangSan = await createEnrolledStudent(fx.semester.id, fx.classA.id, `test-ex1-${fx.suffix}`, "张三");
    const liSi = await createEnrolledStudent(fx.semester.id, fx.classB.id, `test-ex2-${fx.suffix}`, "李四");

    const q2 = await prisma.question.create({
      data: { subject: "chemistry", level: "L1", analysisStatus: "complete" },
    });
    const q2v1 = await prisma.questionVersion.create({
      data: {
        questionId: q2.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "钠与水反应的离子方程式书写",
        optionsJson: "[]",
        createdBy: "teacher",
      },
    });
    await prisma.question.update({ where: { id: q2.id }, data: { currentVersionId: q2v1.id } });

    const receipts = await recordQuestionResponses([
      {
        idempotencyKey: `batch-bad-${fx.suffix}`,
        questionId: "non-existent-question-id",
        studentId: zhangSan.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
      },
      {
        idempotencyKey: `batch-good-${fx.suffix}`,
        questionId: fx.question.id,
        studentId: zhangSan.id,
        classId: fx.classA.id,
        sessionId: fx.sessionA.id,
        occurredAt: "2099-01-10",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        prompts: [{ promptText: "注意氧化漂白" }],
      },
    ]);

    expect(receipts[0]).toMatchObject({ idempotencyKey: `batch-bad-${fx.suffix}`, status: "error" });
    expect(receipts[1]).toMatchObject({
      idempotencyKey: `batch-good-${fx.suffix}`,
      status: "created",
      classification: "prompted_correct",
    });

    const excludedForZhang = await queryQuestions({
      excludeUsedForStudentIds: [zhangSan.id],
    });
    expect(excludedForZhang.items.some((i) => i.questionId === fx.question.id)).toBe(false);
    expect(excludedForZhang.items.some((i) => i.questionId === q2.id)).toBe(true);

    const excludedForLi = await queryQuestions({
      excludeUsedForStudentIds: [liSi.id],
      hasPromptedCorrect: true,
    });
    expect(excludedForLi.items.some((i) => i.questionId === fx.question.id)).toBe(true);

    const excludedBySession = await queryQuestions({
      excludeSessionIds: [fx.sessionA.id],
    });
    expect(excludedBySession.items.some((i) => i.questionId === fx.question.id)).toBe(false);
  });
});

it("checks attribution, preserves historical lessons and limits the snapshot to selected evidence", async () => {
  const fx = await createBaseQuestionFixture();
  const a = await createEnrolledStudent(fx.semester.id, fx.classA.id, "test-a-" + fx.suffix, "甲");
  const b = await createEnrolledStudent(fx.semester.id, fx.classB.id, "test-b-" + fx.suffix, "乙");
  await prisma.studentClassEnrollment.updateMany({ where: { studentId: a.id }, data: { rosterStatus: "INACTIVE" } });
  const base = { idempotencyKey: "history-" + fx.suffix, questionId: fx.question.id, studentId: a.id,
    sessionId: fx.sessionA.id, occurredAt: "2099-01-10", submissionStatus: "submitted" as const };
  const invalid = await recordQuestionResponses([{ ...base, studentId: b.id }, { ...base, classId: fx.classB.id },
    { ...base, semesterId: "other" }]);
  expect(invalid.map(x => x.status)).toEqual(["error", "error", "error"]);
  const race = { ...base, idempotencyKey: base.idempotencyKey + "-race", studentId: b.id, classId: fx.classB.id, sessionId: null };
  const concurrent = await Promise.all(["A", "B"].map(initialAnswerText => recordQuestionResponses([{ ...race, initialAnswerText }])));
  expect(concurrent.flat().map(x => x.status).sort()).toEqual(["conflict", "created"]);
  const first = { ...base, initialLocator: { page: 1, line: 2 } };
  const results = await recordQuestionResponses([first, { ...base, initialLocator: { line: 2, page: 1 }, prompts: [] },
    { ...base, idempotencyKey: base.idempotencyKey + "-2", sessionId: fx.nextSessionA.id, outcome: "correct" }]);
  expect(results.map(x => x.status)).toEqual(["created", "deduplicated", "created"]);
  const filters = { classIds: [fx.classA.id, fx.classB.id], questionIds: [fx.question.id] };
  await expect(createReportSelectionSnapshot({ filters, selectedQuestionIds: ["outside"] })).rejects.toThrow(/范围/);
  await expect(createReportSelectionSnapshot({ filters, selectedStudentIds: ["outside"] })).rejects.toThrow(/范围/);
  const snap = await createReportSelectionSnapshot({ filters, selectedStudentIds: [a.id] });
  expect(snap.snapshot.summary).toMatchObject({ studentCount: 1, submittedCount: 2, ungradedCount: 1, unknownCount: 1 });
  expect(snap.snapshot.rows.map(r => r.cells[fx.question.id]?.responseId)).toEqual([results[0].responseId, results[2].responseId]);
  expect(await resolveReportSelectionSnapshot(snap.selectionId)).toMatchObject({
    dataChangedSinceSnapshot: false, originalFingerprint: snap.dataFingerprint, selectedStudentIds: [a.id],
  });
  await prisma.class.update({ where: { id: fx.classA.id }, data: { deletedAt: new Date() } });
  try {
    expect((await recordQuestionResponses([{ ...base, idempotencyKey: base.idempotencyKey + "-3" }]))[0].status).toBe("error");
    await expect(resolveReportSelectionSnapshot(snap.selectionId)).rejects.toThrow(/无权/);
  } finally {
    await prisma.class.update({ where: { id: fx.classA.id }, data: { deletedAt: null } });
  }
});
