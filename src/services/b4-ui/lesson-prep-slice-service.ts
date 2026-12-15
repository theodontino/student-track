import { z } from "zod";
import { LessonPlanSchema } from "@/lib/contracts/lesson-plan";
import { prisma } from "@/lib/prisma";
import type { B4QueryAuthorization } from "@/services/b4-ui/report-query-registry";
import { getLessonContext } from "@/services/lesson-context-service";
import { planLesson } from "@/services/lesson-plan-service";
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
  const allowedClasses = classId
    ? authorization.classIds.filter((c) => c === classId)
    : authorization.classIds;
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

  const classSet = new Set(allowedClasses);
  const selectionSnapshots = rawSnapshots.flatMap((snap) => {
    try {
      const filters = JSON.parse(snap.filtersJson) as { classIds?: string[] };
      const selected = JSON.parse(snap.selectedIdsJson) as { questionIds?: string[]; studentIds?: string[] };
      const snapClasses = Array.isArray(filters.classIds) ? filters.classIds : [];
      if (snapClasses.length > 0 && !snapClasses.some((c) => classSet.has(c))) {
        return [];
      }
      return [
        {
          id: snap.id,
          reportKind: snap.reportKind,
          denominatorMode: snap.denominatorMode,
          questionCount: Array.isArray(selected.questionIds) ? selected.questionIds.length : 0,
          studentCount: Array.isArray(selected.studentIds) ? selected.studentIds.length : 0,
          createdAt: snap.createdAt.toISOString(),
        },
      ];
    } catch {
      return [];
    }
  });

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

  let selectionSummary: {
    selectionId: string;
    selectedQuestionCount: number;
    selectedStudentCount: number;
    restrictedByAuthorization: boolean;
    dataChangedSinceSnapshot: boolean;
  } | null = null;

  if (input.selectionSnapshotId) {
    const resolved = await resolveReportSelectionSnapshot(input.selectionSnapshotId, {
      authorizedClassIds: authorization.classIds,
      authorizedStudentIds: authorization.studentIds,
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

  const [context, existingSaved] = await Promise.all([
    getLessonContext({
      operation: "get_lesson_context",
      targetSessionId: input.targetSessionId,
      ...(input.selectionSnapshotId ? { selectionSnapshotId: input.selectionSnapshotId } : {}),
      semesterGoal: input.semesterGoal,
      focusTags: input.focusTags,
      lessonMode: input.lessonMode,
      ...(input.coveredPrerequisites ? { coveredPrerequisites: input.coveredPrerequisites } : {}),
    }),
    prisma.agentCheckpoint.findFirst({
      where: { jobId: `lesson:${input.targetSessionId}` },
      select: { revision: true },
    }),
  ]);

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
      targetSessionId: input.targetSessionId,
      minutes: input.minutes,
      walkMinutes: input.walkMinutes,
      carryMinutes: input.carryMinutes,
      ...(input.edits ? { edits: input.edits } : {}),
      ...(!existingSaved
        ? {
            brief: {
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
            },
          }
        : {}),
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
