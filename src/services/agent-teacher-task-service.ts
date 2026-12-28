import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { assertClassAvailable, assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { updateTeacherTaskStatus } from "@/services/feedback-plan-service";

export type TeacherTaskAgentOperation = Extract<AgentOperation, { operation:
  "list_teacher_tasks" | "get_teacher_task" | "set_teacher_task_status"
}>;

const taskSelect = {
  id: true, planId: true, planItemId: true, studentId: true, classId: true,
  action: true, promiseExcerpt: true, dueType: true, dueDate: true,
  dueSessionId: true, estimatedMinutes: true, status: true,
  createdAt: true, approvedAt: true, completedAt: true, updatedAt: true,
  student: { select: { name: true, studentId: true } },
  class: { select: { code: true, name: true, semesterId: true } },
  dueSession: { select: { code: true, date: true, displayLabel: true } },
  plan: { select: { type: true, displayName: true } },
} as const;

function activeTaskWhere(input: { semesterId?: string; classId?: string; status?: string }): Prisma.TeacherTaskWhereInput {
  return {
    ...(input.classId ? { classId: input.classId } : {}),
    ...(input.status ? { status: input.status } : {}),
    class: { deletedAt: null, semester: { deletedAt: null } },
    plan: {
      ...(input.semesterId ? { semesterId: input.semesterId } : {}),
      semester: { deletedAt: null }, class: { deletedAt: null },
      OR: [
        { batchId: null },
        { batch: { plans: { none: { class: { deletedAt: { not: null } } } } } },
      ],
    },
  };
}

async function requireTask(taskId: string) {
  const task = await prisma.teacherTask.findFirst({ where: { ...activeTaskWhere({}), id: taskId }, select: taskSelect });
  if (!task) throw new ApiError("教师任务不存在或所属范围不可用", 404, "not_found", false);
  return task;
}

export async function runAgentTeacherTaskOperation(input: TeacherTaskAgentOperation) {
  if (input.operation === "list_teacher_tasks") {
    if (input.semesterId) await assertSemesterAvailable(input.semesterId);
    if (input.classId) {
      const klass = await assertClassAvailable(input.classId);
      if (input.semesterId && klass.semesterId !== input.semesterId) throw new ApiError("班级不属于当前学期", 409, "conflict", false);
    }
    const where = activeTaskWhere({ semesterId: input.semesterId, classId: input.classId, status: input.status ?? "pending" });
    if (input.cursor && !(await prisma.teacherTask.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
      throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
    }
    const size = input.limit ?? 50;
    const rows = await prisma.teacherTask.findMany({
      where, orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }, { id: "desc" }], take: size + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      select: taskSelect,
    });
    const tasks = rows.slice(0, size);
    return { operation: input.operation, state: "completed" as const, resource: {
      tasks, nextCursor: rows.length > size ? tasks[tasks.length - 1].id : null,
    }, next: ["get_teacher_task"], retryable: false };
  }

  if (input.operation === "get_teacher_task") {
    return { operation: input.operation, state: "completed" as const, resource: { task: await requireTask(input.taskId) }, next: ["set_teacher_task_status"], retryable: false };
  }

  const current = await requireTask(input.taskId);
  if (current.status === input.status) {
    return { operation: input.operation, state: "completed" as const, resource: { task: current, duplicate: true }, next: ["get_teacher_task"], retryable: false };
  }
  await updateTeacherTaskStatus(input.taskId, input.status, prisma, new Date(input.expectedUpdatedAt));
  await prisma.systemLog.create({ data: {
    action: "agent.set_teacher_task_status", targetType: "TeacherTask", targetId: input.taskId,
    detail: JSON.stringify({ origin: "agent", status: input.status }),
  } }).catch(() => undefined);
  return { operation: input.operation, state: "completed" as const, resource: { task: await requireTask(input.taskId) }, next: ["get_teacher_task"], retryable: false };
}
