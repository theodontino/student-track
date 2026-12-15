import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseReportDefinition } from "@/lib/b4-ui/catalog";
import { prisma } from "@/lib/prisma";
import {
  resolveLocalTeacherB4Authorization,
  runRegisteredB4ReportQuery,
} from "@/services/b4-ui/report-query-registry";
import { createReportSelectionSnapshot } from "@/services/question-matrix-service";

const P = "b4-rq-";

async function cleanupFixture() {
  await prisma.rewardEntry.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.reportSelectionSnapshot.deleteMany({ where: { id: { startsWith: "sel_" } } });
  await prisma.studentQuestionResponse.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.questionVersion.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.question.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.classSession.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.studentClassEnrollment.deleteMany({ where: { semesterId: `${P}sem` } });
  await prisma.student.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.class.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.semester.deleteMany({ where: { id: `${P}sem` } });
}

async function seedFixture() {
  await prisma.semester.create({
    data: { id: `${P}sem`, name: "2026合成春", startDate: "2026-01-01", endDate: "2026-07-01" },
  });
  await prisma.class.create({
    data: { id: `${P}cls-1`, semesterId: `${P}sem`, code: `${P}C1`, name: "强化一班" },
  });
  await prisma.student.createMany({
    data: [
      { id: `${P}stu-1`, studentId: `${P}S1`, name: "合成生一", gender: "男" },
      { id: `${P}stu-2`, studentId: `${P}S2`, name: "合成生二", gender: "女" },
    ],
  });
  await prisma.studentClassEnrollment.createMany({
    data: [
      { semesterId: `${P}sem`, classId: `${P}cls-1`, studentId: `${P}stu-1`, rosterStatus: "ACTIVE" },
      { semesterId: `${P}sem`, classId: `${P}cls-1`, studentId: `${P}stu-2`, rosterStatus: "ACTIVE" },
    ],
  });
  await prisma.classSession.create({
    data: {
      id: `${P}ses-1`,
      code: `${P}2026030101`,
      date: "2026-03-01",
      type: "REGULAR",
      semesterNumber: 1,
      semesterId: `${P}sem`,
      classId: `${P}cls-1`,
    },
  });
  await prisma.question.create({
    data: { id: `${P}q-1`, subject: "化学", currentVersionId: `${P}qv-1` },
  });
  await prisma.questionVersion.create({
    data: {
      id: `${P}qv-1`,
      questionId: `${P}q-1`,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "合成题干：配平反应",
      answerText: "合成教师参考答案",
      analysisText: "合成教师解析",
      createdBy: "teacher",
    },
  });
  await prisma.studentQuestionResponse.create({
    data: {
      id: `${P}resp-1`,
      idempotencyKey: `${P}resp-1`,
      questionId: `${P}q-1`,
      questionVersionId: `${P}qv-1`,
      studentId: `${P}stu-1`,
      classId: `${P}cls-1`,
      sessionId: `${P}ses-1`,
      occurredAt: "2026-03-01",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      classification: "independent_correct",
    },
  });
  await prisma.rewardEntry.create({
    data: {
      id: `${P}rew-1`,
      studentId: `${P}stu-1`,
      period: "2026-03",
      sourceKey: `${P}event:e1`,
      ruleSnapshot: "{}",
      points: 15,
    },
  });
}

describe("B4-03 Trusted read-only report query registry", () => {
  beforeEach(async () => {
    await cleanupFixture();
    await seedFixture();
  });

  afterEach(async () => {
    await cleanupFixture();
  });

  it("queries live registered metrics bounded by server authorization", async () => {
    const auth = await resolveLocalTeacherB4Authorization(`${P}sem`);
    expect(auth.classIds).toEqual([`${P}cls-1`]);
    expect(auth.studentIds.sort()).toEqual([`${P}stu-1`, `${P}stu-2`]);

    const out = await runRegisteredB4ReportQuery(
      { queryId: "b4.metrics.overview", params: { semesterId: `${P}sem`, classIds: [`${P}cls-1`] } },
      { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`] },
    );
    if (out.queryId !== "b4.metrics.overview") throw new Error("Unexpected queryId");
    expect(parseReportDefinition(out.definition).ok).toBe(true);
    expect(out.definition.queryRef.params.studentIds).toEqual([`${P}stu-1`]);
    expect(out.metrics.find((m) => m.metricId === "active_students")?.value).toBe(1);
    expect(out.metrics.find((m) => m.metricId === "valid_attempts")?.value).toBe(1);
    expect(out.metrics.find((m) => m.metricId === "independent_correct_rate")?.value).toBe(1);
  });

  it("projects live POP with unknown un-wired dimensions, null credit, real reward balance and partial episodes", async () => {
    const auth = { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`] };
    await expect(
      runRegisteredB4ReportQuery(
        {
          queryId: "b4.pop.student_live",
          params: {
            semesterId: `${P}sem`,
            classId: `${P}cls-1`,
            studentId: `${P}stu-2`,
            from: "2026-01-01",
            through: "2026-04-01",
          },
        },
        auth,
      ),
    ).rejects.toThrow("无权");

    const out = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.pop.student_live",
        params: {
          semesterId: `${P}sem`,
          classId: `${P}cls-1`,
          studentId: `${P}stu-1`,
          from: "2026-01-01",
          through: "2026-04-01",
        },
      },
      auth,
    );
    if (out.queryId !== "b4.pop.student_live") throw new Error("Unexpected queryId");
    expect(parseReportDefinition(out.definition).ok).toBe(true);
    expect(out.evidenceStatus).toBe("partial");
    expect(out.replayEligible).toBe(false);
    expect(out.popProps.elementPoints).toEqual({ availableBalance: null, cumulativeEarned: null, historicalCleared: null, legacyNet: 15 });
    expect(out.definition.queryRef.queryId).toBe("b4.pop.student_live");
    expect(out.definition.queryRef.params).toMatchObject({ semesterId: `${P}sem`, classId: `${P}cls-1`, studentId: `${P}stu-1` });
    await expect(runRegisteredB4ReportQuery({
      queryId: "b4.pop.student_live", params: { ...out.definition.queryRef.params, asOf: Date.UTC(2026, 0, 1) },
    }, auth)).rejects.toThrow("历史属性及账本回放尚未接入");
    expect(out.popProps.credit).toEqual({ current: null, overdueDebt: null, onTimeRate: null });
    expect(out.popProps.dimensions.every((d) => d.status === "unknown" && d.score === null)).toBe(true);
    expect(out.popProps.events.length).toBe(1);
  });

  it("resolves selection snapshot to lesson report with server-owned action confirm and answer guard", async () => {
    const snap = await createReportSelectionSnapshot({
      reportKind: "question_response_matrix",
      filters: {
        classIds: [`${P}cls-1`],
        questionIds: [`${P}q-1`],
        studentIds: [`${P}stu-1`],
        sessionIds: [`${P}ses-1`],
        classifications: [],
        questionVersionMode: "all",
      },
      selectedStudentIds: [`${P}stu-1`],
      selectedQuestionIds: [`${P}q-1`],
      denominatorMode: "submitted",
    });

    await expect(
      runRegisteredB4ReportQuery(
        {
          queryId: "b4.question_bank.selection_to_lesson",
          params: { selectionSnapshotId: snap.selectionId, includeAnswer: true },
        },
        { classIds: [`${P}other`], studentIds: [`${P}stu-1`], allowTeacherAnswers: false },
      ),
    ).rejects.toThrow("无权");

    const restricted = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.question_bank.selection_to_lesson",
        params: { selectionSnapshotId: snap.selectionId, includeAnswer: true },
      },
      { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`], allowTeacherAnswers: false },
    );
    expect(parseReportDefinition(restricted.definition).ok).toBe(true);
    expect(JSON.stringify(restricted.definition)).not.toContain("合成教师参考答案");
    expect(restricted.definition.actionRefs[0]?.requiresTeacherConfirm).toBe(true);
    expect(restricted.queryId === "b4.question_bank.selection_to_lesson" && restricted.snapshotSummary.previewQuestionCount).toBe(1);

    const teacherOut = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.question_bank.selection_to_lesson",
        params: { selectionSnapshotId: snap.selectionId, includeAnswer: true },
      },
      { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`], allowTeacherAnswers: true },
    );
    expect(JSON.stringify(teacherOut.definition)).toContain("合成教师参考答案");
  });
});
