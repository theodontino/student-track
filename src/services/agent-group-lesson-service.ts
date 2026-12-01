import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { LessonFeedbackMaterialSchema } from "@/lib/contracts/feedback";
import { prisma } from "@/lib/prisma";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { ServiceError } from "@/services/service-error";

type GroupAgentOperation = Extract<AgentOperation, { operation:
  "list_class_groups" | "get_class_group" | "get_group_lesson"
}>;

function completed(operation: GroupAgentOperation["operation"], resource: unknown, next: string[]) {
  return { operation, state: "completed" as const, resource, next, retryable: false };
}

function material(value: string) {
  try {
    const parsed = LessonFeedbackMaterialSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function runAgentGroupLessonOperation(input: GroupAgentOperation) {
  try {
    if (input.operation === "list_class_groups") {
      await assertSemesterAvailable(input.semesterId);
      const size = input.limit ?? 50;
      const groups = await prisma.classGroup.findMany({
        where: { semesterId: input.semesterId, memberships: { some: { class: { deletedAt: null } } } },
        orderBy: { id: "asc" }, take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, name: true, semesterId: true, leadClassId: true, updatedAt: true,
          _count: { select: { memberships: { where: { class: { deletedAt: null } } }, lessons: true } } },
      });
      const items = groups.slice(0, size).map(({ _count, ...group }) => ({ ...group,
        classCount: _count.memberships, lessonCount: _count.lessons }));
      return completed(input.operation, { groups: items, nextCursor: groups.length > size ? items.at(-1)?.id ?? null : null }, ["get_class_group"]);
    }
    if (input.operation === "get_class_group") {
      const group = await prisma.classGroup.findUnique({ where: { id: input.groupId }, select: {
        id: true, semesterId: true, name: true, leadClassId: true, createdAt: true, updatedAt: true,
        memberships: { where: { class: { deletedAt: null } }, orderBy: { class: { code: "asc" } },
          select: { class: { select: { id: true, code: true, name: true } } } },
        lessons: { orderBy: { sequence: "asc" }, select: {
          id: true, title: true, sequence: true, revision: true, confirmedAt: true, updatedAt: true,
          _count: { select: { sessionLinks: true } },
        } },
      } });
      if (!group) throw new ApiError("班级组不存在", 404, "not_found", false);
      await assertSemesterAvailable(group.semesterId);
      const { memberships, lessons, ...profile } = group;
      return completed(input.operation, { ...profile, classes: memberships.map((item) => item.class),
        lessons: lessons.map(({ _count, ...lesson }) => ({ ...lesson, linkedSessionCount: _count.sessionLinks })) }, ["get_group_lesson"]);
    }
    const lesson = await prisma.groupLesson.findUnique({ where: { id: input.lessonId }, select: {
      id: true, groupId: true, title: true, sequence: true, revision: true, confirmedAt: true, updatedAt: true,
      materialSnapshot: true, group: { select: { semesterId: true } },
      revisions: { orderBy: { revision: "desc" }, take: 1, select: { materialSnapshot: true } },
      sessionLinks: { where: { session: { semester: { deletedAt: null }, class: { deletedAt: null } } },
        orderBy: { session: { date: "asc" } }, select: {
          sessionId: true, syncStatus: true, differenceSummary: true, comparable: true, confirmedAt: true,
          session: { select: { classId: true, date: true, code: true, lessonNumber: true } },
        } },
    } });
    if (!lesson) throw new ApiError("共同课不存在", 404, "not_found", false);
    await assertSemesterAvailable(lesson.group.semesterId);
    const { materialSnapshot, revisions, group, ...profile } = lesson;
    return completed(input.operation, { ...profile, semesterId: group.semesterId, material: material(materialSnapshot),
      hasUnconfirmedChanges: !revisions[0] || revisions[0].materialSnapshot !== materialSnapshot }, ["get_session"]);
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
