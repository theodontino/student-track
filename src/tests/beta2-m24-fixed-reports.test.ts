import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { GET as getFixedReport, POST as postExportReport } from "@/app/api/reports/fixed/route";
import { GET as getSavedViews, POST as postSavedView } from "@/app/api/reports/views/route";
import { DELETE as deleteSavedView, GET as getSavedViewById } from "@/app/api/reports/views/[id]/route";
import { prisma } from "@/lib/prisma";
import {
  buildClassCapabilityComparisonReport,
  buildObservationCoverageReport,
  buildQuestionUsageHistoryReport,
  buildStudentLongitudinalReport,
  createSavedReportView,
  exportStampedReport,
  listSavedReportViews,
  resolveSavedReportView,
} from "@/services/fixed-reports-service";
import {
  buildQuestionResponseMatrix,
  createReportSelectionSnapshot,
} from "@/services/question-matrix-service";
import {
  recordQuestionResponses,
  shortlistQuestionForSession,
} from "@/services/question-response-service";
import { storeQuestionAsset } from "@/services/question-asset-storage";

let runtimeRoot = "";
const cleanup = {
  viewIds: [] as string[],
  selectionIds: [] as string[],
  questionIds: [] as string[],
  materialIds: [] as string[],
  studentIds: [] as string[],
  semesterIds: [] as string[],
};

beforeEach(async () => {
  cleanup.viewIds = [];
  cleanup.selectionIds = [];
  cleanup.questionIds = [];
  cleanup.materialIds = [];
  cleanup.studentIds = [];
  cleanup.semesterIds = [];
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m24-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
    if (cleanup.viewIds.length > 0) {
      await prisma.savedReportView.deleteMany({ where: { id: { in: cleanup.viewIds } } });
    }
    if (cleanup.selectionIds.length > 0) {
      await prisma.reportSelectionSnapshot.deleteMany({ where: { id: { in: cleanup.selectionIds } } });
    }
    if (cleanup.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionAnnotation.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.question.deleteMany({ where: { id: { in: cleanup.questionIds } } });
    }
    if (cleanup.materialIds.length > 0) {
      await prisma.sourceMaterial.deleteMany({ where: { id: { in: cleanup.materialIds } } });
    }
    if (cleanup.studentIds.length > 0) {
      await prisma.teacherObservation.deleteMany({ where: { studentId: { in: cleanup.studentIds } } });
      await prisma.stepElementEncounter.deleteMany({ where: { studentId: { in: cleanup.studentIds } } });
      await prisma.stepCardAssignment.deleteMany({ where: { studentId: { in: cleanup.studentIds } } });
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

async function seedQuestion(stemText: string, questionNo: string, suffix: string) {
  const bytes = Buffer.from(`%PDF-1.4 ${stemText}-${suffix}`);
  const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      title: `合成测试卷-${suffix}`,
      sourceKind: "pdf",
      fileAssetId: asset.id,
      mimeType: "application/pdf",
      pageCount: 1,
    },
  });
  cleanup.materialIds.push(material.id);

  const q = await prisma.question.create({ data: { subject: "chemistry", level: "L2" } });
  cleanup.questionIds.push(q.id);
  const v = await prisma.questionVersion.create({
    data: {
      questionId: q.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText,
      answerText: "HClO强氧化性不可逆漂白",
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: q.id }, data: { currentVersionId: v.id } });
  const app = await prisma.questionSourceAppearance.create({
    data: {
      materialId: material.id,
      questionId: q.id,
      locatorFingerprint: `loc-${q.id}-${questionNo}`,
      questionNo,
      pageStart: 1,
      pageEnd: 1,
    },
  });
  return { question: q, version: v, appearance: app };
}

describe("Beta 2 M2.4 fixed reports, §5 verification, saved views & stamped export", () => {
  it("Test 1: passes §5 hand-calculable fixed sample (26 assigned, 24 submitted, 16 independent_correct, 6 prompted_correct -> sel_ -> shortlist)", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `S5-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);

    const [classA, classB] = await Promise.all([
      prisma.class.create({ data: { semesterId: sem.id, code: `A-${suffix}`, name: "A班" } }),
      prisma.class.create({ data: { semesterId: sem.id, code: `B-${suffix}`, name: "B班" } }),
    ]);
    const [sessionA, sessionB, nextSessionA] = await Promise.all([
      prisma.classSession.create({
        data: { code: `20990301${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-03-01", classId: classA.id },
      }),
      prisma.classSession.create({
        data: { code: `20990301${suffix.slice(0, 4)}02`, semesterId: sem.id, semesterNumber: 2, lessonNumber: 1, date: "2099-03-01", classId: classB.id },
      }),
      prisma.classSession.create({
        data: { code: `20990308${suffix.slice(0, 4)}03`, semesterId: sem.id, semesterNumber: 3, lessonNumber: 2, date: "2099-03-08", classId: classA.id },
      }),
    ]);

    const q3 = await seedQuestion("氯水通入品红溶液褪色的本质原因是什么？", "3", `q3-${suffix}`);
    const qNew = await seedQuestion("3分钟巩固题：区分SO2与Cl2漂白品红溶液的可逆性。", "4", `qnew-${suffix}`);

    const studentsA = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        prisma.student.create({ data: { name: `A生${String(i + 1).padStart(2, "0")}`, studentId: `s5-a-${i}-${suffix}`, gender: "男" } }),
      ),
    );
    const studentsB = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        prisma.student.create({ data: { name: `B生${String(i + 1).padStart(2, "0")}`, studentId: `s5-b-${i}-${suffix}`, gender: "女" } }),
      ),
    );
    cleanup.studentIds.push(...studentsA.map((s) => s.id), ...studentsB.map((s) => s.id));

    await prisma.studentClassEnrollment.createMany({
      data: [
        ...studentsA.map((s) => ({ studentId: s.id, semesterId: sem.id, classId: classA.id, rosterStatus: "ACTIVE" as const })),
        ...studentsB.map((s) => ({ studentId: s.id, semesterId: sem.id, classId: classB.id, rosterStatus: "ACTIVE" as const })),
      ],
    });

    const items: Parameters<typeof recordQuestionResponses>[0] = [];
    // Class A (6): 3 independent_correct, 2 prompted_correct, 1 prompted_wrong
    for (let i = 0; i < 6; i += 1) {
      const st = studentsA[i]!;
      if (i < 3) {
        items.push({
          idempotencyKey: `s5-a-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classA.id,
          sessionId: sessionA.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "correct",
          initialAnswerText: "次氯酸氧化漂白",
        });
      } else if (i < 5) {
        items.push({
          idempotencyKey: `s5-a-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classA.id,
          sessionId: sessionA.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "correct",
          initialAnswerText: "漂白（褪色直接解释为漂白）",
          prompts: [{ step: 1, promptText: "请区分吸附和氧化漂白" }],
          revisedAnswerText: "HClO强氧化性漂白",
        });
      } else {
        items.push({
          idempotencyKey: `s5-a-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classA.id,
          sessionId: sessionA.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "wrong",
          initialAnswerText: "二氧化硫漂白",
          prompts: [{ step: 1, promptText: "再看氯气与水反应产物" }],
        });
      }
    }

    // Class B (20): 13 independent_correct, 4 prompted_correct (2 text + 2 option-only), 1 prompted_wrong, 2 missing
    for (let i = 0; i < 20; i += 1) {
      const st = studentsB[i]!;
      if (i < 13) {
        items.push({
          idempotencyKey: `s5-b-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classB.id,
          sessionId: sessionB.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "correct",
          initialAnswerText: "HClO强氧化漂白",
        });
      } else if (i < 15) {
        items.push({
          idempotencyKey: `s5-b-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classB.id,
          sessionId: sessionB.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "correct",
          initialAnswerText: "漂白（褪色直接解释为漂白）",
          prompts: [{ step: 1, promptText: "指出具体氧化性微粒" }],
          revisedAnswerText: "HClO氧化漂白",
        });
      } else if (i < 17) {
        items.push({
          idempotencyKey: `s5-b-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classB.id,
          sessionId: sessionB.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "correct",
          initialAnswerText: i === 15 ? "B" : "C",
          prompts: [{ step: 1, promptText: "请写出理由" }],
          revisedAnswerText: "HClO强氧化性",
        });
      } else if (i === 17) {
        items.push({
          idempotencyKey: `s5-b-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classB.id,
          sessionId: sessionB.id,
          occurredAt: "2099-03-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "wrong",
          initialAnswerText: "A",
          prompts: [{ step: 1, promptText: "注意加热是否恢复" }],
        });
      } else {
        items.push({
          idempotencyKey: `s5-b-${i}-${suffix}`,
          questionId: q3.question.id,
          questionVersionId: q3.version.id,
          sourceAppearanceId: q3.appearance.id,
          studentId: st.id,
          classId: classB.id,
          sessionId: sessionB.id,
          occurredAt: "2099-03-01",
          submissionStatus: "missing",
          assistLevel: "unknown",
          outcome: "ungraded",
        });
      }
    }

    await recordQuestionResponses(items);

    const fullMatrix = await buildQuestionResponseMatrix({
      semesterId: sem.id,
      questionIds: [q3.question.id],
    });
    expect(fullMatrix.summary.submittedCount).toBe(24);
    expect(fullMatrix.summary.assignedCount).toBe(26);
    expect(fullMatrix.summary.independentCorrectCount).toBe(16);
    expect(fullMatrix.summary.independentCorrectRateBySubmitted.display).toBe("16/24");
    expect(fullMatrix.summary.independentCorrectRateByAssigned.display).toBe("16/26");

    const promptedMatrix = await buildQuestionResponseMatrix({
      semesterId: sem.id,
      questionIds: [q3.question.id],
      classifications: ["prompted_correct"],
    });
    expect(promptedMatrix.rows).toHaveLength(6);
    const pc = promptedMatrix.summary.evidenceCredibilitySummary.promptedCorrectBreakdown;
    expect(pc.total).toBe(6);
    expect(pc.withExplanationCount).toBe(4);
    expect(pc.optionOnlyCount).toBe(2);
    expect(pc.insufficientStudentIds).toHaveLength(2);
    expect(pc.commonInitialExpressions[0]).toMatchObject({
      expression: "漂白（褪色直接解释为漂白）",
      count: 4,
    });
    expect(pc.commonInitialExpressions[0]!.studentIds).toHaveLength(4);

    const sel = await createReportSelectionSnapshot({
      filters: {
        semesterId: sem.id,
        questionIds: [q3.question.id],
        classifications: ["prompted_correct"],
      },
      denominatorMode: "submitted",
    });
    cleanup.selectionIds.push(sel.selectionId);
    expect(sel.selectionId).toMatch(/^sel_/);
    expect(sel.selectedStudentIds).toHaveLength(6);

    const shortlisted = await shortlistQuestionForSession({
      targetSessionId: nextSessionA.id,
      questionId: qNew.question.id,
      selectionReason: "针对提示后答对且含漂白表述混淆的6名学生巩固3分钟",
      selectionSourceRef: sel.selectionId,
      studentIds: sel.selectedStudentIds,
    });
    expect(shortlisted.item.selectionSourceRef).toBe(sel.selectionId);
    expect(shortlisted.actualUsageCount).toBe(0);
    expect(shortlisted.seenSummary.every((s) => s.displayLabel === "未查到记录")).toBe(true);
  });

  it("Test 2: computes all 4 Beta 2 fixed reports accurately without collapsing missing/ungraded/unknown or shortlist vs usage", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `R4-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);

    const [cls1, cls2] = await Promise.all([
      prisma.class.create({ data: { semesterId: sem.id, code: `C1-${suffix}`, name: "一班" } }),
      prisma.class.create({ data: { semesterId: sem.id, code: `C2-${suffix}`, name: "二班" } }),
    ]);
    const [ses1, ses2, sesNext] = await Promise.all([
      prisma.classSession.create({
        data: { code: `20990401${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-04-01", classId: cls1.id },
      }),
      prisma.classSession.create({
        data: { code: `20990402${suffix.slice(0, 4)}02`, semesterId: sem.id, semesterNumber: 2, lessonNumber: 1, date: "2099-04-02", classId: cls2.id },
      }),
      prisma.classSession.create({
        data: { code: `20990408${suffix.slice(0, 4)}03`, semesterId: sem.id, semesterNumber: 3, lessonNumber: 2, date: "2099-04-08", classId: cls1.id },
      }),
    ]);

    const s1 = await prisma.student.create({ data: { name: "甲生", studentId: `r4-s1-${suffix}`, gender: "男" } });
    const s2 = await prisma.student.create({ data: { name: "乙生", studentId: `r4-s2-${suffix}`, gender: "女" } });
    const s3 = await prisma.student.create({ data: { name: "丙生", studentId: `r4-s3-${suffix}`, gender: "男" } });
    cleanup.studentIds.push(s1.id, s2.id, s3.id);

    await prisma.studentClassEnrollment.createMany({
      data: [
        { studentId: s1.id, semesterId: sem.id, classId: cls1.id, rosterStatus: "ACTIVE" },
        { studentId: s2.id, semesterId: sem.id, classId: cls1.id, rosterStatus: "ACTIVE" },
        { studentId: s3.id, semesterId: sem.id, classId: cls2.id, rosterStatus: "ACTIVE" },
      ],
    });

    const qUsed = await seedQuestion("氯水成分检验", "1", `used-${suffix}`);
    const qUnused = await seedQuestion("备选新题：次氯酸光照分解", "2", `unused-${suffix}`);

    await prisma.questionAnnotation.createMany({
      data: [
        { questionId: qUsed.question.id, questionVersionId: qUsed.version.id, dimension: "knowledge_point", tag: "氯水成分", source: "teacher" },
        { questionId: qUsed.question.id, questionVersionId: qUsed.version.id, dimension: "capability", tag: "实验证据推理", source: "teacher" },
      ],
    });

    await recordQuestionResponses([
      {
        idempotencyKey: `r4-1-${suffix}`,
        questionId: qUsed.question.id,
        questionVersionId: qUsed.version.id,
        studentId: s1.id,
        classId: cls1.id,
        sessionId: ses1.id,
        occurredAt: "2099-04-01",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "含Cl2、HClO",
      },
      {
        idempotencyKey: `r4-2-${suffix}`,
        questionId: qUsed.question.id,
        questionVersionId: qUsed.version.id,
        studentId: s2.id,
        classId: cls1.id,
        sessionId: ses1.id,
        occurredAt: "2099-04-01",
        submissionStatus: "submitted",
        assistLevel: "unknown",
        outcome: "correct",
        initialAnswerText: "含HClO",
      },
      {
        idempotencyKey: `r4-3-${suffix}`,
        questionId: qUsed.question.id,
        questionVersionId: qUsed.version.id,
        studentId: s2.id,
        classId: cls1.id,
        sessionId: sesNext.id,
        occurredAt: "2099-04-08",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "ungraded",
        initialAnswerText: "待批改",
      },
      {
        idempotencyKey: `r4-4-${suffix}`,
        questionId: qUsed.question.id,
        questionVersionId: qUsed.version.id,
        studentId: s3.id,
        classId: cls2.id,
        sessionId: ses2.id,
        occurredAt: "2099-04-02",
        submissionStatus: "missing",
        assistLevel: "unknown",
        outcome: "ungraded",
      },
    ]);

    const longitudinal = await buildStudentLongitudinalReport({ semesterId: sem.id });
    expect(longitudinal.students).toHaveLength(3);
    const s2Row = longitudinal.students.find((s) => s.studentId === s2.id)!;
    expect(s2Row.submittedCount).toBe(2);
    expect(s2Row.ungradedCount).toBe(1);
    expect(s2Row.unknownAssistCount).toBe(1);
    expect(s2Row.points).toHaveLength(2);
    expect(s2Row.points[0]!.occurredAt).toBe("2099-04-01");
    expect(s2Row.points[1]!.occurredAt).toBe("2099-04-08");

    const comparison = await buildClassCapabilityComparisonReport({
      semesterId: sem.id,
      classIds: [cls1.id, cls2.id],
    });
    expect(comparison.allClassesShareExactQuestionSet).toBe(true);
    expect(comparison.comparabilityNotice).toContain("完全相同的题目集合");
    expect(comparison.comparabilityNotice).toContain("仅供趋势参考");
    const c1Row = comparison.classes.find((c) => c.classId === cls1.id)!;
    const c2Row = comparison.classes.find((c) => c.classId === cls2.id)!;
    expect(c1Row.independentCorrectRateBySubmitted.display).toBe("1/3");
    expect(c1Row.ungradedCount).toBe(1);
    expect(c1Row.unknownAssistCount).toBe(1);
    expect(c2Row.independentCorrectRateBySubmitted.display).toBe("0/0");
    expect(c2Row.independentCorrectRateByAssigned.display).toBe("0/1");
    expect(comparison.capabilityDimensions.some((d) => d.dimension === "capability" && d.tag === "实验证据推理")).toBe(true);

    // Observation coverage: s1 observed via TeacherObservation + StepElementEncounter, s3 via StepCardAssignment, s2 unobserved
    await prisma.teacherObservation.create({
      data: {
        studentId: s1.id,
        kind: "focus",
        topic: `topic-${suffix}`,
        title: "课堂提问",
        evidenceSummary: "需巩固氧化漂白",
        analysisVersion: "v1",
        lastDetectedAt: new Date("2099-04-01T10:00:00Z"),
      },
    });
    await prisma.stepElementEncounter.create({
      data: {
        sessionId: ses1.id,
        studentId: s1.id,
        encounterId: `enc-${suffix}`,
        elementNumber: 17,
        elementSymbol: "Cl",
        elementName: "氯",
        action: "issued",
        occurredAt: "2099-04-01",
      },
    });
    await prisma.stepCardAssignment.create({
      data: {
        sessionId: ses2.id,
        assignmentId: `card-${suffix}`,
        studentId: s3.id,
        cardId: "card-17",
        atomicNumber: 17,
        assignedAt: "2099-04-02",
        sourceRevision: 1,
      },
    });

    const coverage = await buildObservationCoverageReport({ semesterId: sem.id });
    expect(coverage.totalStudents).toBe(3);
    expect(coverage.observedStudentCount).toBe(2);
    expect(coverage.unobservedStudentCount).toBe(1);
    expect(coverage.unobservedStudents.map((u) => u.studentId)).toEqual([s2.id]);

    // Question usage history: shortlist qUnused WITHOUT creating usageRecord -> must report "未查到记录"
    await prisma.questionUsageRecord.create({
      data: {
        questionId: qUsed.question.id,
        questionVersionId: qUsed.version.id,
        sessionId: ses1.id,
        usageKind: "taught",
        occurredAt: "2099-04-01",
      },
    });
    await shortlistQuestionForSession({
      targetSessionId: sesNext.id,
      questionId: qUnused.question.id,
      selectionReason: "仅备选尚未实际使用",
    });

    const usageHistory = await buildQuestionUsageHistoryReport({
      questionIds: [qUsed.question.id, qUnused.question.id],
    });
    const usedRow = usageHistory.questions.find((q) => q.questionId === qUsed.question.id)!;
    const unusedRow = usageHistory.questions.find((q) => q.questionId === qUnused.question.id)!;
    expect(usedRow.usageHistoryStatus).toBe("recorded");
    expect(usedRow.actualUsageCount).toBe(1);
    expect(usedRow.responseStudentCount).toBe(2);
    expect(unusedRow.shortlistCount).toBe(1);
    expect(unusedRow.actualUsageCount).toBe(0);
    expect(unusedRow.usageHistoryStatus).toBe("unknown_no_records");
    expect(unusedRow.usageHistoryLabel).toBe("未查到记录");
    expect(unusedRow.usageHistoryLabel).not.toContain("从未见过");
  });

  it("Test 3 & 4: handles live vs snapshot views, auth narrowing, stamped exports, and HTTP routes", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `V-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const cls = await prisma.class.create({ data: { semesterId: sem.id, code: `VC-${suffix}`, name: "视图班" } });
    const ses = await prisma.classSession.create({
      data: { code: `20990501${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-05-01", classId: cls.id },
    });
    const st1 = await prisma.student.create({ data: { name: "视图一", studentId: `vs1-${suffix}`, gender: "男" } });
    const st2 = await prisma.student.create({ data: { name: "视图二", studentId: `vs2-${suffix}`, gender: "女" } });
    cleanup.studentIds.push(st1.id, st2.id);
    await prisma.studentClassEnrollment.createMany({
      data: [
        { studentId: st1.id, semesterId: sem.id, classId: cls.id, rosterStatus: "ACTIVE" },
        { studentId: st2.id, semesterId: sem.id, classId: cls.id, rosterStatus: "ACTIVE" },
      ],
    });
    const q = await seedQuestion("视图验证题", "5", `v-${suffix}`);
    await recordQuestionResponses([{
      idempotencyKey: `vr1-${suffix}`,
      questionId: q.question.id,
      questionVersionId: q.version.id,
      studentId: st1.id,
      classId: cls.id,
      sessionId: ses.id,
      occurredAt: "2099-05-01",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      initialAnswerText: "正确作答",
    }]);

    const liveView = await createSavedReportView({
      name: `动态视图-${suffix}`,
      reportKind: "student_longitudinal",
      viewMode: "live",
      filters: { semesterId: sem.id, classIds: [cls.id], denominatorMode: "submitted" },
    });
    const snapView = await createSavedReportView({
      name: `静态快照-${suffix}`,
      reportKind: "student_longitudinal",
      viewMode: "snapshot",
      filters: { semesterId: sem.id, classIds: [cls.id], denominatorMode: "assigned" },
    });
    cleanup.viewIds.push(liveView.id, snapView.id);

    const listed = await listSavedReportViews("student_longitudinal");
    expect(listed.some((v) => v.id === liveView.id && v.viewMode === "live")).toBe(true);
    expect(listed.some((v) => v.id === snapView.id && v.viewMode === "snapshot")).toBe(true);

    // Record a second student response AFTER creating both views
    await recordQuestionResponses([{
      idempotencyKey: `vr2-${suffix}`,
      questionId: q.question.id,
      questionVersionId: q.version.id,
      studentId: st2.id,
      classId: cls.id,
      sessionId: ses.id,
      occurredAt: "2099-05-01",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "correct",
      initialAnswerText: "提示后答对",
      prompts: [{ step: 1, promptText: "提示" }],
    }]);

    const resolvedLive = await resolveSavedReportView(liveView.id);
    expect(resolvedLive.mode).toBe("live");
    expect(resolvedLive.report.stamp.sampleSize.students).toBe(2);
    expect(resolvedLive.dataChangedSinceSnapshot).toBe(false);

    const resolvedSnap = await resolveSavedReportView(snapView.id);
    expect(resolvedSnap.mode).toBe("snapshot");
    expect(resolvedSnap.report.stamp.sampleSize.students).toBe(1);
    expect(resolvedSnap.dataChangedSinceSnapshot).toBe(true);
    expect(resolvedSnap.changeSummary.length).toBeGreaterThan(0);

    // Auth scope narrowing: restricting to st1 narrows live view to 1 student; unrelated student throws 403
    const narrowed = await resolveSavedReportView(liveView.id, { authorizedStudentIds: [st1.id] });
    expect(narrowed.restrictedByAuthorization).toBe(true);
    expect(narrowed.report.stamp.sampleSize.students).toBe(1);
    await expect(
      resolveSavedReportView(snapView.id, { authorizedStudentIds: [st2.id] }),
    ).rejects.toMatchObject({ status: 403 });

    const agentSnapshot = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_fixed_report", reportKind: "student_longitudinal", viewId: snapView.id,
      filters: { studentIds: [st2.id] },
    }));
    expect(agentSnapshot.resource).toEqual(resolvedSnap.report);
    await expect(runAgentOperation(AgentOperationSchema.parse({
      operation: "get_fixed_report", reportKind: "observation_coverage", viewId: snapView.id,
    }))).rejects.toThrow("报表类型");

    for (const reportKind of ["question_matrix", "class_capability_comparison", "observation_coverage",
      "student_longitudinal", "question_usage_history"] as const) {
      const frozen = await createSavedReportView({
        name: "test-scoped-" + reportKind, reportKind, viewMode: "snapshot",
        filters: { semesterId: sem.id, studentIds: [st1.id, st2.id] },
      });
      cleanup.viewIds.push(frozen.id);
      for (const grant of [{ authorizedStudentIds: [st1.id] }, { authorizedClassIds: [] }]) {
        await expect(resolveSavedReportView(frozen.id, grant)).rejects.toMatchObject({ status: 403 });
        await expect(exportStampedReport({
          reportKind, format: "json", viewId: frozen.id,
        }, grant)).rejects.toMatchObject({ status: 403 });
      }
    }

    // Stamped exports (csv, markdown, json)
    for (const format of ["csv", "markdown", "json"] as const) {
      const exported = await exportStampedReport({
        reportKind: "student_longitudinal",
        format,
        viewId: snapView.id,
      });
      expect(exported.content).toContain("denominatorFormula");
      expect(exported.content).toContain("missingSummary");
      expect(exported.content).toContain("dataFingerprint");
      expect(exported.content).toContain("sampleSize");
      expect(exported.stamp.viewMode).toBe("snapshot");
    }

    // HTTP route smoke tests
    const fixedGet = await getFixedReport(
      new NextRequest(`http://127.0.0.1:3000/api/reports/fixed?reportKind=student_longitudinal&semesterId=${sem.id}`),
    );
    expect(fixedGet.status).toBe(200);
    const fixedBody = await fixedGet.json();
    expect(fixedBody.stamp.sampleSize.students).toBe(2);

    const exportPost = await postExportReport(new NextRequest("http://127.0.0.1:3000/api/reports/fixed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportKind: "student_longitudinal", format: "markdown", filters: { semesterId: sem.id } }),
    }));
    expect(exportPost.status).toBe(200);
    const exportBody = await exportPost.json();
    expect(exportBody.content).toContain(fixedBody.dataFingerprint);

    const viewPost = await postSavedView(new NextRequest("http://127.0.0.1:3000/api/reports/views", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `HTTP视图-${suffix}`,
        reportKind: "observation_coverage",
        viewMode: "live",
        filters: { semesterId: sem.id },
      }),
    }));
    expect(viewPost.status).toBe(201);
    const httpView = await viewPost.json();
    cleanup.viewIds.push(httpView.id);

    const viewsListRes = await getSavedViews(new NextRequest("http://127.0.0.1:3000/api/reports/views?reportKind=observation_coverage"));
    expect(viewsListRes.status).toBe(200);
    expect((await viewsListRes.json()).items.some((v: { id: string }) => v.id === httpView.id)).toBe(true);

    const badAuthRes = await getSavedViewById(
      new NextRequest(`http://127.0.0.1:3000/api/reports/views/${httpView.id}?authorizedStudentIds=${st1.id}`),
      { params: Promise.resolve({ id: httpView.id }) },
    );
    expect(badAuthRes.status).toBe(400);

    const viewGetRes = await getSavedViewById(
      new NextRequest(`http://127.0.0.1:3000/api/reports/views/${httpView.id}`),
      { params: Promise.resolve({ id: httpView.id }) },
    );
    expect(viewGetRes.status).toBe(200);

    const viewDelRes = await deleteSavedView(
      new NextRequest(`http://127.0.0.1:3000/api/reports/views/${httpView.id}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: httpView.id }) },
    );
    expect(viewDelRes.status).toBe(200);

    const afterDelRes = await getSavedViewById(
      new NextRequest(`http://127.0.0.1:3000/api/reports/views/${httpView.id}`),
      { params: Promise.resolve({ id: httpView.id }) },
    );
    expect(afterDelRes.status).toBe(404);
  });

  it("Test 6: exercises get_fixed_report & manage_saved_report_view through runAgentOperation", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `AgentRpt-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);

    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: `AR-${suffix}`, name: "Agent报表班" },
    });
    const session = await prisma.classSession.create({
      data: {
        code: `20990701${suffix.slice(0, 6)}`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 1,
        date: "2099-07-01",
        classId: klass.id,
      },
    });
    const st = await prisma.student.create({
      data: { name: "Agent测试生", studentId: `ar-st-${suffix}`, gender: "女" },
    });
    cleanup.studentIds.push(st.id);
    await prisma.studentClassEnrollment.create({
      data: { studentId: st.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
    });
    const q = await seedQuestion("Agent报表验证题：写出生石灰与水反应的方程式", "1", `ar-${suffix}`);

    await recordQuestionResponses([{
      idempotencyKey: `ar-resp-${suffix}`,
      questionId: q.question.id,
      questionVersionId: q.version.id,
      sourceAppearanceId: q.appearance.id,
      studentId: st.id,
      classId: klass.id,
      sessionId: session.id,
      occurredAt: "2099-07-01T10:00:00.000Z",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      initialAnswerText: "CaO + H2O = Ca(OH)2",
    }]);

    // 1. get_fixed_report across all 4 Beta 2 kinds + stamped export
    for (const reportKind of [
      "student_longitudinal",
      "class_capability_comparison",
      "observation_coverage",
      "question_usage_history",
    ] as const) {
      const res = await runAgentOperation(AgentOperationSchema.parse({
        operation: "get_fixed_report",
        reportKind,
        filters: { semesterId: sem.id },
      }));
      expect(res.state).toBe("completed");
      expect((res.resource as { reportKind: string; dataFingerprint: string }).reportKind).toBe(reportKind);
      expect((res.resource as { dataFingerprint: string }).dataFingerprint).toMatch(/^[a-f0-9]{64}$/);
    }

    const exportedOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_fixed_report",
      reportKind: "student_longitudinal",
      format: "csv",
      filters: { semesterId: sem.id },
    }));
    const exported = exportedOp.resource as { format: string; content: string; stamp: { sampleSize: { students: number } } };
    expect(exported.format).toBe("csv");
    expect(exported.stamp.sampleSize.students).toBe(1);
    expect(exported.content).toContain("dataFingerprint");

    // 2. manage_saved_report_view: create (createdBy: 'agent'), list, resolve
    const createOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "manage_saved_report_view",
      action: "create",
      name: `Agent收藏快照-${suffix}`,
      reportKind: "student_longitudinal",
      viewMode: "snapshot",
      filters: { semesterId: sem.id },
    }));
    const createdView = createOp.resource as { id: string; createdBy: string; viewMode: string };
    cleanup.viewIds.push(createdView.id);
    expect(createdView.createdBy).toBe("agent");
    expect(createdView.viewMode).toBe("snapshot");

    const listOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "manage_saved_report_view",
      action: "list",
      reportKind: "student_longitudinal",
    }));
    expect((listOp.resource as { items: Array<{ id: string }> }).items.some((item) => item.id === createdView.id)).toBe(true);

    const resolveOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "manage_saved_report_view",
      action: "resolve",
      viewId: createdView.id,
    }));
    expect((resolveOp.resource as { mode: string; dataChangedSinceSnapshot: boolean }).mode).toBe("snapshot");
    expect((resolveOp.resource as { dataChangedSinceSnapshot: boolean }).dataChangedSinceSnapshot).toBe(false);
  });
});
