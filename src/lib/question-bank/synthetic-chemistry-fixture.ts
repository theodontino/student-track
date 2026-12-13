import type { PrismaClient } from "@/generated/prisma/client";
import type { QuestionBankAgentOperation } from "@/services/agent-question-bank-service";
import type { SyntheticChemistryAssets } from "@/lib/question-bank/synthetic-chemistry-assets";

export { buildCuSulfuricAcidApparatusSvg, buildSyntheticChemistryAssets, type SyntheticChemistryAssets } from "@/lib/question-bank/synthetic-chemistry-assets";

export type RecordQuestionResponseOpItem = Extract<
  QuestionBankAgentOperation,
  { operation: "record_question_responses" }
>["items"][number];

export interface Round1Workspace {
  semesterId: string;
  classId: string;
  pastSessionId: string;
  futureSessionId: string;
  zhangSan: { id: string; studentId: string; name: string };
  liSi: { id: string; studentId: string; name: string };
  wangWu: { id: string; studentId: string; name: string };
}

export async function seedRound1QuestionWorkspace(
  db: PrismaClient,
  suffix: string,
): Promise<Round1Workspace> {
  const semester = await db.semester.create({
    data: {
      name: `test-化学2.0首轮学期-${suffix}`,
      startDate: "2099-01-01",
      endDate: "2099-06-30",
    },
  });
  const klass = await db.class.create({
    data: {
      semesterId: semester.id,
      code: `TEST-CHEM-R1-${suffix}`,
      name: "合成高一化学1班",
      nextLessonNumber: 3,
    },
  });
  const pastSession = await db.classSession.create({
    data: {
      code: `20990110${suffix.slice(0, 4)}01`,
      semesterId: semester.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-01-10",
      classId: klass.id,
      displayLabel: "第1讲 SO₂制备与性质",
    },
  });
  const futureSession = await db.classSession.create({
    data: {
      code: `20990117${suffix.slice(0, 4)}02`,
      semesterId: semester.id,
      semesterNumber: 2,
      lessonNumber: 2,
      date: "2099-01-17",
      classId: klass.id,
      displayLabel: "第2讲 硫的氧化物分层巩固",
    },
  });

  const [zhangSan, liSi, wangWu] = await Promise.all([
    db.student.create({ data: { studentId: `test-stu-zs-${suffix}`, name: "张三", gender: "男" } }),
    db.student.create({ data: { studentId: `test-stu-ls-${suffix}`, name: "李四", gender: "女" } }),
    db.student.create({ data: { studentId: `test-stu-ww-${suffix}`, name: "王五", gender: "男" } }),
  ]);

  await db.studentClassEnrollment.createMany({
    data: [zhangSan, liSi, wangWu].map((stu) => ({
      semesterId: semester.id,
      classId: klass.id,
      studentId: stu.id,
      rosterStatus: "ACTIVE" as const,
    })),
  });

  return {
    semesterId: semester.id,
    classId: klass.id,
    pastSessionId: pastSession.id,
    futureSessionId: futureSession.id,
    zhangSan: { id: zhangSan.id, studentId: zhangSan.studentId, name: zhangSan.name },
    liSi: { id: liSi.id, studentId: liSi.studentId, name: liSi.name },
    wangWu: { id: wangWu.id, studentId: wangWu.studentId, name: wangWu.name },
  };
}

export function buildRound1ZhangSanAndLiSiResponses(params: {
  workspace: Round1Workspace;
  questionId: string;
  questionVersionId: string;
  sourceAppearanceId: string;
  assets: SyntheticChemistryAssets;
  suffix: string;
}): RecordQuestionResponseOpItem[] {
  const { workspace, questionId, questionVersionId, sourceAppearanceId, assets, suffix } = params;
  return [
    {
      idempotencyKey: `r1-zs-${suffix}`,
      questionId,
      questionVersionId,
      sourceAppearanceId,
      studentId: workspace.zhangSan.id,
      classId: workspace.classId,
      sessionId: workspace.pastSessionId,
      occurredAt: "2099-01-10",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      initialAnswerText: "品红褪色；加热后恢复红色，因为SO₂与品红化合生成不稳定无色物质。",
      initialImageBase64: assets.zhangSanAnswerPngBuffer.toString("base64"),
      initialImageMimeType: "image/png",
      initialLocator: { page: 1, x: 40, y: 120, w: 320, h: 140 },
      prompts: [],
      score: 4,
      maxScore: 4,
      aiDiagnosis: { mastery: "independent", mechanismClear: true },
      teacherComment: "独立作答准确，可跳过同类基础练习",
    },
    {
      idempotencyKey: `r1-ls-${suffix}`,
      questionId,
      questionVersionId,
      sourceAppearanceId,
      studentId: workspace.liSi.id,
      classId: workspace.classId,
      sessionId: workspace.pastSessionId,
      occurredAt: "2099-01-10",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "correct",
      initialAnswerText: "褪色直接解释为漂白，认为加热不恢复。",
      initialImageBase64: assets.liSiInitialAnswerPngBuffer.toString("base64"),
      initialImageMimeType: "image/png",
      initialLocator: { page: 1, x: 420, y: 120, w: 320, h: 140 },
      prompts: [
        { step: 1, promptText: "回忆 SO₂ 漂白与次氯酸漂白的机理区别：加热后无色物质是否分解？", hintType: "mechanism_hint" },
      ],
      revisedAnswerText: "SO₂ 与有色物质可逆化合漂白，加热后无色物质分解并恢复红色。",
      revisedImageBase64: assets.liSiRevisedAnswerPngBuffer.toString("base64"),
      revisedImageMimeType: "image/png",
      score: 3,
      maxScore: 4,
      aiDiagnosis: { stuckPoint: "混淆可逆化合漂白与强氧化永久漂白" },
      teacherComment: "首次有误，提示后已自行改正，下节课需复测独立迁移",
    },
  ];
}

export interface Section5RegressionWorkspace {
  semesterId: string;
  classAId: string;
  classBId: string;
  pastSessionAId: string;
  pastSessionBId: string;
  futureSessionBId: string;
  classAStudents: Array<{ id: string; studentId: string; name: string }>;
  classBStudents: Array<{ id: string; studentId: string; name: string }>;
}

export async function seedSection5RegressionWorkspace(
  db: PrismaClient,
  suffix: string,
): Promise<Section5RegressionWorkspace> {
  const semester = await db.semester.create({
    data: {
      name: `test-§5回归学期-${suffix}`,
      startDate: "2099-03-01",
      endDate: "2099-08-31",
    },
  });
  const [classA, classB] = await Promise.all([
    db.class.create({ data: { semesterId: semester.id, code: `TEST-S5-A-${suffix}`, name: "合成A班(6人)" } }),
    db.class.create({ data: { semesterId: semester.id, code: `TEST-S5-B-${suffix}`, name: "合成B班(20人)" } }),
  ]);

  const [pastSessionA, pastSessionB, futureSessionB] = await Promise.all([
    db.classSession.create({
      data: { code: `20990310${suffix.slice(0, 4)}01`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, date: "2099-03-10", classId: classA.id },
    }),
    db.classSession.create({
      data: { code: `20990311${suffix.slice(0, 4)}01`, semesterId: semester.id, semesterNumber: 2, lessonNumber: 1, date: "2099-03-11", classId: classB.id },
    }),
    db.classSession.create({
      data: { code: `20990318${suffix.slice(0, 4)}02`, semesterId: semester.id, semesterNumber: 3, lessonNumber: 2, date: "2099-03-18", classId: classB.id },
    }),
  ]);

  const classAStudents: Array<{ id: string; studentId: string; name: string }> = [];
  const classBStudents: Array<{ id: string; studentId: string; name: string }> = [];

  for (let i = 1; i <= 26; i += 1) {
    const num = String(i).padStart(2, "0");
    const stu = await db.student.create({
      data: { studentId: `test-stu-${num}-${suffix}`, name: `化学测生${num}`, gender: "未知" },
    });
    const targetClassId = i <= 6 ? classA.id : classB.id;
    await db.studentClassEnrollment.create({
      data: { semesterId: semester.id, classId: targetClassId, studentId: stu.id, rosterStatus: "ACTIVE" },
    });
    const entry = { id: stu.id, studentId: stu.studentId, name: stu.name };
    if (i <= 6) classAStudents.push(entry);
    else classBStudents.push(entry);
  }

  return {
    semesterId: semester.id,
    classAId: classA.id,
    classBId: classB.id,
    pastSessionAId: pastSessionA.id,
    pastSessionBId: pastSessionB.id,
    futureSessionBId: futureSessionB.id,
    classAStudents,
    classBStudents,
  };
}

export function buildSection5ResponseItems(params: {
  workspace: Section5RegressionWorkspace;
  questionId: string;
  questionVersionId: string;
  sourceAppearanceId: string;
  suffix: string;
}): RecordQuestionResponseOpItem[] {
  const { workspace, questionId, questionVersionId, sourceAppearanceId, suffix } = params;
  const items: RecordQuestionResponseOpItem[] = [];

  // A班(6人): 3 independent_correct, 2 prompted_correct (both explained), 1 prompted_wrong, 0 missing
  workspace.classAStudents.forEach((stu, idx) => {
    const base = {
      idempotencyKey: `s5-a-${idx + 1}-${suffix}`,
      questionId,
      questionVersionId,
      sourceAppearanceId,
      studentId: stu.id,
      classId: workspace.classAId,
      sessionId: workspace.pastSessionAId,
      occurredAt: "2099-03-10",
    };
    if (idx < 3) {
      items.push({ ...base, submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", initialAnswerText: "可逆化合漂白，受热恢复红色", score: 4, maxScore: 4 });
    } else if (idx < 5) {
      items.push({
        ...base,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "褪色直接解释为漂白",
        prompts: [{ step: 1, promptText: "区分化合漂白与氧化漂白", hintType: "mechanism_hint" }],
        revisedAnswerText: "SO₂可逆漂白，加热恢复",
        score: 3,
        maxScore: 4,
      });
    } else {
      items.push({
        ...base,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "wrong",
        initialAnswerText: "漂白后永不恢复",
        prompts: [{ step: 1, promptText: "提示检查受热现象" }],
        revisedAnswerText: "仍认为永久褪色",
        score: 0,
        maxScore: 4,
      });
    }
  });

  // B班(20人): 13 independent_correct, 4 prompted_correct (2 explained + 2 option-only), 1 prompted_wrong, 2 missing
  workspace.classBStudents.forEach((stu, idx) => {
    const base = {
      idempotencyKey: `s5-b-${idx + 1}-${suffix}`,
      questionId,
      questionVersionId,
      sourceAppearanceId,
      studentId: stu.id,
      classId: workspace.classBId,
      sessionId: workspace.pastSessionBId,
      occurredAt: "2099-03-11",
    };
    if (idx < 13) {
      items.push({ ...base, submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", initialAnswerText: "SO₂与品红可逆结合，加热复色", score: 4, maxScore: 4 });
    } else if (idx < 15) {
      items.push({
        ...base,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: "褪色直接解释为漂白",
        prompts: [{ step: 1, promptText: "区分化合漂白与氧化漂白", hintType: "mechanism_hint" }],
        revisedAnswerText: "加热恢复红色",
        score: 3,
        maxScore: 4,
      });
    } else if (idx < 17) {
      items.push({
        ...base,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "correct",
        initialAnswerText: idx === 15 ? "A" : "C",
        prompts: [{ step: 1, promptText: "提示重新看图1实验" }],
        revisedAnswerText: "B",
        score: 3,
        maxScore: 4,
      });
    } else if (idx === 17) {
      items.push({
        ...base,
        submissionStatus: "submitted",
        assistLevel: "prompted",
        outcome: "wrong",
        initialAnswerText: "只答还原性",
        prompts: [{ step: 1, promptText: "注意品红褪色机理" }],
        revisedAnswerText: "仍错答强氧化",
        score: 0,
        maxScore: 4,
      });
    } else {
      items.push({ ...base, submissionStatus: "missing", assistLevel: "unknown", outcome: "ungraded" });
    }
  });

  return items;
}
