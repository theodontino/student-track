import type { PrismaClient } from "@/generated/prisma/client";
import {
  feedbackGenerationApproachLabel,
  normalizeStoredFeedbackGenerationApproach
} from "@/lib/feedback-generation-approach";
import { feedbackPlanActionBucket } from "@/lib/feedback-plan-summary";
import { prisma } from "@/lib/prisma";
import {
  assertFeedbackPlanAvailable
} from "@/services/academic-scope-recycle-service";
import { validateFeedbackPlanAttachments } from "@/services/feedback-attachment-service";
import { FeedbackPlanDb, generationProgress, isHistoricalStudentPlan, parseStudentContext } from "@/services/feedback-plan/model";
import { isRegularSession } from "@/lib/session-semantics";
import { ApiError } from "@/lib/api-errors";

export async function getFeedbackPlan(id: string, db: FeedbackPlanDb = prisma) {
  const plan = await db.feedbackPlan.findUnique({
    where: { id },
    include: {
      items: { include: { student: { include: { communicationPreference: true, communicationPreferenceCandidates: { where: { status: "pending" }, orderBy: { createdAt: "desc" }, take: 1 } } }, tasks: true, attachments: true, selectedGeneration: true } },
      tasks: true,
      attachments: true,
      exportRuns: { orderBy: { createdAt: "desc" } },
      session: { select: { id: true, code: true, date: true, semesterNumber: true } },
      rangeStartSession: { select: { id: true, code: true, date: true, semesterNumber: true } },
      rangeEndSession: { select: { id: true, code: true, date: true, semesterNumber: true } },
      class: { select: { id: true, code: true, name: true } },
      semester: { select: { id: true, name: true } },
    },
  });
  if (!plan) return null;
  await assertFeedbackPlanAvailable(id, db);
  const checked = await validateFeedbackPlanAttachments(id, db, { persist: !isHistoricalStudentPlan(plan) });
  if (isHistoricalStudentPlan(plan)) {
    for (const attachment of [...plan.attachments, ...plan.items.flatMap((item) => item.attachments)]) attachment.status = checked.find((entry) => entry.id === attachment.id)?.status ?? attachment.status;
    return plan;
  }
  if (checked.some((entry) => plan.attachments.some((attachment) => attachment.id === entry.id && attachment.status !== entry.status))) {
    return db.feedbackPlan.findUnique({
      where: { id },
      include: { items: { include: { student: { include: { communicationPreference: true, communicationPreferenceCandidates: { where: { status: "pending" }, orderBy: { createdAt: "desc" }, take: 1 } } }, tasks: true, attachments: true, selectedGeneration: true } }, tasks: true, attachments: true, exportRuns: { orderBy: { createdAt: "desc" } }, session: { select: { id: true, code: true, date: true, semesterNumber: true } }, rangeStartSession: { select: { id: true, code: true, date: true, semesterNumber: true } }, rangeEndSession: { select: { id: true, code: true, date: true, semesterNumber: true } }, class: { select: { id: true, code: true, name: true } }, semester: { select: { id: true, name: true } } },
    });
  }
  return plan;
}

export async function listFeedbackPlans(input: {
  classId?: string;
  semesterId?: string;
  sessionId?: string;
  studentId?: string;
  date?: string;
  status?: string;
  archived?: boolean;
  type?: string;
  limit?: number;
  cursor?: string;
}, db: PrismaClient = prisma) {
  if (input.sessionId) {
    const target = await db.classSession.findUnique({ where: { id: input.sessionId }, select: { type: true } })
      ?? await db.classSession.findUnique({ where: { code: input.sessionId }, select: { type: true } });
    if (target && !isRegularSession(target)) throw new ApiError("检查点课次不能作为反馈目标", 400, "invalid_request", false);
  }
  const recycledClassIds = (await db.class.findMany({ where: { deletedAt: { not: null } }, select: { id: true } })).map((entry) => entry.id);
  const dateSessionIds = input.date ? (await db.classSession.findMany({ where: { date: input.date, type: "REGULAR" }, select: { id: true } })).map((session) => session.id) : [];
  const relationFilters = [
    { OR: [{ class: { deletedAt: null } }, { structureVersion: 2, classId: null, items: { none: { classId: { in: recycledClassIds } } } }] },
    ...(input.classId ? [{ OR: [{ classId: input.classId }, { items: { some: { classId: input.classId } } }] }] : []),
    ...(input.sessionId ? [{ OR: [
      { items: { some: { sessionId: input.sessionId } } },
      { type: { in: ["stage_trend", "course_end"] }, rangeEndSessionId: input.sessionId },
      { type: { notIn: ["stage_trend", "course_end"] }, sessionId: input.sessionId },
    ] }] : []),
    ...(input.date ? [{ OR: [
      { items: { some: { sessionId: { in: dateSessionIds } } } },
      { type: { in: ["stage_trend", "course_end"] }, rangeEndSession: { is: { date: input.date } } },
      { type: { notIn: ["stage_trend", "course_end"] }, session: { is: { date: input.date } } },
    ] }] : []),
  ];
  const plans = await db.feedbackPlan.findMany({
    where: {
      semester: { deletedAt: null },
      OR: [
        { batchId: null },
        { batch: { is: { plans: { none: { class: { deletedAt: { not: null } } } } } } },
      ],
      ...(input.semesterId ? { semesterId: input.semesterId } : {}),
      ...(input.studentId ? { items: { some: { studentId: input.studentId } } } : {}),
      ...(relationFilters.length ? { AND: relationFilters } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.archived === true ? { archivedAt: { not: null } } : input.archived === false ? { archivedAt: null } : {}),
      ...(input.type ? { type: input.type } : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    ...(input.limit ? { take: input.limit } : {}),
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    include: {
      session: { select: { id: true, code: true, date: true, semesterNumber: true } },
      rangeEndSession: { select: { id: true, code: true, date: true, semesterNumber: true } },
      class: { select: { id: true, code: true, name: true } },
      semester: { select: { id: true, name: true } },
      items: { select: { id: true, studentId: true, classId: true, sessionId: true, contextSnapshot: true, status: true, finalTextHash: true, updatedAt: true, student: { select: { id: true, name: true, studentId: true } } } },
    },
  });
  return plans.map((plan) => ({
    ...plan,
    generationApproach: normalizeStoredFeedbackGenerationApproach(plan.generationApproach) === "legacy"
      ? null
      : normalizeStoredFeedbackGenerationApproach(plan.generationApproach),
    generationApproachLabel: feedbackGenerationApproachLabel(plan.generationApproach),
    legacyReadonly: isHistoricalStudentPlan(plan) || plan.generationApproach === "legacy",
    itemStatusCounts: generationProgress(plan.items),
    actionBucket: feedbackPlanActionBucket(plan.status, generationProgress(plan.items)),
    scopes: [...new Map(plan.items.flatMap((item) => { const context = parseStudentContext(item.contextSnapshot); return context ? [[context.class.id, context] as const] : []; })).values()],
    studentSummaries: plan.items.filter((item) => item.student).map((item) => ({ id: item.student!.id, name: item.student!.name, studentId: item.student!.studentId })),
  }));
}

export async function storedFeedbackPlanDraft(id: string, db: FeedbackPlanDb) {
  await assertFeedbackPlanAvailable(id, db);
  return db.feedbackPlan.findUnique({
    where: { id },
    select: {
      id: true,
      structureVersion: true,
      displayName: true,
      basedOnPlanId: true,
      type: true,
      outputRequirement: true,
      status: true,
      semesterId: true,
      classId: true,
      sessionId: true,
      rangeStartSessionId: true,
      rangeEndSessionId: true,
      inputFingerprint: true,
      inputSnapshot: true,
      generationMode: true,
      generationApproach: true,
      generationStartedAt: true,
      generationCompletedAt: true,
      planRevision: true,
      archivedAt: true,
      createdAt: true,
      batchId: true,
      batch: { select: { status: true, archivedAt: true } },
      session: { select: { code: true, date: true } },
      rangeEndSession: { select: { date: true } },
      items: {
        select: {
          id: true,
          studentId: true,
          status: true,
          classId: true,
          sessionId: true,
          contextSnapshot: true,
          evidenceSnapshot: true,
          generationConfigSnapshot: true,
          finalText: true,
          selectedGenerationId: true,
          approvedAt: true,
          exportedAt: true,
          student: {
            select: {
              name: true,
              studentId: true,
              communicationPreference: { select: { preferenceSnapshot: true } },
            },
          },
        },
      },
    },
  });
}
