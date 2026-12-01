import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const marker = "test-agent-academic-coverage";
let semesterId = "";
let classId = "";
let studentId = "";
let secondStudentId = "";
let sessionId = "";

beforeAll(async () => {
  const semester = await prisma.semester.create({ data: { name: marker, startDate: "2026-01-01", endDate: "2026-12-31" } });
  semesterId = semester.id;
  const klass = await prisma.class.create({ data: { semesterId, code: marker, name: "合成班" } });
  classId = klass.id;
  const student = await prisma.student.create({ data: { studentId: marker, name: "张三", gender: "男" } });
  studentId = student.id;
  await prisma.studentClassEnrollment.create({ data: { studentId, semesterId, classId } });
  const second = await prisma.student.create({ data: { studentId: `${marker}-2`, name: "李四", gender: "女" } });
  secondStudentId = second.id;
  await prisma.studentClassEnrollment.create({ data: { studentId: secondStudentId, semesterId, classId } });
});

afterAll(async () => {
  if (sessionId) {
    await prisma.sessionMetric.deleteMany({ where: { sessionId } });
    await prisma.attendance.deleteMany({ where: { sessionId } });
    await prisma.classSession.deleteMany({ where: { id: sessionId } });
  }
  await prisma.systemLog.deleteMany({ where: { action: "agent.create_session", targetId: sessionId } });
  await prisma.studentClassEnrollment.deleteMany({ where: { studentId: { in: [studentId, secondStudentId] } } });
  await prisma.student.deleteMany({ where: { id: { in: [studentId, secondStudentId] } } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent academic scope", () => {
  it("pages active students without duplicates and rejects a cursor from another scope", async () => {
    const first = await runAgentOperation({ operation: "list_students", semesterId, classId, limit: 1 });
    expect(first).toMatchObject({ state: "completed", resource: { students: [{ classId }] } });
    const firstPage = first.resource as { students: Array<{ id: string }>; nextCursor: string };
    expect(firstPage.nextCursor).toBeTruthy();
    const second = await runAgentOperation({ operation: "list_students", semesterId, classId, limit: 1, cursor: firstPage.nextCursor });
    const secondPage = second.resource as { students: Array<{ id: string }>; nextCursor: string | null };
    expect(new Set([...firstPage.students, ...secondPage.students].map((student) => student.id)))
      .toEqual(new Set([studentId, secondStudentId]));
    expect(secondPage.nextCursor).toBeNull();
    await expect(runAgentOperation({ operation: "list_students", semesterId, classId, cursor: "test-foreign-enrollment" }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
  });

  it("previews and creates one idempotent session with its roster", async () => {
    const preview = await runAgentOperation({ operation: "preview_session_creation", semesterId, classId, date: "2026-08-18" });
    expect(preview).toMatchObject({ state: "completed", resource: { class: { id: classId } } });
    const input = { operation: "create_session" as const, semesterId, classId, date: "2026-08-18", requestKey: "test-agent-session-creation", config: { type: "REGULAR" as const } };
    const created = await runAgentOperation(input);
    expect(created).toMatchObject({ state: "completed", resource: { studentCount: 2, idempotentReplay: false } });
    sessionId = (created.resource as { id: string }).id;
    const replay = await runAgentOperation(input);
    expect(replay).toMatchObject({ resource: { id: sessionId, idempotentReplay: true } });
    const detail = await runAgentOperation({ operation: "get_session", sessionId });
    expect(detail).toMatchObject({ resource: { id: sessionId, factCounts: { attendances: 2 } } });
  });
});
