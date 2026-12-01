import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

let semesterId = "";
let firstClassId = "";
let secondClassId = "";
let studentId = "";

afterAll(async () => {
  if (studentId) {
    await prisma.systemLog.deleteMany({ where: { targetId: studentId } });
    await prisma.studentClassEnrollment.deleteMany({ where: { studentId } });
    await prisma.student.deleteMany({ where: { id: studentId } });
  }
  const classIds = [firstClassId, secondClassId].filter(Boolean);
  await prisma.systemLog.deleteMany({ where: { targetId: { in: classIds } } });
  await prisma.class.deleteMany({ where: { id: { in: classIds } } });
  if (semesterId) {
    await prisma.systemLog.deleteMany({ where: { targetId: semesterId } });
    await prisma.semester.deleteMany({ where: { id: semesterId } });
  }
});

describe("agent academic maintenance", () => {
  it("creates resources once and guards roster and transfer changes", async () => {
    const semesterInput = { operation: "create_semester" as const, requestKey: "test-agent-maintenance-semester-1",
      name: "合成学期", startDate: "2026-01-01", endDate: "2026-12-31" };
    const semester = await runAgentOperation(semesterInput);
    semesterId = (semester.resource as { id: string }).id;
    expect((semester.resource as { duplicate: boolean }).duplicate).toBe(false);
    expect(await runAgentOperation(semesterInput)).toMatchObject({ resource: { id: semesterId, duplicate: true } });
    await expect(runAgentOperation({ ...semesterInput, name: "另一学期" })).rejects.toMatchObject({ status: 409, code: "conflict" });

    const classInput = { operation: "create_class" as const, requestKey: "test-agent-maintenance-class-1",
      semesterId, code: "TEST-AGENT-C1", name: "合成一班" };
    const first = await runAgentOperation(classInput);
    firstClassId = (first.resource as { id: string }).id;
    expect(await runAgentOperation(classInput)).toMatchObject({ resource: { id: firstClassId, duplicate: true } });
    const second = await runAgentOperation({ ...classInput, requestKey: "test-agent-maintenance-class-2", code: "TEST-AGENT-C2" });
    secondClassId = (second.resource as { id: string }).id;
    await expect(runAgentOperation({ ...classInput, requestKey: "test-agent-maintenance-class-3" }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });

    const studentInput = { operation: "create_student" as const, requestKey: "test-agent-maintenance-student-1",
      semesterId, classId: firstClassId, studentNumber: "TEST-AGENT-S1", name: "张三", gender: "未知" as const };
    const student = await runAgentOperation(studentInput);
    studentId = (student.resource as { id: string }).id;
    expect(await runAgentOperation(studentInput)).toMatchObject({ resource: { id: studentId, duplicate: true } });
    await expect(runAgentOperation({ ...studentInput, requestKey: "test-agent-maintenance-student-2" }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });

    const detail = await runAgentOperation({ operation: "get_student", semesterId, studentId });
    const enrollment = (detail.resource as { enrollment: { classId: string; statusEffectiveAt: Date } }).enrollment;
    expect(enrollment.classId).toBe(firstClassId);
    const statusInput = { operation: "set_student_roster_status" as const, semesterId, studentId,
      status: "INACTIVE" as const, expectedStatusEffectiveAt: enrollment.statusEffectiveAt.toISOString() };
    expect(await runAgentOperation(statusInput)).toMatchObject({ resource: { rosterStatus: "INACTIVE", duplicate: false } });
    expect(await runAgentOperation(statusInput)).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ ...statusInput, status: "ACTIVE" })).rejects.toMatchObject({ status: 409, code: "conflict" });

    const transferInput = { operation: "transfer_student" as const, semesterId, studentId,
      classId: secondClassId, expectedClassId: firstClassId };
    expect(await runAgentOperation(transferInput)).toMatchObject({ resource: { classId: secondClassId, duplicate: false } });
    expect(await runAgentOperation(transferInput)).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ ...transferInput, classId: firstClassId }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    expect(await runAgentOperation({ operation: "get_student", semesterId, studentId }))
      .toMatchObject({ resource: { enrollment: { classId: secondClassId, rosterStatus: "INACTIVE" } } });
  });
});
