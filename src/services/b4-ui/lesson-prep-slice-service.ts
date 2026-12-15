import { z } from "zod";
import { LessonPlanSchema } from "@/lib/contracts/lesson-plan";
import { prisma } from "@/lib/prisma";
import type { B4QueryAuthorization } from "@/services/b4-ui/report-query-registry";
import { getLessonContext } from "@/services/lesson-context-service";
import {
  exportLesson,
  planLesson,
  verifyPinnedLessonActivities,
} from "@/services/lesson-plan-service";
import { resolveReportSelectionSnapshot } from "@/services/question-matrix-service";
import { ServiceError } from "@/services/service-error";

const nonEmpty = z.string().trim().min(1).max(200);
const tagList = z.array(z.string().trim().min(1).max(120)).max(50);

export const b4LessonPrepPreviewInputSchema = z.strictObject({
  targetSessionId: nonEmpty,
  selectionSnapshotId: nonEmpty.optional(),
  semesterGoal: z.string().trim().min(1).max(500).default("本节课堂精准训练与前置巩固"),
  focusTags: tagList.min(1).default(["综合训练"]),
  lessonMode: z.enum(["sync", "preview"]).default("sync"),
  coveredPrerequisites: tagList.optional(),
  excludedKnowledgeTags: tagList.default([]),
  minutes: z.int().min(5).max(240).default(120),
  walkMinutes: z.int().min(0).max(240).default(20),
  carryMinutes: z.int().min(0).max(240).default(0),
  targetCount: z.int().min(1).max(30).default(5),
  excludeSeen: z.boolean().optional(),
  edits: LessonPlanSchema.shape.edits,
});

export type B4LessonPrepPreviewInput = z.output<typeof b4LessonPrepPreviewInputSchema>;

export async function listB4LessonPrepSources(
  semesterId: string,
  classId: string | undefined,
  authorization: B4QueryAuthorization,
) {
  const cleanSemesterId = nonEmpty.parse(semesterId);
  const requestedClasses = classId
    ? authorization.classIds.filter((c) => c === classId)
    : authorization.classIds;
  const classes = await prisma.class.findMany({
    where: { id: { in: requestedClasses }, semesterId: cleanSemesterId, deletedAt: null, semester: { deletedAt: null } },
    select: { id: true },
  });
  const allowedClasses = classes.map((c) => c.id);
  if (!allowedClasses.length) {
    return { sessions: [], selectionSnapshots: [] };
  }

  const [sessions, rawSnapshots] = await Promise.all([
    prisma.classSession.findMany({
      where: {
        semesterId: cleanSemesterId,
        classId: { in: allowedClasses },
        semester: { deletedAt: null },
        class: { deletedAt: null },
      },
      orderBy: [{ date: "desc" }, { code: "desc" }],
      take: 30,
      select: {
        id: true,
        code: true,
        date: true,
        type: true,
        classId: true,
        displayLabel: true,
      },
    }),
    prisma.reportSelectionSnapshot.findMany({
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        reportKind: true,
        denominatorMode: true,
        filtersJson: true,
        selectedIdsJson: true,
        createdAt: true,
      },
    }),
  ]);

  const allowed = new Set(authorization.studentIds);
  const selectionSnapshots = [];
  for (const snap of rawSnapshots) {
    try {
      const filters = JSON.parse(snap.filtersJson) as { classIds?: string[] };
      const selected = JSON.parse(snap.selectedIdsJson) as { questionIds?: string[]; studentIds?: string[] };
      if (!Array.isArray(filters.classIds) || !filters.classIds.some((id) => allowedClasses.includes(id))) continue;
      if (!Array.isArray(selected.studentIds) || !selected.studentIds.some((id) => allowed.has(id))) continue;
      const resolved = await resolveReportSelectionSnapshot(snap.id, {
        authorizedClassIds: allowedClasses,
        authorizedStudentIds: authorization.studentIds,
      });
      selectionSnapshots.push({
        id: snap.id,
        reportKind: snap.reportKind,
        denominatorMode: snap.denominatorMode,
        questionCount: resolved.selectedQuestionIds.length,
        studentCount: resolved.selectedStudentIds.length,
        createdAt: snap.createdAt.toISOString(),
      });
    } catch {
      // Stale, malformed or unauthorized snapshots are not selectable.
    }
  }

  return { sessions, selectionSnapshots };
}

export async function previewB4LessonPrepSlice(rawInput: unknown, authorization: B4QueryAuthorization) {
  const input = b4LessonPrepPreviewInputSchema.parse(rawInput);

  const session = await prisma.classSession.findFirst({
    where: {
      id: input.targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { id: true, code: true, date: true, classId: true, semesterId: true },
  });
  if (!session?.classId) {
    throw new ServiceError("目标班级课次不存在或已归档", 404);
  }
  if (!authorization.classIds.includes(session.classId)) {
    throw new ServiceError("无权预览该班级课次的备课方案", 403);
  }

  if (input.walkMinutes + input.carryMinutes > input.minutes)
    throw new ServiceError("巡堂与遗留时间不能超过总课时", 400);
  // Existing lesson services are teacher-facing, not a restricted-principal API.
  // Fail closed when the caller cannot cover the target class's active roster.
  const roster = await prisma.studentClassEnrollment.findMany({
    where: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" },
    select: { studentId: true }, orderBy: { studentId: "asc" },
  });
  const allowed = new Set(authorization.studentIds);
  const studentIds = roster.map((r) => r.studentId);
  if (studentIds.some((id) => !allowed.has(id)))
    throw new ServiceError("当前备课入口需要目标班级完整在读名单权限", 403);

  const existingSaved = await prisma.agentCheckpoint.findFirst({
    where: { jobId: `lesson:${input.targetSessionId}` },
    orderBy: { revision: "desc" },
    select: { revision: true },
  });
  // Keep saved lessons bound to their original brief and exact revision.
  const saved = existingSaved ? await planLesson({
    operation: "plan_lesson", action: "read", targetSessionId: input.targetSessionId,
    revision: existingSaved.revision,
  }) : null;
  if (saved && (saved.lesson.studentIds.some((id) => !allowed.has(id)) ||
      saved.lesson.brief.studentIds?.some((id) => !allowed.has(id))))
    throw new ServiceError("已保存教案包含未授权学生", 403);
  const savedBrief = saved?.lesson.brief;
  if (savedBrief) {
    const raw = rawInput as Record<string, unknown>;
    const keys = ["semesterGoal", "focusTags", "lessonMode", "coveredPrerequisites", "excludedKnowledgeTags", "targetCount", "excludeSeen"] as const;
    if ((input.selectionSnapshotId ?? null) !== (savedBrief.selectionSnapshotId ?? null) ||
        keys.some((key) => Object.hasOwn(raw, key) && JSON.stringify(input[key]) !== JSON.stringify(savedBrief[key])))
      throw new ServiceError("已保存教案的备课条件不可被预览覆盖，请沿用原选区与模式或通过原教案流程调整", 409);
  }

  let selectionSummary: {
    selectionId: string;
    selectedQuestionCount: number;
    selectedStudentCount: number;
    restrictedByAuthorization: boolean;
    dataChangedSinceSnapshot: boolean;
  } | null = null;

  if (input.selectionSnapshotId) {
    const resolved = await resolveReportSelectionSnapshot(input.selectionSnapshotId, {
      authorizedClassIds: [session.classId],
      authorizedStudentIds: savedBrief?.studentIds ?? studentIds,
    });
    if (
      resolved.filters.classIds.length > 0 &&
      !resolved.filters.classIds.includes(session.classId)
    ) {
      throw new ServiceError("选区班级与目标课次班级不一致", 403);
    }
    selectionSummary = {
      selectionId: resolved.selectionId,
      selectedQuestionCount: resolved.selectedQuestionIds.length,
      selectedStudentCount: resolved.selectedStudentIds.length,
      restrictedByAuthorization: resolved.restrictedByAuthorization,
      dataChangedSinceSnapshot: resolved.dataChangedSinceSnapshot,
    };
  }

  const context = await getLessonContext({
      operation: "get_lesson_context",
      targetSessionId: input.targetSessionId,
      studentIds: savedBrief?.studentIds ?? studentIds,
      ...(input.selectionSnapshotId ? { selectionSnapshotId: input.selectionSnapshotId } : {}),
      ...(savedBrief?.responseId ? { responseId: savedBrief.responseId } : {}),
      semesterGoal: savedBrief?.semesterGoal ?? input.semesterGoal,
      focusTags: savedBrief?.focusTags ?? input.focusTags,
      lessonMode: savedBrief?.lessonMode ?? input.lessonMode,
      ...(savedBrief ? {
        ...(savedBrief.coveredPrerequisites ? { coveredPrerequisites: savedBrief.coveredPrerequisites } : {}),
        ...(savedBrief.progressByStudent ? { progressByStudent: savedBrief.progressByStudent } : {}),
        subject: savedBrief.subject,
      } : input.coveredPrerequisites ? { coveredPrerequisites: input.coveredPrerequisites } : {}),
    });

  const effectiveTags =
    input.focusTags.length === 1 &&
    input.focusTags[0] === "综合训练" &&
    context.candidateTags.length > 0
      ? context.candidateTags
      : input.focusTags;

  const preview = await planLesson(
    LessonPlanSchema.parse({
      operation: "plan_lesson",
      action: "preview",
      revision: existingSaved?.revision ?? 0,
      targetSessionId: input.targetSessionId,
      minutes: input.minutes,
      walkMinutes: input.walkMinutes,
      carryMinutes: input.carryMinutes,
      ...(input.edits ? { edits: input.edits } : {}),
      ...(!savedBrief ? { brief: {
              studentIds,
              semesterGoal: input.semesterGoal,
              focusTags: effectiveTags,
              lessonMode: input.lessonMode,
              ...(input.coveredPrerequisites
                ? { coveredPrerequisites: input.coveredPrerequisites }
                : {}),
              excludedKnowledgeTags: input.excludedKnowledgeTags,
              targetCount: input.targetCount,
              minutes: input.minutes,
              excludeSeen: input.excludeSeen ?? (input.selectionSnapshotId ? false : true),
              ...(input.selectionSnapshotId ? { selectionSnapshotId: input.selectionSnapshotId } : {}),
      } } : {}),
    }),
  );

  if (!("deliverable" in preview)) {
    throw new ServiceError("备课预览返回结构异常", 500);
  }

  return {
    targetSessionId: session.id,
    sessionCode: session.code,
    sessionDate: session.date,
    classId: session.classId,
    readOnlyPreview: true as const,
    requiresTeacherApprovalForSave: true as const,
    hasExistingSavedRevision: Boolean(existingSaved),
    selectionSummary,
    contextSummary: {
      participantCount: context.participants.length,
      candidateTags: context.candidateTags,
      issues: context.issues,
    },
    preview,
  };
}

export type LessonPrepActor = {
  role: "teacher" | "agent";
  actorId: string;
};

const saveLessonSliceSchema = b4LessonPrepPreviewInputSchema.extend({
  expectedRevision: z.int().nonnegative(),
  requestKey: z.string().trim().min(1),
});

export async function saveB4LessonPlan(
  rawInput: unknown,
  authorization: B4QueryAuthorization,
  actor: LessonPrepActor,
) {
  if (actor.role !== "teacher") {
    throw new ServiceError("仅教师本人可保存或锁定正式教案修订", 403);
  }
  const input = saveLessonSliceSchema.parse(rawInput);
  const session = await prisma.classSession.findFirst({
    where: {
      id: input.targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { id: true, code: true, date: true, classId: true, semesterId: true },
  });
  if (!session?.classId) {
    throw new ServiceError("目标课次不存在或所属班级不可用", 404);
  }
  if (!authorization.classIds.includes(session.classId)) {
    throw new ServiceError("无权保存目标班级的教案", 403);
  }
  const activeRoster = await prisma.studentClassEnrollment.findMany({
    where: {
      semesterId: session.semesterId,
      classId: session.classId,
      rosterStatus: "ACTIVE",
    },
    select: { studentId: true },
  });
  const studentIds = activeRoster.map((r) => r.studentId);
  if (studentIds.length === 0 || studentIds.some((id) => !authorization.studentIds.includes(id))) {
    throw new ServiceError("目标班级名单未完整授权，拒绝保存教案", 403);
  }

  const existingSaved = await prisma.agentCheckpoint.findFirst({
    where: { jobId: `lesson:${session.id}` },
    orderBy: { revision: "desc" },
    select: { revision: true, snapshot: true },
  });
  const savedRevision = existingSaved?.revision ?? 0;
  if (input.expectedRevision !== savedRevision) {
    throw new ServiceError(
      `教案修订版本已变化（期望 r${input.expectedRevision}，当前 r${savedRevision}），请刷新后再保存`,
      409,
    );
  }
  const savedBrief = existingSaved ? JSON.parse(existingSaved.snapshot)?.lesson?.brief : undefined;

  const saved = await planLesson(
    LessonPlanSchema.parse({
      operation: "plan_lesson",
      action: "save",
      revision: savedRevision,
      requestKey: input.requestKey,
      targetSessionId: session.id,
      minutes: input.minutes,
      walkMinutes: input.walkMinutes,
      carryMinutes: input.carryMinutes,
      ...(input.edits ? { edits: input.edits } : {}),
      ...(!savedBrief
        ? {
            brief: {
              studentIds,
              semesterGoal: input.semesterGoal,
              focusTags: input.focusTags,
              lessonMode: input.lessonMode,
              ...(input.coveredPrerequisites
                ? { coveredPrerequisites: input.coveredPrerequisites }
                : {}),
              excludedKnowledgeTags: input.excludedKnowledgeTags,
              targetCount: input.targetCount,
              minutes: input.minutes,
              excludeSeen: input.excludeSeen ?? (input.selectionSnapshotId ? false : true),
              ...(input.selectionSnapshotId ? { selectionSnapshotId: input.selectionSnapshotId } : {}),
            },
          }
        : {}),
    }),
  );

  return {
    targetSessionId: session.id,
    saved,
  };
}

export async function verifyB4LessonPlanVersion(
  input: { targetSessionId: string; revision?: number },
  authorization: B4QueryAuthorization,
) {
  const session = await prisma.classSession.findFirst({
    where: {
      id: input.targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { id: true, classId: true, code: true, date: true },
  });
  if (!session?.classId || !authorization.classIds.includes(session.classId)) {
    throw new ServiceError("无权核验目标课次教案", 403);
  }
  const readResult = await planLesson({
    operation: "plan_lesson",
    action: "read",
    targetSessionId: session.id,
    revision: input.revision,
  });
  const pinnedCheck = await verifyPinnedLessonActivities(
    readResult.lesson.activities,
    readResult.lesson.brief,
  );
  return {
    targetSessionId: session.id,
    sessionCode: session.code,
    sessionDate: session.date,
    revision: readResult.revision,
    lesson: readResult.lesson,
    deliverable: pinnedCheck.slotConflicts.length === 0,
    slotConflicts: pinnedCheck.slotConflicts,
  };
}

export async function exportB4LessonDocument(
  input: { targetSessionId: string; mode: "student" | "teacher"; revision?: number },
  authorization: B4QueryAuthorization,
  actor: LessonPrepActor,
) {
  if (actor.role !== "teacher") {
    throw new ServiceError("仅教师可导出课堂打印件", 403);
  }
  const session = await prisma.classSession.findFirst({
    where: {
      id: input.targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { id: true, code: true, classId: true },
  });
  if (!session?.classId || !authorization.classIds.includes(session.classId)) {
    throw new ServiceError("无权导出目标班级教案", 403);
  }
  const buffer = await exportLesson(session.id, input.mode, input.revision);
  return {
    buffer,
    fileName: `lesson-${session.code}-${input.mode}${input.revision ? `-r${input.revision}` : ""}.docx`,
  };
}
