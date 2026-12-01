import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const marker = "test-agent-teacher-task";
let semesterId = "";
let classId = "";
let planId = "";
let taskId = "";

beforeAll(async () => {
  semesterId = (await prisma.semester.create({ data: { name: marker, startDate: "2026-01-01", endDate: "2026-12-31" } })).id;
  classId = (await prisma.class.create({ data: { semesterId, code: marker } })).id;
  planId = (await prisma.feedbackPlan.create({ data: {
    structureVersion: 2, type: "event_micro", outputRequirement: "合成任务", semesterId, classId,
    inputFingerprint: marker, generationApproach: "free",
  } })).id;
  taskId = (await prisma.teacherTask.create({ data: {
    planId, classId, action: "复查合成练习", dueType: "date", dueDate: "2026-08-20",
  } })).id;
});

afterAll(async () => {
  await prisma.systemLog.deleteMany({ where: { targetId: taskId } });
  await prisma.teacherTask.deleteMany({ where: { id: taskId } });
  await prisma.feedbackPlan.deleteMany({ where: { id: planId } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent teacher tasks", () => {
  it("lists a bounded action queue and changes status with a revision guard", async () => {
    const listed = await runAgentOperation({ operation: "list_teacher_tasks", semesterId, classId, limit: 1 });
    expect(listed).toMatchObject({ state: "completed", resource: { tasks: [{ id: taskId, action: "复查合成练习" }], nextCursor: null } });

    const detail = await runAgentOperation({ operation: "get_teacher_task", taskId });
    const original = (detail.resource as { task: { updatedAt: Date } }).task;
    const updated = await runAgentOperation({ operation: "set_teacher_task_status", taskId, status: "completed", expectedUpdatedAt: original.updatedAt.toISOString() });
    expect(updated).toMatchObject({ resource: { task: { id: taskId, status: "completed" } } });
    expect((updated.resource as { task: { updatedAt: Date } }).task.updatedAt.getTime()).toBeGreaterThan(original.updatedAt.getTime());
    expect(await prisma.teacherTask.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject({ status: "completed" });

    const replay = await runAgentOperation({ operation: "set_teacher_task_status", taskId, status: "completed", expectedUpdatedAt: original.updatedAt.toISOString() });
    expect(replay).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ operation: "set_teacher_task_status", taskId, status: "cancelled", expectedUpdatedAt: original.updatedAt.toISOString() }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
  });
});
