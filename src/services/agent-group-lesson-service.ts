import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { LessonFeedbackMaterialSchema } from "@/lib/contracts/feedback";
import type { GroupLessonCreateInput } from "@/lib/contracts/group-lessons";
import { prisma } from "@/lib/prisma";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { ServiceError } from "@/services/service-error";
import { confirmGroupLesson, createClassGroup, createGroupLesson, deleteClassGroup, deleteGroupLesson, linkGroupLessonSession, reapplyGroupLessonSemesterMaterial, updateClassGroup, updateGroupLesson } from "@/services/group-lesson-service";
import { createDatabaseBackup, verifyDatabaseBackup } from "@/services/database-backup-service";
import { getSessionGroupProgress, setSessionGroupProgress } from "@/services/group-lesson-service";
import { groupLessonLinkFingerprint } from "@/lib/group-lesson-link-fingerprint";

type GroupAgentOperation = Extract<AgentOperation, { operation:
  "list_class_groups" | "get_class_group" | "get_group_lesson" |
  "create_class_group" | "update_class_group" | "delete_empty_class_group" |
  "create_group_lesson" | "update_group_lesson" | "confirm_group_lesson" |
  "reapply_group_lesson_material" | "delete_unconfirmed_group_lesson" |
  "get_session_group_progress" | "set_session_group_progress" | "set_group_lesson_link_details"
}>;

function stableId(requestKey: string) {
  return `ag-class-group-${createHash("sha256").update(`class-group\0${requestKey}`).digest("hex").slice(0, 32)}`;
}

function stableLessonId(requestKey: string, groupId: string, lesson: GroupLessonCreateInput) {
  const keyHash = createHash("sha256").update(`group-lesson\0${requestKey}`).digest("hex").slice(0, 24);
  const contentHash = createHash("sha256").update(JSON.stringify([groupId, lesson.title, lesson.sequence, lesson.material])).digest("hex").slice(0, 24);
  return { prefix: `ag-group-lesson-${keyHash}-`, id: `ag-group-lesson-${keyHash}-${contentHash}` };
}

function groupResult(group: { id: string; semesterId: string; name: string; leadClassId: string | null;
  updatedAt: Date; memberships: Array<{ classId: string }>; lessons: Array<{ id: string }> }, duplicate: boolean) {
  return { id: group.id, semesterId: group.semesterId, name: group.name, leadClassId: group.leadClassId,
    updatedAt: group.updatedAt, classIds: group.memberships.map((item) => item.classId).sort(),
    lessonIds: group.lessons.map((item) => item.id), duplicate };
}

async function audit(operation: string, targetType: "ClassGroup" | "GroupLesson" | "ClassSession", targetId: string) {
  await prisma.systemLog.create({ data: { action: `agent.${operation}`, targetType, targetId,
    detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
}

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
    if (input.operation === "create_class_group") {
      const groupId = stableId(input.requestKey);
      let created = false;
      const existing = await prisma.classGroup.findUnique({ where: { id: groupId }, select: { id: true } });
      if (!existing) {
        try {
          await createClassGroup(input.semesterId, input.group, prisma, groupId);
          created = true;
        } catch (error) {
          const uniqueConflict = error && typeof error === "object" && "code" in error && error.code === "P2002";
          if (!uniqueConflict && !(error instanceof ServiceError && error.status === 409)) throw error;
        }
      }
      const group = await prisma.classGroup.findUnique({ where: { id: groupId }, select: {
        id: true, semesterId: true, name: true, leadClassId: true, updatedAt: true,
        memberships: { select: { classId: true } }, lessons: { select: { id: true } },
      } });
      if (!group) throw new ApiError("班级组名称或成员已被占用", 409, "conflict", false);
      await assertSemesterAvailable(group.semesterId);
      const sameMembers = group.memberships.length === input.group.classIds.length
        && group.memberships.every((item) => input.group.classIds.includes(item.classId));
      if (group.semesterId !== input.semesterId || group.name !== input.group.name
        || group.leadClassId !== input.group.leadClassId || !sameMembers) {
        throw new ApiError("同一创建键已用于其他班级组内容", 409, "conflict", false);
      }
      if (created) await audit(input.operation, "ClassGroup", groupId);
      return completed(input.operation, groupResult(group, !created), ["get_class_group"]);
    }
    if (input.operation === "update_class_group") {
      const group = await updateClassGroup(input.groupId, input.group, prisma, input.expectedUpdatedAt);
      const duplicate = group.duplicate;
      if (!duplicate) await audit(input.operation, "ClassGroup", input.groupId);
      return completed(input.operation, groupResult(group, duplicate), ["get_class_group"]);
    }
    if (input.operation === "delete_empty_class_group") {
      const group = await prisma.classGroup.findUnique({ where: { id: input.groupId }, select: {
        updatedAt: true, _count: { select: { lessons: true } },
      } });
      if (!group) throw new ApiError("班级组不存在", 404, "not_found", false);
      if (group.updatedAt.toISOString() !== input.expectedUpdatedAt) throw new ApiError("班级组资料已变化，请重新读取", 409, "conflict", false);
      if (group._count.lessons > 0) throw new ApiError("班级组已有共同课，不能直接删除", 409, "conflict", false);
      const backup = await createDatabaseBackup({ prefix: "pre-agent-class-group-delete" });
      await verifyDatabaseBackup(backup.backupPath);
      await deleteClassGroup(input.groupId, prisma, input.expectedUpdatedAt);
      await audit(input.operation, "ClassGroup", input.groupId);
      return completed(input.operation, { id: input.groupId, deleted: true }, ["list_class_groups"]);
    }
    if (input.operation === "create_group_lesson") {
      const identity = stableLessonId(input.requestKey, input.groupId, input.lesson);
      const prior = await prisma.groupLesson.findFirst({ where: { id: { startsWith: identity.prefix } }, select: { id: true } });
      if (prior && prior.id !== identity.id) throw new ApiError("同一创建键已用于其他共同课内容", 409, "conflict", false);
      let created = false;
      if (!prior) {
        try {
          await createGroupLesson(input.groupId, input.lesson, prisma, identity.id);
          created = true;
        } catch (error) {
          const uniqueConflict = error && typeof error === "object" && "code" in error && error.code === "P2002";
          if (!uniqueConflict) throw error;
        }
      }
      const lesson = await prisma.groupLesson.findUnique({ where: { id: identity.id }, select: {
        id: true, groupId: true, title: true, sequence: true, revision: true, confirmedAt: true, updatedAt: true,
        group: { select: { semesterId: true } },
      } });
      if (!lesson) throw new ApiError("共同讲次序号已被占用", 409, "conflict", false);
      await assertSemesterAvailable(lesson.group.semesterId);
      const { group, ...resource } = lesson;
      if (created) await audit(input.operation, "GroupLesson", identity.id);
      return completed(input.operation, { ...resource, semesterId: group.semesterId, duplicate: !created }, ["get_group_lesson"]);
    }
    if (input.operation === "update_group_lesson") {
      const lesson = await updateGroupLesson(input.lessonId, input.changes, prisma, input.expectedUpdatedAt);
      const duplicate = lesson.duplicate;
      if (!duplicate) await audit(input.operation, "GroupLesson", input.lessonId);
      return completed(input.operation, { id: lesson.id, groupId: lesson.groupId, title: lesson.title,
        sequence: lesson.sequence, revision: lesson.revision, confirmedAt: lesson.confirmedAt,
        updatedAt: lesson.updatedAt, duplicate }, ["get_group_lesson"]);
    }
    if (input.operation === "confirm_group_lesson") {
      const before = await prisma.groupLesson.findUnique({ where: { id: input.lessonId }, select: {
        materialSnapshot: true, revisions: { orderBy: { revision: "desc" }, take: 1, select: { materialSnapshot: true } },
      } });
      if (!before) throw new ApiError("共同课不存在", 404, "not_found", false);
      const duplicate = before.revisions[0]?.materialSnapshot === before.materialSnapshot;
      const revision = await confirmGroupLesson(input.lessonId, prisma, input.expectedUpdatedAt);
      if (!duplicate) await audit(input.operation, "GroupLesson", input.lessonId);
      return completed(input.operation, { lessonId: input.lessonId, revision: revision.revision,
        confirmedAt: revision.confirmedAt, duplicate }, ["get_group_lesson"]);
    }
    if (input.operation === "reapply_group_lesson_material") {
      const lesson = await reapplyGroupLessonSemesterMaterial(input.lessonId, input.replaceExisting, prisma, input.expectedUpdatedAt);
      if (!lesson.duplicate) await audit(input.operation, "GroupLesson", input.lessonId);
      return completed(input.operation, { id: lesson.id, title: lesson.title, sequence: lesson.sequence,
        revision: lesson.revision, confirmedAt: lesson.confirmedAt, updatedAt: lesson.updatedAt,
        hasUnconfirmedChanges: lesson.hasUnconfirmedChanges, duplicate: lesson.duplicate }, ["get_group_lesson"]);
    }
    if (input.operation === "delete_unconfirmed_group_lesson") {
      const lesson = await prisma.groupLesson.findUnique({ where: { id: input.lessonId }, select: {
        updatedAt: true, groupId: true, _count: { select: { sessionLinks: true, revisions: true } },
        group: { select: { semesterId: true } },
      } });
      if (!lesson) throw new ApiError("共同课不存在", 404, "not_found", false);
      await assertSemesterAvailable(lesson.group.semesterId);
      if (lesson.updatedAt.toISOString() !== input.expectedUpdatedAt) throw new ApiError("共同课草稿已变化，请重新读取", 409, "conflict", false);
      if (lesson._count.sessionLinks > 0 || lesson._count.revisions > 0) {
        throw new ApiError("共同课已关联课次或已有确认修订，不能删除", 409, "conflict", false);
      }
      const backup = await createDatabaseBackup({ prefix: "pre-agent-group-lesson-delete" });
      await verifyDatabaseBackup(backup.backupPath);
      await deleteGroupLesson(input.lessonId, prisma, input.expectedUpdatedAt);
      await audit(input.operation, "GroupLesson", input.lessonId);
      return completed(input.operation, { id: input.lessonId, groupId: lesson.groupId, deleted: true }, ["get_class_group"]);
    }
    if (input.operation === "get_session_group_progress") {
      const resource = await prisma.$transaction(async (tx) => {
        const progress = await getSessionGroupProgress(input.sessionId, tx);
        const link = await tx.groupLessonSession.findUnique({ where: { sessionId: input.sessionId }, select: {
          groupLessonId: true, syncStatus: true, differenceSummary: true, comparable: true, updatedAt: true,
        } });
        return { progress, linkFingerprint: groupLessonLinkFingerprint(input.sessionId, link) };
      });
      return completed(input.operation, resource, ["set_session_group_progress"]);
    }
    if (input.operation === "set_session_group_progress") {
      if (input.groupLessonId === null) {
        const link = await prisma.groupLessonSession.findUnique({ where: { sessionId: input.sessionId }, select: { id: true } });
        if (link) {
          const backup = await createDatabaseBackup({ prefix: "pre-agent-group-progress-unlink" });
          await verifyDatabaseBackup(backup.backupPath);
        }
      }
      const result = await setSessionGroupProgress({ sessionId: input.sessionId, groupLessonId: input.groupLessonId }, prisma, input.expectedLinkFingerprint);
      if (!result.duplicate) await audit(input.operation, "ClassSession", input.sessionId);
      return completed(input.operation, result, ["get_session_group_progress"]);
    }
    if (input.operation === "set_group_lesson_link_details") {
      const link = await linkGroupLessonSession(input.lessonId, input.link, prisma, input.expectedLinkFingerprint);
      if (!link.duplicate) await audit(input.operation, "ClassSession", input.link.sessionId);
      return completed(input.operation, { sessionId: link.sessionId, groupLessonId: link.groupLessonId,
        syncStatus: link.syncStatus, differenceSummary: link.differenceSummary, comparable: link.comparable,
        confirmedAt: link.confirmedAt, updatedAt: link.updatedAt, duplicate: link.duplicate,
        linkFingerprint: groupLessonLinkFingerprint(link.sessionId, link) }, ["get_session_group_progress"]);
    }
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
        lessons: lessons.map(({ _count, ...lesson }) => ({ ...lesson, linkedSessionCount: _count.sessionLinks })) }, ["create_group_lesson", "get_group_lesson"]);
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
      hasUnconfirmedChanges: !revisions[0] || revisions[0].materialSnapshot !== materialSnapshot },
    ["update_group_lesson", "reapply_group_lesson_material", "confirm_group_lesson", "delete_unconfirmed_group_lesson", "get_session"]);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new ApiError("班级组名称或成员已被占用", 409, "conflict", false);
    }
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
