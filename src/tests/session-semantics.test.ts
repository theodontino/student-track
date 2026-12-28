import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { averagePresent, deriveAssessmentA, effectiveScores, sessionConfigSnapshot } from "@/lib/session-semantics";
import { createClassSession, deleteClassSession } from "@/services/session-service";
import { updateSessionConfiguration } from "@/services/session-configuration-service";
import { submitQuickScores } from "@/services/quick-score-service";
import { updateSessionAttendance } from "@/services/attendance-service";
import { recalculateScoreDForStudents } from "@/lib/scoreD";

const semesterId = "test-semantics-semester";
const classId = "test-semantics-class";
const studentId = "test-semantics-student";
afterAll(async () => {
  await prisma.student.deleteMany({ where: { id: studentId } });
  await prisma.classGroup.deleteMany({ where: { semesterId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("ClassSession semantic foundation", () => {
  it("distinguishes disabled, missing and explicit zero without changing raw values", () => {
    const raw = { scoreA: 0, scoreB: 4, scoreC: null, scoreD: 5 };
    expect(effectiveScores(raw, { disabledMetrics: '["B"]' })).toEqual({ ...raw, scoreB: null });
    expect(raw.scoreB).toBe(4);
    expect(averagePresent([null, 0, 4])).toBe(2);
    expect(averagePresent([null])).toBeNull();
    expect(sessionConfigSnapshot({ type: "CHECKPOINT" }).disabledMetrics).toEqual(["B", "C", "D"]);
    expect(deriveAssessmentA(83, 120)).toBe(3.5);
    expect(deriveAssessmentA(0, 120)).toBe(0);
    expect(() => deriveAssessmentA(83, 0)).toThrow();
  });

  it("keeps stable lesson numbers across checkpoints, deletion, backfill and retries", async () => {
    await prisma.semester.create({ data: { id: semesterId, name: "合成语义学期", startDate: "2040-01-01", endDate: "2040-12-31" } });
    await prisma.class.create({ data: { id: classId, semesterId, code: "TEST-SEMANTICS" } });
    const first = await createClassSession({ semesterId, classId, date: "2040-01-02", requestKey: "test-semantics-first" });
    const checkpoint = await createClassSession({ semesterId, classId, date: "2040-01-03", config: { type: "CHECKPOINT", displayLabel: "合成月考" } });
    expect([first.lessonNumber, checkpoint.lessonNumber]).toEqual([1, null]);
    expect(await prisma.attendance.count({ where: { sessionId: checkpoint.id } })).toBe(0);
    expect(checkpoint.disabledMetrics).toBe('["B","C","D"]');
    await deleteClassSession({ semesterId, code: first.code });
    const next = await createClassSession({ semesterId, classId, date: "2040-01-01", requestKey: "test-semantics-next" });
    expect(next.lessonNumber).toBe(2);
    const replay = await createClassSession({ semesterId, classId, date: "2040-01-01", requestKey: "test-semantics-next" });
    expect(replay.id).toBe(next.id);
    expect(replay.lessonNumber).toBe(2);
    expect((await prisma.class.findUniqueOrThrow({ where: { id: classId } })).nextLessonNumber).toBe(3);

    const bound = await createClassSession({ semesterId, classId, date: "2040-01-04" });
    const group = await prisma.classGroup.create({ data: { semesterId, name: "合成共同课组" } });
    const lesson = await prisma.groupLesson.create({ data: { groupId: group.id, sequence: 1, title: "合成共同课" } });
    await prisma.groupLessonSession.create({ data: { groupLessonId: lesson.id, sessionId: bound.id, syncStatus: "synced" } });
    await expect(updateSessionConfiguration(bound.id, { type: "CHECKPOINT" })).rejects.toThrow("已有记录或绑定");

    await prisma.student.create({ data: { id: studentId, studentId: "TEST-SEMANTICS-001", name: "合成学生甲", gender: "未知" } });
    await prisma.studentClassEnrollment.create({ data: { studentId, semesterId, classId } });
    await submitQuickScores({ sessionCode: next.code, scores: [{ studentId, scoreA: 0 }] });
    let metric = await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId, sessionId: next.id } } });
    expect([metric.scoreA, metric.scoreB, metric.scoreC, metric.scoreD]).toEqual([0, null, null, null]);
    await recalculateScoreDForStudents({ semesterId, classId, studentIds: [studentId], targetSessionId: next.id, targetDate: next.date });
    expect((await prisma.sessionMetric.findUniqueOrThrow({ where: { id: metric.id } })).scoreD).toBeNull();
    await submitQuickScores({ sessionCode: next.code, scores: [{ studentId, scoreB: 4 }] });
    await updateSessionConfiguration(next.id, { disabledMetrics: ["B"], metricDescriptors: { A: "出门测" } });
    metric = await prisma.sessionMetric.findUniqueOrThrow({ where: { id: metric.id } });
    expect(metric.scoreB).toBe(4);
    await expect(submitQuickScores({ sessionCode: next.code, scores: [{ studentId, scoreB: 1 }] })).rejects.toThrow("不适用");
    await submitQuickScores({ sessionCode: next.code, scores: [{ studentId, scoreA: null }] });
    metric = await prisma.sessionMetric.findUniqueOrThrow({ where: { id: metric.id } });
    expect([metric.scoreA, metric.scoreB]).toEqual([null, 4]);
    const history = await prisma.sessionMetricHistory.findMany({ where: { metricId: metric.id } });
    expect(history.some((row) => row.scoreA === 0 && row.sessionConfigSnapshot?.includes("出门测"))).toBe(true);
    expect(await prisma.classSessionConfigHistory.count({ where: { sessionId: next.id } })).toBe(1);
    await expect(updateSessionConfiguration(next.id, { type: "CHECKPOINT" })).rejects.toThrow("已有记录");
    await expect(updateSessionAttendance(checkpoint.id, [{ studentId, present: true }])).rejects.toThrow("不使用考勤");
    await submitQuickScores({ sessionCode: checkpoint.code, scores: [{ studentId, scoreA: 5 }] });
    const checkpointMetric = await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId, sessionId: checkpoint.id } } });
    expect([checkpointMetric.scoreB, checkpointMetric.scoreC, checkpointMetric.scoreD]).toEqual([null, null, null]);
  });
});
