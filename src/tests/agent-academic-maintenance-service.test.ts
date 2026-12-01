import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { createEmptyLessonFeedbackMaterial } from "@/lib/feedback-materials";
import { createGroupLesson, deleteGroupLesson } from "@/services/group-lesson-service";

let semesterId = "";
let firstClassId = "";
let secondClassId = "";
let studentId = "";
let groupId = "";

afterAll(async () => {
  if (studentId) {
    await prisma.systemLog.deleteMany({ where: { targetId: studentId } });
    await prisma.studentClassEnrollment.deleteMany({ where: { studentId } });
    await prisma.student.deleteMany({ where: { id: studentId } });
  }
  const classIds = [firstClassId, secondClassId].filter(Boolean);
  if (groupId) await prisma.classGroup.deleteMany({ where: { id: groupId } });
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

    const semesterDetail = await runAgentOperation({ operation: "get_semester", semesterId });
    const semesterFingerprint = (semesterDetail.resource as { profileFingerprint: string }).profileFingerprint;
    expect(await runAgentOperation({ operation: "update_semester", semesterId,
      expectedProfileFingerprint: semesterFingerprint, changes: { name: "合成学期修订" } }))
      .toMatchObject({ resource: { name: "合成学期修订", duplicate: false } });
    await expect(runAgentOperation({ operation: "update_semester", semesterId,
      expectedProfileFingerprint: semesterFingerprint, changes: { name: "另一修订" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });

    const classDetail = await runAgentOperation({ operation: "get_class", classId: firstClassId });
    const classFingerprint = (classDetail.resource as { profileFingerprint: string }).profileFingerprint;
    expect(await runAgentOperation({ operation: "update_class", classId: firstClassId,
      expectedProfileFingerprint: classFingerprint, changes: { name: "合成一班修订" } }))
      .toMatchObject({ resource: { name: "合成一班修订", duplicate: false } });
    await expect(runAgentOperation({ operation: "update_class", classId: firstClassId,
      expectedProfileFingerprint: classFingerprint, changes: { code: "TEST-AGENT-C2" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });

    const studentDetail = await runAgentOperation({ operation: "get_student", semesterId, studentId });
    const updatedAt = (studentDetail.resource as { updatedAt: Date }).updatedAt.toISOString();
    expect(await runAgentOperation({ operation: "update_student", semesterId, studentId,
      expectedUpdatedAt: updatedAt, changes: { name: "李四", studentNumber: "TEST-AGENT-S1-NEW" } }))
      .toMatchObject({ resource: { name: "李四", studentId: "TEST-AGENT-S1-NEW", duplicate: false } });
    await expect(runAgentOperation({ operation: "update_student", semesterId, studentId,
      expectedUpdatedAt: updatedAt, changes: { gender: "女" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const revisedStudent = await runAgentOperation({ operation: "get_student", semesterId, studentId });
    expect(revisedStudent).toMatchObject({ resource: { name: "李四", studentId: "TEST-AGENT-S1-NEW" } });
    const labelsInput = { operation: "set_student_labels" as const, semesterId, studentId,
      expectedUpdatedAt: (revisedStudent.resource as { updatedAt: Date }).updatedAt.toISOString(),
      labelNames: ["test-agent-关注", "test-agent-课堂"] };
    expect(await runAgentOperation(labelsInput)).toMatchObject({ resource: { duplicate: false, labels: ["test-agent-关注", "test-agent-课堂"] } });
    expect(await runAgentOperation(labelsInput)).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ ...labelsInput, labelNames: [] }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    expect(await runAgentOperation({ operation: "get_student", semesterId, studentId }))
      .toMatchObject({ resource: { labels: expect.arrayContaining([expect.objectContaining({ name: "test-agent-关注" })]) } });

    const groupInput = { operation: "create_class_group" as const, semesterId, requestKey: "test-agent-class-group-1",
      group: { name: "合成共同课组", classIds: [firstClassId, secondClassId], leadClassId: firstClassId } };
    const group = await runAgentOperation(groupInput);
    groupId = (group.resource as { id: string }).id;
    expect(await runAgentOperation(groupInput)).toMatchObject({ resource: { id: groupId, duplicate: true } });
    await expect(runAgentOperation({ ...groupInput, group: { ...groupInput.group, name: "另一组" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const lesson = await createGroupLesson(groupId, { title: "合成共同讲次", sequence: 1, material: createEmptyLessonFeedbackMaterial() });
    expect(await runAgentOperation({ operation: "list_class_groups", semesterId }))
      .toMatchObject({ resource: { groups: expect.arrayContaining([expect.objectContaining({ id: groupId, classCount: 2, lessonCount: 1 })]) } });
    expect(await runAgentOperation({ operation: "get_class_group", groupId }))
      .toMatchObject({ resource: { classes: expect.arrayContaining([expect.objectContaining({ id: firstClassId })]),
        lessons: expect.arrayContaining([expect.objectContaining({ id: lesson.id })]) } });
    expect(await runAgentOperation({ operation: "get_group_lesson", lessonId: lesson.id }))
      .toMatchObject({ resource: { groupId, sequence: 1, hasUnconfirmedChanges: true } });
    const groupDetail = await runAgentOperation({ operation: "get_class_group", groupId });
    const groupUpdatedAt = (groupDetail.resource as { updatedAt: Date }).updatedAt.toISOString();
    expect(await runAgentOperation({ operation: "update_class_group", groupId, expectedUpdatedAt: groupUpdatedAt,
      group: { name: "合成共同课组修订", classIds: [firstClassId, secondClassId], leadClassId: secondClassId } }))
      .toMatchObject({ resource: { duplicate: false, leadClassId: secondClassId } });
    await expect(runAgentOperation({ operation: "update_class_group", groupId, expectedUpdatedAt: groupUpdatedAt,
      group: { name: "旧状态覆盖", classIds: [firstClassId, secondClassId], leadClassId: firstClassId } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    await expect(runAgentOperation({ operation: "delete_empty_class_group", groupId, expectedUpdatedAt: groupUpdatedAt }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const updatedGroup = await runAgentOperation({ operation: "get_class_group", groupId });
    const revisedGroupUpdatedAt = (updatedGroup.resource as { updatedAt: Date }).updatedAt.toISOString();
    await expect(runAgentOperation({ operation: "delete_empty_class_group", groupId,
      expectedUpdatedAt: revisedGroupUpdatedAt })).rejects.toMatchObject({ status: 409, code: "conflict" });
    await deleteGroupLesson(lesson.id);
    expect(await runAgentOperation({ operation: "delete_empty_class_group", groupId,
      expectedUpdatedAt: revisedGroupUpdatedAt })).toMatchObject({ resource: { deleted: true } });

    const classImpact = await runAgentOperation({ operation: "preview_recycle_scope", kind: "class", scopeId: secondClassId });
    const classImpactFingerprint = (classImpact.resource as { impactFingerprint: string }).impactFingerprint;
    await expect(runAgentOperation({ operation: "recycle_scope", kind: "class", scopeId: secondClassId,
      expectedImpactFingerprint: "0".repeat(64) })).rejects.toMatchObject({ status: 409, code: "conflict" });
    expect(await runAgentOperation({ operation: "recycle_scope", kind: "class", scopeId: secondClassId,
      expectedImpactFingerprint: classImpactFingerprint })).toMatchObject({ resource: { duplicate: false } });
    expect(await runAgentOperation({ operation: "recycle_scope", kind: "class", scopeId: secondClassId,
      expectedImpactFingerprint: classImpactFingerprint })).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ operation: "get_class", classId: secondClassId }))
      .rejects.toMatchObject({ status: 409, code: "scope_in_recycle_bin" });
    expect(await runAgentOperation({ operation: "restore_scope", kind: "class", scopeId: secondClassId }))
      .toMatchObject({ resource: { restored: true } });
    expect(await runAgentOperation({ operation: "restore_scope", kind: "class", scopeId: secondClassId }))
      .toMatchObject({ resource: { restored: false } });

    const semesterImpact = await runAgentOperation({ operation: "preview_recycle_scope", kind: "semester", scopeId: semesterId });
    const semesterImpactFingerprint = (semesterImpact.resource as { impactFingerprint: string }).impactFingerprint;
    expect(await runAgentOperation({ operation: "recycle_scope", kind: "semester", scopeId: semesterId,
      expectedImpactFingerprint: semesterImpactFingerprint })).toMatchObject({ resource: { duplicate: false } });
    await expect(runAgentOperation({ operation: "get_semester", semesterId }))
      .rejects.toMatchObject({ status: 409, code: "scope_in_recycle_bin" });
    const bin = await runAgentOperation({ operation: "list_recycle_bin" });
    expect(bin).toMatchObject({ resource: { semesters: expect.arrayContaining([expect.objectContaining({ id: semesterId })]) } });
    expect(await runAgentOperation({ operation: "restore_scope", kind: "semester", scopeId: semesterId }))
      .toMatchObject({ resource: { restored: true } });
  });
});
