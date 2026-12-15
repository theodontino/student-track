import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { runAgentOperation } from "@/services/agent-workflow-service";
import {
  GET as getProfileAnalyticsRoute,
  POST as postProfileAnalyticsRoute,
} from "@/app/api/students/[id]/profile-analytics/route";
import { prisma } from "@/lib/prisma";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import { recordQuestionResponses } from "@/services/question-response-service";
import {
  compareMonthlyExamAcrossClasses,
  evaluatePaperComparability,
  getStudentLongitudinalProfile,
  getStudentProfileMemory,
  upsertStudentProfileMemory,
} from "@/services/student-profile-analytics-service";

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
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m24-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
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
      await prisma.teachingMemory.deleteMany({ where: { scopeType: "student", scopeId: { in: cleanup.studentIds } } });
      await prisma.teacherObservation.deleteMany({ where: { studentId: { in: cleanup.studentIds } } });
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

async function createPaperWithQuestions(params: {
  title: string;
  questions: Array<{
    questionNo: string;
    stemText: string;
    level: string;
    maxScore: number;
    knowledgeTag: string;
    capabilityTag?: string;
  }>;
}) {
  const bytes = Buffer.from(`%PDF-1.4 ${params.title}-${randomUUID()}`);
  const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      title: params.title,
      sourceKind: "pdf",
      fileAssetId: asset.id,
      mimeType: "application/pdf",
      pageCount: 1,
      usageScope: "private_teaching",
      pagesJson: JSON.stringify([{ page: 1, text: params.title }]),
    },
  });
  cleanup.materialIds.push(material.id);

  const createdQuestions = [];
  for (let i = 0; i < params.questions.length; i += 1) {
    const spec = params.questions[i];
    const q = await prisma.question.create({
      data: {
        subject: "chemistry",
        level: spec.level,
        analysisStatus: "complete",
      },
    });
    cleanup.questionIds.push(q.id);
    const v = await prisma.questionVersion.create({
      data: {
        questionId: q.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: spec.stemText,
        optionsJson: JSON.stringify(["A", "B", "C", "D"]),
        answerText: "B",
        analysisText: "解析略",
        analysisStatus: "complete",
        diagramAssetIdsJson: JSON.stringify([]),
        createdBy: "teacher",
      },
    });
    await prisma.question.update({
      where: { id: q.id },
      data: { currentVersionId: v.id },
    });
    const app = await prisma.questionSourceAppearance.create({
      data: {
        materialId: material.id,
        questionId: q.id,
        locatorFingerprint: `loc-${material.id}-${spec.questionNo}-${i}`,
        questionNo: spec.questionNo,
        pageStart: 1,
        pageEnd: 1,
        maxScore: spec.maxScore,
      },
    });
    await prisma.questionAnnotation.create({
      data: {
        questionId: q.id,
        questionVersionId: v.id,
        dimension: "knowledge_point",
        tag: spec.knowledgeTag,
        source: "teacher",
        isActive: true,
      },
    });
    if (spec.capabilityTag) {
      await prisma.questionAnnotation.create({
        data: {
          questionId: q.id,
          questionVersionId: v.id,
          dimension: "capability",
          tag: spec.capabilityTag,
          source: "teacher",
          isActive: true,
        },
      });
    }
    createdQuestions.push({ question: q, version: v, appearance: app });
  }

  return { material, questions: createdQuestions };
}

async function seedTwoClassesAndStudents(suffix: string) {
  const semester = await prisma.semester.create({
    data: {
      name: `test-m24-sem-${suffix}`,
      startDate: "2099-01-01",
      endDate: "2099-12-31",
    },
  });
  cleanup.semesterIds.push(semester.id);
  const classA = await prisma.class.create({
    data: { semesterId: semester.id, code: `M24-A-${suffix}`, name: "高三(1)班" },
  });
  const classB = await prisma.class.create({
    data: { semesterId: semester.id, code: `M24-B-${suffix}`, name: "高三(2)班" },
  });
  const sessionA1 = await prisma.classSession.create({
    data: {
      code: `20990601${suffix.slice(0, 6)}`,
      semesterId: semester.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-06-01",
      classId: classA.id,
      displayLabel: "第一次月考",
    },
  });
  const sessionA2 = await prisma.classSession.create({
    data: {
      code: `20990615${suffix.slice(0, 6)}`,
      semesterId: semester.id,
      semesterNumber: 2,
      lessonNumber: 2,
      date: "2099-06-15",
      classId: classA.id,
      displayLabel: "第二次月考",
    },
  });
  const sessionB1 = await prisma.classSession.create({
    data: {
      code: `20990602${suffix.slice(0, 6)}`,
      semesterId: semester.id,
      semesterNumber: 3,
      lessonNumber: 1,
      date: "2099-06-02",
      classId: classB.id,
      displayLabel: "第一次月考",
    },
  });

  const [stuA1, stuA2, stuB1] = await Promise.all([
    prisma.student.create({ data: { name: "张三", studentId: `m24-a1-${suffix}`, gender: "男" } }),
    prisma.student.create({ data: { name: "李四", studentId: `m24-a2-${suffix}`, gender: "女" } }),
    prisma.student.create({ data: { name: "王五", studentId: `m24-b1-${suffix}`, gender: "男" } }),
  ]);
  cleanup.studentIds.push(stuA1.id, stuA2.id, stuB1.id);

  await prisma.studentClassEnrollment.createMany({
    data: [
      { studentId: stuA1.id, semesterId: semester.id, classId: classA.id, rosterStatus: "ACTIVE" },
      { studentId: stuA2.id, semesterId: semester.id, classId: classA.id, rosterStatus: "ACTIVE" },
      { studentId: stuB1.id, semesterId: semester.id, classId: classB.id, rosterStatus: "ACTIVE" },
    ],
  });

  return { semester, classA, classB, sessionA1, sessionA2, sessionB1, stuA1, stuA2, stuB1 };
}

describe("B2-03 Student Profile Analytics, Paper Comparability & Structured TeachingMemory", () => {
  it("compares monthly exam across Class A & B with submitted vs assigned rates and observation drill-down", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { semester, classA, classB, sessionA1, sessionB1, stuA1, stuA2, stuB1 } = await seedTwoClassesAndStudents(suffix);
    const exam1 = await createPaperWithQuestions({
      title: `test-月考卷1-${suffix}`,
      questions: [
        {
          questionNo: "1",
          stemText: `[${suffix}] 强电解质与弱电解质电离平衡判断`,
          level: "L2",
          maxScore: 6,
          knowledgeTag: "电离平衡",
          capabilityTag: "证据推理",
        },
        {
          questionNo: "2",
          stemText: `[${suffix}] 盐类水解与离子浓度大小比较`,
          level: "L3",
          maxScore: 10,
          knowledgeTag: "盐类水解",
          capabilityTag: "模型认知",
        },
      ],
    });
    const [q1, q2] = exam1.questions;

    await recordQuestionResponses([
      {
        idempotencyKey: `m24-r1-${suffix}`,
        questionId: q1.question.id,
        questionVersionId: q1.version.id,
        sourceAppearanceId: q1.appearance.id,
        studentId: stuA1.id,
        classId: classA.id,
        sessionId: sessionA1.id,
        occurredAt: "2099-06-01T10:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        initialAnswerText: "误认为醋酸是强酸且完全电离",
        prompts: [{ step: 1, promptText: "提示检查醋酸是否属于弱电解质", hintType: "concept" }],
        score: 0,
        maxScore: 6,
        teacherComment: "需巩固弱电解质电离常数概念",
      },
      {
        idempotencyKey: `m24-r2-${suffix}`,
        questionId: q2.question.id,
        questionVersionId: q2.version.id,
        sourceAppearanceId: q2.appearance.id,
        studentId: stuA1.id,
        classId: classA.id,
        sessionId: sessionA1.id,
        occurredAt: "2099-06-01T10:05:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "根据电荷守恒与物料守恒推导正确",
        score: 10,
        maxScore: 10,
      },
      {
        idempotencyKey: `m24-r3-${suffix}`,
        questionId: q1.question.id,
        questionVersionId: q1.version.id,
        sourceAppearanceId: q1.appearance.id,
        studentId: stuA2.id,
        classId: classA.id,
        sessionId: sessionA1.id,
        occurredAt: "2099-06-01T10:00:00.000Z",
        submissionStatus: "missing",
        assistLevel: "unknown",
        outcome: "ungraded",
      },
      {
        idempotencyKey: `m24-r4-${suffix}`,
        questionId: q1.question.id,
        questionVersionId: q1.version.id,
        sourceAppearanceId: q1.appearance.id,
        studentId: stuB1.id,
        classId: classB.id,
        sessionId: sessionB1.id,
        occurredAt: "2099-06-02T10:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "准确写出CH3COOH部分电离方程式",
        score: 6,
        maxScore: 6,
      },
      {
        idempotencyKey: `m24-r5-${suffix}`,
        questionId: q2.question.id,
        questionVersionId: q2.version.id,
        sourceAppearanceId: q2.appearance.id,
        studentId: stuB1.id,
        classId: classB.id,
        sessionId: sessionB1.id,
        occurredAt: "2099-06-02T10:05:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        initialAnswerText: "只写了物料守恒，漏掉质子守恒",
        score: 4,
        maxScore: 10,
      },
    ]);

    const comm = await prisma.communication.create({
      data: {
        studentId: stuA1.id,
        sessionId: sessionA1.id,
        target: "家长",
        summary: "近期反映弱电解质概念混淆",
        occurredAt: "2099-06-01",
      },
    });
    const obs = await prisma.teacherObservation.create({
      data: {
        studentId: stuA1.id,
        kind: "learning_difficulty",
        topic: "电离平衡概念混淆",
        title: "弱酸强弱判断反复出错",
        evidenceSummary: "月考第1题将醋酸按强酸处理",
        status: "new",
        analysisVersion: "v1",
        sources: {
          create: [{ communicationId: comm.id, relatedSessionId: sessionA1.id }],
        },
      },
    });

    const result = await compareMonthlyExamAcrossClasses({
      semesterId: semester.id,
      classIds: [classA.id, classB.id],
      sessionIds: [sessionA1.id, sessionB1.id],
      materialId: exam1.material.id,
    });

    expect(result.classSummaries).toHaveLength(2);
    const summaryA = result.classSummaries.find((c) => c.classId === classA.id)!;
    const summaryB = result.classSummaries.find((c) => c.classId === classB.id)!;
    // Class A: 2 submitted (q1 wrong, q2 correct), 1 missing (q1 stuA2), so assigned = 3
    expect(summaryA.submittedCount).toBe(2);
    expect(summaryA.assignedCount).toBe(3);
    expect(summaryA.independentCorrectRateBySubmitted.display).toBe("1/2");
    expect(summaryA.independentCorrectRateByAssigned.display).toBe("1/3");
    // Class B: 2 submitted (q1 correct, q2 wrong), 2 assigned
    expect(summaryB.submittedCount).toBe(2);
    expect(summaryB.independentCorrectRateBySubmitted.display).toBe("1/2");

    const q1Cross = result.questionCrossClassRows.find((r) => r.questionId === q1.question.id)!;
    expect(q1Cross.byClass).toHaveLength(2);

    const ionizationErrorBucket = result.errorDistribution.find(
      (b) => b.tag === "电离平衡" && b.classification === "prompted_wrong",
    ) ?? result.errorDistribution.find(
      (b) => b.tag === "电离平衡",
    );
    expect(ionizationErrorBucket).toBeDefined();
    expect(ionizationErrorBucket!.drillDownItems[0].initialAnswerText).toBe("误认为醋酸是强酸且完全电离");
    expect(ionizationErrorBucket!.drillDownItems[0].prompts).toHaveLength(1);
    expect(ionizationErrorBucket!.drillDownItems[0].linkedObservations.map((o) => o.id)).toContain(obs.id);
    expect(result.comparability.verdict).toBe("direct");
    const bySession = { sessionAId: sessionA1.id, sessionBId: sessionB1.id };
    const version = await prisma.questionVersion.create({
      data: { questionId: q1.question.id, versionNumber: 2, changeKind: "content_revision", stemText: "test-revised", createdBy: "teacher" },
    });
    await prisma.studentQuestionResponse.updateMany({
      where: { sessionId: sessionB1.id, questionId: q1.question.id },
      data: { questionVersionId: version.id },
    });
    const revised = await evaluatePaperComparability(bySession);
    expect(revised.comparable).toBe("partial");
    expect(revised.reasons.join()).toContain("版本");
    expect(revised.metrics.overlapQuestionCount).toBe(2);
    await prisma.studentQuestionResponse.updateMany({
      where: { sessionId: sessionB1.id, questionId: q1.question.id },
      data: { questionVersionId: q1.version.id, maxScore: 10 },
    });
    await prisma.studentQuestionResponse.updateMany({
      where: { sessionId: sessionB1.id, questionId: q2.question.id },
      data: { maxScore: 6 },
    });
    const swapped = await evaluatePaperComparability(bySession);
    expect(swapped.comparable).toBe("partial");
    expect(swapped.reasons.join()).toContain("逐题满分");
  });

  it("rejects same-material subsets, missing scores and ambiguous source versions", async () => {
    const { material, questions } = await createPaperWithQuestions({
      title: "test-coverage",
      questions: ["1","2"].map(questionNo => ({
        questionNo, stemText: "test-stem-" + questionNo, level: "高一", maxScore: 5, knowledgeTag: "电离平衡",
      })),
    });
    const pair = { materialAId: material.id, materialBId: material.id };
    const [a,b] = questions;
    const first = [a.question.id];
    expect((await evaluatePaperComparability({
      ...pair, questionIdsA: first, questionIdsB: [b.question.id],
    })).comparable).toBe("not_comparable");
    expect((await evaluatePaperComparability({
      ...pair, questionIdsA: first, questionIdsB: first,
    })).comparable).toBe("partial");
    await prisma.questionSourceAppearance.update({ where: {id: a.appearance.id}, data: {maxScore: null} });
    const missing = await evaluatePaperComparability(pair);
    expect(missing.metrics.maxScoreA).toBeNull();
    expect(missing.comparable).toBe("partial");
    await prisma.questionSourceAppearance.update({ where: {id: a.appearance.id}, data: {maxScore: 5} });
    await prisma.questionVersion.create({
      data: { questionId: a.question.id, versionNumber: 2, changeKind: "content_revision", stemText: "test-revised", createdBy: "teacher" },
    });
    expect((await evaluatePaperComparability(pair)).comparable).toBe("partial");
  });

  it("tracks longitudinal student trajectory, paper comparability (direct vs not_comparable), and tag drill-down", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { semester, classA, sessionA1, sessionA2, stuA1 } = await seedTwoClassesAndStudents(suffix);

    const paper1 = await createPaperWithQuestions({
      title: `test-月考卷A-${suffix}`,
      questions: [
        {
          questionNo: "1",
          stemText: `[${suffix}] 氧化还原反应电子转移计算`,
          level: "L2",
          maxScore: 10,
          knowledgeTag: "氧化还原",
          capabilityTag: "定量计算",
        },
      ],
    });
    const paper2Incompatible = await createPaperWithQuestions({
      title: `test-专题卷B-${suffix}`,
      questions: [
        {
          questionNo: "1",
          stemText: `[${suffix}] 有机合成路线设计与同分异构体`,
          level: "L4",
          maxScore: 30,
          knowledgeTag: "有机合成",
          capabilityTag: "创新迁移",
        },
      ],
    });

    const directCheck = await evaluatePaperComparability({
      materialAId: paper1.material.id,
      materialBId: paper1.material.id,
    });
    expect(directCheck.comparable).toBe("direct");
    expect(directCheck.metrics.overlapQuestionCount).toBe(1);
    expect(directCheck.reasons[0]).toContain("同卷或同题集");

    const incompatibleCheck = await evaluatePaperComparability({
      materialAId: paper1.material.id,
      materialBId: paper2Incompatible.material.id,
    });
    expect(incompatibleCheck.comparable).toBe("not_comparable");
    expect(incompatibleCheck.metrics.overlapQuestionCount).toBe(0);
    expect(incompatibleCheck.reasons.some((r) => r.includes("无共同原题"))).toBe(true);
    expect(incompatibleCheck.reasons.some((r) => r.includes("满分不一致"))).toBe(true);

    await recordQuestionResponses([
      {
        idempotencyKey: `m24-long-1-${suffix}`,
        questionId: paper1.questions[0].question.id,
        questionVersionId: paper1.questions[0].version.id,
        sourceAppearanceId: paper1.questions[0].appearance.id,
        studentId: stuA1.id,
        classId: classA.id,
        sessionId: sessionA1.id,
        occurredAt: "2099-06-01T09:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        initialAnswerText: "转移电子数误算为 2e-",
        score: 2,
        maxScore: 10,
        teacherComment: "未识别歧化反应",
      },
      {
        idempotencyKey: `m24-long-2-${suffix}`,
        questionId: paper2Incompatible.questions[0].question.id,
        questionVersionId: paper2Incompatible.questions[0].version.id,
        sourceAppearanceId: paper2Incompatible.questions[0].appearance.id,
        studentId: stuA1.id,
        classId: classA.id,
        sessionId: sessionA2.id,
        occurredAt: "2099-06-15T09:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "先写出酯化步骤",
        prompts: [{ step: 1, promptText: "提示检查官能团保护顺序", hintType: "strategy" }],
        revisedAnswerText: "补全羟基保护后合成路线完整",
        score: 24,
        maxScore: 30,
      },
    ]);

    await prisma.stepElementEncounter.create({
      data: {
        sessionId: sessionA1.id,
        studentId: stuA1.id,
        encounterId: `enc-${suffix}`,
        elementNumber: 17,
        elementSymbol: "Cl",
        elementName: "氯",
        action: "marked",
        occurredAt: "2099-06-01T09:30:00.000Z",
        knowledgePointName: "氧化还原",
      },
    });
    await prisma.event.create({
      data: {
        studentId: stuA1.id,
        sessionId: sessionA1.id,
        type: "课堂表现",
        description: "氧化还原计算步骤跳步明显",
        rawText: "氧化还原计算步骤跳步明显",
      },
    });

    const profile = await getStudentLongitudinalProfile(stuA1.id, { semesterId: semester.id });
    expect(profile.timeline).toHaveLength(2);
    expect(profile.timeline[0].originalLayer.initialAnswerText).toBe("转移电子数误算为 2e-");
    expect(profile.timeline[1].classification).toBe("prompted_correct");
    expect(profile.sessionSummaries).toHaveLength(2);
    expect(profile.sessionSummaries[0].stepEncounters).toHaveLength(1);
    expect(profile.sessionSummaries[0].classroomEvents).toHaveLength(1);
    expect(profile.paperComparability).toHaveLength(1);
    expect(profile.paperComparability[0].comparability.comparable).toBe("not_comparable");
    expect(profile.paperComparability[0].comparability.reasons.length).toBeGreaterThanOrEqual(2);

    const redoxBucket = profile.errorDistribution.find(
      (b) => b.tag === "氧化还原" && b.classification === "independent_wrong",
    );
    expect(redoxBucket).toBeDefined();
    expect(redoxBucket!.evidenceSnippets[0].initialAnswerText).toBe("转移电子数误算为 2e-");
  });

  it("enforces strict Agent vs Teacher governance on structured TeachingMemory", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { semester, stuA1 } = await seedTwoClassesAndStudents(suffix);

    // 1. Agent upsert_memory -> draft, confirmedAt null
    const agentDraft = await upsertStudentProfileMemory(
      {
        action: "upsert_memory",
        studentId: stuA1.id,
        semesterKey: "2099-spring",
        semesterId: semester.id,
        schoolProgress: "已学至选修一第四章原电池",
        currentDifficulties: ["盐桥离子迁移方向混淆"],
        counterExamples: [
          {
            claim: "氧化还原配平总是失分",
            counterEvidence: "月考压轴第12题独立配平满分",
            recordedAt: "2099-06-01T10:00:00.000Z",
          },
        ],
        unverifiedJudgments: [
          {
            hypothesis: "审题漏看限定条件可能源于作答时间偏紧",
            verificationStatus: "needs_evidence",
            missingEvidence: "缺少计时测验草稿与后半段用时记录",
            recordedAt: "2099-06-01T10:00:00.000Z",
          },
        ],
      },
      "agent",
    );
    expect(agentDraft.memory.status).toBe("draft");
    expect(agentDraft.memory.confirmedAt).toBeNull();
    expect(agentDraft.memory.payload.schoolProgress).toBe("已学至选修一第四章原电池");

    // 2. Agent confirm_memory & withdraw_memory -> 403
    await expect(
      upsertStudentProfileMemory(
        { action: "confirm_memory", studentId: stuA1.id, semesterKey: "2099-spring" },
        "agent",
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      upsertStudentProfileMemory(
        { action: "withdraw_memory", studentId: stuA1.id, semesterKey: "2099-spring" },
        "agent",
      ),
    ).rejects.toMatchObject({ status: 403 });

    // 3. Teacher confirm_memory -> confirmed with non-null confirmedAt
    const teacherConfirmed = await upsertStudentProfileMemory(
      {
        action: "confirm_memory",
        studentId: stuA1.id,
        semesterKey: "2099-spring",
        updatedNote: "教师复核确认",
      },
      "teacher",
    );
    expect(teacherConfirmed.memory.status).toBe("confirmed");
    expect(teacherConfirmed.memory.confirmedAt).not.toBeNull();
    const originalConfirmedAt = teacherConfirmed.memory.confirmedAt;

    // 4. Subsequent Agent upsert_memory -> must NOT overwrite confirmed fields or clear confirmedAt
    const agentAfterConfirm = await upsertStudentProfileMemory(
      {
        action: "upsert_memory",
        studentId: stuA1.id,
        semesterKey: "2099-spring",
        schoolProgress: "Agent试图改写进度",
        currentDifficulties: ["Agent新增难点"],
      },
      "agent",
    );
    expect(agentAfterConfirm.confirmedMemoryProtected).toBe(true);
    expect(agentAfterConfirm.proposalSaved).toBe(true);
    expect(agentAfterConfirm.memory.status).toBe("confirmed");
    expect(agentAfterConfirm.memory.confirmedAt).toBe(originalConfirmedAt);
    expect(agentAfterConfirm.memory.payload.schoolProgress).toBe("已学至选修一第四章原电池");
    expect(agentAfterConfirm.memory.payload.currentDifficulties).toEqual(["盐桥离子迁移方向混淆"]);
    expect(agentAfterConfirm.memory.payload.pendingAgentProposal?.schoolProgress).toBe("Agent试图改写进度");

    // 5. Teacher withdraw_memory -> stale
    const withdrawn = await upsertStudentProfileMemory(
      { action: "withdraw_memory", studentId: stuA1.id, semesterKey: "2099-spring" },
      "teacher",
    );
    expect(withdrawn.memory.status).toBe("stale");
    expect(withdrawn.memory.confirmedAt).toBeNull();

    const fetched = await getStudentProfileMemory(stuA1.id, "2099-spring");
    expect(fetched?.status).toBe("stale");
  });

  it("handles GET and POST /api/students/[id]/profile-analytics HTTP route", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { semester, stuA1 } = await seedTwoClassesAndStudents(suffix);

    const postReq = new NextRequest(
      `http://127.0.0.1:3000/api/students/${stuA1.id}/profile-analytics`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_memory",
          semesterKey: "current",
          semesterId: semester.id,
          confirmImmediately: true,
          schoolProgress: "高三一轮元素化合物复习",
          currentDifficulties: ["离子方程式过量少量判断"],
          counterExamples: [],
          unverifiedJudgments: [],
        }),
      },
    );
    const postRes = await postProfileAnalyticsRoute(postReq, {
      params: Promise.resolve({ id: stuA1.id }),
    });
    expect(postRes.status).toBe(200);
    const postBody = await postRes.json();
    expect(postBody.memory.status).toBe("confirmed");
    expect(postBody.memory.confirmedAt).not.toBeNull();

    const getReq = new NextRequest(
      `http://127.0.0.1:3000/api/students/${stuA1.id}/profile-analytics?semesterId=${semester.id}&semesterKey=current`,
    );
    const getRes = await getProfileAnalyticsRoute(getReq, {
      params: Promise.resolve({ id: stuA1.id }),
    });
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.profile.student.id).toBe(stuA1.id);
    expect(getBody.memory.payload.schoolProgress).toBe("高三一轮元素化合物复习");

    const missingRes = await getProfileAnalyticsRoute(
      new NextRequest("http://127.0.0.1:3000/api/students/non-existent-id/profile-analytics"),
      { params: Promise.resolve({ id: "non-existent-id" }) },
    );
    expect(missingRes.status).toBe(404);
  });

  it("wires get_student_profile_analytics & upsert_student_profile_memory via runAgentOperation with strict draft-only guard", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { semester, classA, sessionA1, stuA1, stuB1, classB, sessionB1 } = await seedTwoClassesAndStudents(suffix);
    const paper = await createPaperWithQuestions({
      title: `test-agent-paper-${suffix}`,
      questions: [
        {
          questionNo: "1",
          stemText: `[${suffix}] 氧化还原反应电子转移守恒计算`,
          level: "L2",
          maxScore: 8,
          knowledgeTag: "氧化还原反应",
          capabilityTag: "模型认知",
        },
      ],
    });
    const q = paper.questions[0]!;

    await recordQuestionResponses([
      {
        idempotencyKey: `m24-agent-a1-${suffix}`,
        questionId: q.question.id,
        questionVersionId: q.version.id,
        sourceAppearanceId: q.appearance.id,
        studentId: stuA1.id,
        classId: classA.id,
        sessionId: sessionA1.id,
        occurredAt: "2099-06-01T10:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "correct",
        initialAnswerText: "得失电子守恒配平正确",
      },
      {
        idempotencyKey: `m24-agent-b1-${suffix}`,
        questionId: q.question.id,
        questionVersionId: q.version.id,
        sourceAppearanceId: q.appearance.id,
        studentId: stuB1.id,
        classId: classB.id,
        sessionId: sessionB1.id,
        occurredAt: "2099-06-02T10:00:00.000Z",
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "配平系数有误",
        prompts: [{ step: 1, promptText: "检查化合价升降总数" }],
        revisedAnswerText: "修正系数后正确",
      },
    ]);

    // 1. Agent upsert_student_profile_memory on fresh student -> draft only
    const draftRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "upsert_student_profile_memory",
      studentId: stuA1.id,
      semesterKey: "2099-agent",
      semesterId: semester.id,
      schoolProgress: "Agent草稿：复习氧化还原配平",
      currentDifficulties: ["双线桥法易标反方向"],
    }));
    expect(draftRes.state).toBe("completed");
    expect((draftRes.resource as { memory: { status: string } }).memory.status).toBe("draft");

    // 2. Schema rejects confirm_memory / withdraw_memory / confirmImmediately from Agent
    expect(AgentOperationSchema.safeParse({
      operation: "upsert_student_profile_memory",
      action: "confirm_memory",
      studentId: stuA1.id,
    }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({
      operation: "upsert_student_profile_memory",
      action: "withdraw_memory",
      studentId: stuA1.id,
    }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({
      operation: "upsert_student_profile_memory",
      studentId: stuA1.id,
      confirmImmediately: true,
    }).success).toBe(false);

    // 3. Teacher confirms memory -> subsequent Agent upsert cannot overwrite confirmed fields
    await upsertStudentProfileMemory(
      {
        action: "confirm_memory",
        studentId: stuA1.id,
        semesterKey: "2099-agent",
        schoolProgress: "教师确认：氧化还原基础扎实",
      },
      "teacher",
    );
    const afterConfirmRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "upsert_student_profile_memory",
      studentId: stuA1.id,
      semesterKey: "2099-agent",
      schoolProgress: "Agent试图覆盖已确认进度",
    }));
    const afterPayload = afterConfirmRes.resource as {
      confirmedMemoryProtected: boolean;
      proposalSaved: boolean;
      memory: { status: string; payload: { schoolProgress: string | null; pendingAgentProposal?: { schoolProgress?: string | null } | null } };
    };
    expect(afterPayload.confirmedMemoryProtected).toBe(true);
    expect(afterPayload.proposalSaved).toBe(true);
    expect(afterPayload.memory.status).toBe("confirmed");
    expect(afterPayload.memory.payload.schoolProgress).toBe("教师确认：氧化还原基础扎实");
    expect(afterPayload.memory.payload.pendingAgentProposal?.schoolProgress).toBe("Agent试图覆盖已确认进度");

    // 4. get_student_profile_analytics in all 3 modes
    const profileOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_student_profile_analytics",
      mode: "profile",
      studentId: stuA1.id,
      semesterId: semester.id,
      semesterKey: "2099-agent",
    }));
    expect(profileOp.state).toBe("completed");
    expect((profileOp.resource as { profile: { student: { id: string } }; memory: { status: string } }).profile.student.id).toBe(stuA1.id);
    expect((profileOp.resource as { memory: { status: string } }).memory.status).toBe("confirmed");

    const comparisonOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_student_profile_analytics",
      mode: "class_comparison",
      semesterId: semester.id,
      classIds: [classA.id, classB.id],
      materialId: paper.material.id,
    }));
    expect(comparisonOp.state).toBe("completed");
    expect((comparisonOp.resource as { comparison: { classSummaries: unknown[] } }).comparison.classSummaries.length).toBe(2);

    const comparabilityOp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_student_profile_analytics",
      mode: "comparability",
      materialAId: paper.material.id,
      materialBId: paper.material.id,
    }));
    expect(comparabilityOp.state).toBe("completed");
    expect((comparabilityOp.resource as { comparability: { comparable: string } }).comparability.comparable).toBe("direct");
  });
});

