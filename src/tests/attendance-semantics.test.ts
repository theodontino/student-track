import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { createClassSession } from "@/services/session-service";
import { submitQuickScores } from "@/services/quick-score-service";
import { updateSessionAttendance } from "@/services/attendance-service";
import { updateSessionConfiguration } from "@/services/session-configuration-service";
import { getStudentSemesterSummaries } from "@/services/student-semester-summary-service";
import { clearSessionFacts } from "@/services/session-facts-service";

vi.mock("@/services/database-backup-service", () => ({
  createDatabaseBackup: vi.fn(async () => ({ backupPath: "/tmp/synthetic-attendance-backup.db", manifest: { createdAt: "2041-01-01T00:00:00Z" } })),
  verifyDatabaseBackup: vi.fn(async () => ({})),
}));

const semesterId = "test-attendance-semantics-term";
const classId = "test-attendance-semantics-class";
const studentId = "test-attendance-semantics-student";
beforeEach(async () => {
  await prisma.semester.create({ data: { id: semesterId, name: "合成考勤语义学期", startDate: "2041-01-01", endDate: "2041-12-31" } });
  await prisma.class.create({ data: { id: classId, semesterId, code: "TEST-ATTENDANCE-SEMANTICS" } });
  await prisma.student.create({ data: { id: studentId, studentId: "TEST-ATTENDANCE-SEMANTICS-001", name: "合成考勤学生", gender: "未知", enrollments: { create: { semesterId, classId } } } });
});
afterEach(async () => {
  await prisma.student.deleteMany({ where: { id: studentId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});
async function lesson(date: string, targetClassId = classId) {
  return createClassSession({ semesterId, classId: targetClassId, date });
}
async function metric(sessionId: string) {
  return prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId, sessionId } } });
}
async function score(session: { code: string }) {
  return submitQuickScores({ sessionCode: session.code, scores: [{ studentId, scoreA: 4 }] });
}

describe("attendance semantics across session changes", () => {
  it("derives first D from recorded attendance without defaulting ABC or creating other students' metrics", async () => {
    const first = await lesson("2041-01-01");
    await score(first);
    expect(await metric(first.id)).toMatchObject({ scoreA: 4, scoreB: null, scoreC: null, scoreD: 5 });
    const summary = await getStudentSemesterSummaries([studentId], { semesterId, now: new Date("2041-01-01T12:00:00Z") });
    expect(summary.summaries.get(studentId)?.attendanceScore).toBe(5);
  });

  it("does not rewrite an earlier D using a newly created later lesson", async () => {
    const first = await lesson("2041-01-01");
    await updateSessionAttendance(first.id, [{ studentId, present: false }]);
    await score(first);
    await lesson("2041-01-02");
    expect((await metric(first.id)).scoreD).toBe(0);
    expect(await prisma.sessionMetric.count({ where: { studentId } })).toBe(1);
  });

  it("includes pre-transfer attendance and recalculates every affected later lesson when D is disabled or restored", async () => {
    const first = await lesson("2041-01-01");
    await updateSessionAttendance(first.id, [{ studentId, present: false }]);
    await score(first);
    const second = await lesson("2041-01-02");
    await score(second);
    const target = await prisma.class.create({ data: { semesterId, code: "TEST-ATTENDANCE-TARGET" } });
    await prisma.studentClassEnrollment.updateMany({ where: { semesterId, studentId }, data: { classId: target.id } });
    const third = await lesson("2041-01-03", target.id);
    await score(third);
    expect((await metric(third.id)).scoreD).toBe(3);
    const summary = await getStudentSemesterSummaries([studentId], { semesterId, now: new Date("2041-01-03T12:00:00Z") });
    expect(summary.summaries.get(studentId)).toMatchObject({ attendanceScore: 3, attendanceRecordedCount: 3 });

    await updateSessionConfiguration(first.id, { disabledMetrics: ["D"] });
    expect((await metric(first.id)).scoreD).toBe(0); // Preserve the now-inapplicable raw value.
    expect((await metric(second.id)).scoreD).toBe(5);
    expect((await metric(third.id)).scoreD).toBe(5);
    await updateSessionConfiguration(first.id, { disabledMetrics: [] });
    expect((await metric(second.id)).scoreD).toBe(3);
    expect((await metric(third.id)).scoreD).toBe(3);
  });

  it("recalculates later D after clearing facts without recreating the cleared metric", async () => {
    const first = await lesson("2041-01-01");
    await updateSessionAttendance(first.id, [{ studentId, present: false }]);
    await score(first);
    const second = await lesson("2041-01-02");
    await score(second);
    expect((await metric(second.id)).scoreD).toBe(3);
    await clearSessionFacts(first.id);
    expect(await prisma.sessionMetric.count({ where: { studentId, sessionId: first.id } })).toBe(0);
    expect((await metric(second.id)).scoreD).toBe(5);
  });
});
