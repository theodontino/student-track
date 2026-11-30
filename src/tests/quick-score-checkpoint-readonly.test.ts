import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { submitQuickScores } from "@/services/quick-score-service";
import { GET } from "@/app/api/quick-score/route";

const marker = "quick-score-checkpoint-readonly";
const semesterId = `${marker}-semester`;
const classId = `${marker}-class`;
const movedClassId = `${marker}-moved-class`;
const sessionId = `${marker}-session`;
const sessionCode = "2099080101";
const activeStudentId = `${marker}-active`;
const movedStudentId = `${marker}-moved`;
const inactiveStudentId = `${marker}-inactive`;
const studentIds = [activeStudentId, movedStudentId, inactiveStudentId];

beforeAll(async () => {
  await prisma.semester.create({
    data: { id: semesterId, name: "合成检查点只读学期", startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  await prisma.class.createMany({
    data: [
      { id: classId, semesterId, code: "TEST-CP-READONLY", name: "合成检查点班" },
      { id: movedClassId, semesterId, code: "TEST-CP-MOVED", name: "合成转班" },
    ],
  });
  await prisma.student.createMany({
    data: [
      { id: activeStudentId, studentId: "TEST-CP-RO-001", name: "张三", gender: "未知" },
      { id: movedStudentId, studentId: "TEST-CP-RO-002", name: "李四", gender: "未知" },
      { id: inactiveStudentId, studentId: "TEST-CP-RO-003", name: "王五", gender: "未知" },
    ],
  });
  await prisma.studentClassEnrollment.createMany({
    data: [
      { studentId: activeStudentId, semesterId, classId, rosterStatus: "ACTIVE" },
      { studentId: movedStudentId, semesterId, classId: movedClassId, rosterStatus: "ACTIVE" },
      { studentId: inactiveStudentId, semesterId, classId, rosterStatus: "INACTIVE" },
    ],
  });
  await prisma.classSession.create({
    data: {
      id: sessionId,
      code: sessionCode,
      semesterId,
      semesterNumber: 1,
      type: "CHECKPOINT",
      date: "2099-08-01",
      classId,
      disabledMetrics: '["B","C","D"]',
    },
  });
  await prisma.sessionMetric.createMany({
    data: [
      { studentId: movedStudentId, sessionId, date: "2099-08-01", scoreA: 3, scoreB: null, scoreC: null, operator: "teacher" },
      { studentId: inactiveStudentId, sessionId, date: "2099-08-01", scoreA: 2, scoreB: null, scoreC: null, operator: "teacher" },
    ],
  });
});

afterAll(async () => {
  await prisma.sessionMetricHistory.deleteMany({ where: { studentId: { in: studentIds } } });
  await prisma.event.deleteMany({ where: { studentId: { in: studentIds } } });
  await prisma.sessionMetric.deleteMany({ where: { studentId: { in: studentIds } } });
  await prisma.classSession.deleteMany({ where: { id: sessionId } });
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
  await prisma.class.deleteMany({ where: { id: { in: [classId, movedClassId] } } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("CHECKPOINT quick-score historical rows", () => {
  it("marks moved and inactive rows read-only while keeping them visible", async () => {
    const response = await GET(new NextRequest(
      `http://127.0.0.1/api/quick-score?semesterId=${semesterId}&classId=${classId}&sessionCode=${sessionCode}`,
    ));
    expect(response.status).toBe(200);
    const body = await response.json() as { scores: Array<{ studentId: string; editable?: boolean; scoreA: number | null }> };
    expect(body.scores).toEqual(expect.arrayContaining([
      expect.objectContaining({ studentId: activeStudentId, editable: true }),
      expect.objectContaining({ studentId: movedStudentId, editable: false, scoreA: 3 }),
      expect.objectContaining({ studentId: inactiveStudentId, editable: false, scoreA: 2 }),
    ]));
  });

  it("rejects score and note changes for moved or inactive rows", async () => {
    await expect(submitQuickScores({
      sessionCode,
      scores: [{ studentId: movedStudentId, scoreA: 4 }],
    })).rejects.toMatchObject({ status: 409 });
    await expect(submitQuickScores({
      sessionCode,
      scores: [{ studentId: inactiveStudentId, note: "不应修改" }],
    })).rejects.toMatchObject({ status: 409 });

    expect(await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: movedStudentId, sessionId } } })).toMatchObject({ scoreA: 3 });
    expect(await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: inactiveStudentId, sessionId } } })).toMatchObject({ scoreA: 2 });
  });

  it("still permits the current ACTIVE roster", async () => {
    await expect(submitQuickScores({
      sessionCode,
      scores: [{ studentId: activeStudentId, scoreA: 4 }],
    })).resolves.toMatchObject({ success: true, count: 1 });
    expect(await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: activeStudentId, sessionId } } })).toMatchObject({ scoreA: 4 });
  });
});
