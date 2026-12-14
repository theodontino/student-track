import { ApiError } from "@/lib/api-errors";
import { LessonFeedbackMaterialSchema } from "@/lib/contracts/feedback";
import { normalizeStoredFeedbackGenerationApproach } from "@/lib/feedback-generation-approach";
import type { LessonFeedbackMaterial } from "@/lib/feedback-materials";
import { CommunicationPreferenceSchema, FeedbackPlanInputSnapshotSchema } from "@/lib/feedback-plan";
import { prisma } from "@/lib/prisma";
import { isRegularSession } from "@/lib/session-semantics";
import { assertFeedbackPlanAvailable } from "@/services/academic-scope-recycle-service";
import { isExplicitNoneMaterialSnapshot } from "@/services/common-material-service";
import { getFeedbackIntakeRun, type FeedbackIntakeRunView } from "@/services/feedback-intake-service";
import { sha256 } from "@/services/feedback-plan-audit";
import { actualLessonBackground, defaultLessonMaterial, lessonMaterialBackground } from "@/services/feedback-plan/evidence";
import { effectiveFeedbackPlanConfig, generationProgress, isHistoricalStudentPlan, parseJson, parseStudentContext } from "@/services/feedback-plan/model";
import { createStudentFeedbackPlan } from "@/services/feedback-plan/student-plan";
import { toFeedbackPlanItemView } from "@/services/feedback-plan/view";

function resolveConfirmedMaterial(session: {
  code: string;
  commonMaterialSnapshot: string | null;
  commonMaterialConfirmedAt: Date | null;
  groupLessonSession: { groupLesson: { revisions: Array<{ materialSnapshot: string }> } } | null;
}): LessonFeedbackMaterial {
  if (isExplicitNoneMaterialSnapshot(session.commonMaterialSnapshot)) return defaultLessonMaterial();
  const raw = session.groupLessonSession?.groupLesson.revisions[0]?.materialSnapshot
    ?? (session.commonMaterialConfirmedAt ? session.commonMaterialSnapshot : null);
  if (!raw) return defaultLessonMaterial();
  const parsed = LessonFeedbackMaterialSchema.safeParse(parseJson(raw, null));
  return parsed.success ? { ...parsed.data, sessionCode: session.code } : defaultLessonMaterial();
}

export async function createAgentMultiSessionFeedbackPlan(input: {
  runIds: string[];
  requestKey: string;
  displayName?: string;
  type: "class_update" | "event_micro" | "stage_trend" | "course_end";
  outputRequirement: string;
  generationApproach: "restricted" | "free";
}): Promise<{ blocked: true; runs: FeedbackIntakeRunView[] } | { blocked: false; planId: string; duplicate: boolean }> {
  if (input.type === "class_update" || input.type === "course_end") {
    throw new ApiError("多课次学生反馈计划仅支持事件微反馈或阶段趋势类型", 400, "invalid_request", false);
  }
  const uniqueRunIds = [...new Set(input.runIds)];
  if (uniqueRunIds.length !== input.runIds.length) throw new ApiError("runIds 不能包含重复的材料运行", 400, "invalid_request", false);
  const runs = await Promise.all(uniqueRunIds.map(async (runId) => {
    const run = await getFeedbackIntakeRun(runId);
    if (!run) throw new ApiError(`反馈材料运行不存在：${runId}`, 404, "not_found", false);
    return run;
  }));
  const unready = runs.filter((run) => {
    const scope = run.appliedSummary.scopeConfirmation as { studentIds?: string[] } | undefined;
    return run.status !== "applied" || !scope?.studentIds?.length;
  });
  if (unready.length) return { blocked: true, runs: unready };
  const sessions = await prisma.classSession.findMany({
    where: { code: { in: runs.map((run) => run.sessionCode) } },
    select: {
      id: true, code: true, semesterId: true, classId: true, type: true,
      commonMaterialSnapshot: true, commonMaterialConfirmedAt: true,
      groupLessonSession: { select: { groupLesson: { select: { revisions: { orderBy: { revision: "desc" }, take: 1, select: { materialSnapshot: true } } } } } },
    },
  });
  const byCode = new Map(sessions.map((session) => [session.code, session]));
  const semesterIds = new Set<string>();
  const seenSessionIds = new Set<string>();
  const seenClassIds = new Set<string>();
  const seenStudentIds = new Set<string>();
  const scopes = runs.map((run) => {
    const session = byCode.get(run.sessionCode);
    if (!session?.classId) throw new ApiError(`课次不存在或未绑定班级：${run.sessionCode}`, 404, "not_found", false);
    if (!isRegularSession(session)) throw new ApiError("检查点课次不能用于反馈", 400, "invalid_request", false);
    if (seenSessionIds.has(session.id)) throw new ApiError("同一课次不能在一次多课次计划中重复使用", 400, "invalid_request", false);
    if (seenClassIds.has(session.classId)) throw new ApiError("同一班级不能在一次多课次计划中重复选择课次", 400, "invalid_request", false);
    seenSessionIds.add(session.id);
    seenClassIds.add(session.classId);
    semesterIds.add(session.semesterId);
    const scope = run.appliedSummary.scopeConfirmation as { studentIds: string[] };
    for (const studentId of scope.studentIds) {
      if (seenStudentIds.has(studentId)) throw new ApiError("多课次学生反馈计划不能包含重复学生", 409, "conflict", false);
      seenStudentIds.add(studentId);
    }
    return {
      classId: session.classId, intakeRunId: run.id, sessionId: session.id,
      studentIds: scope.studentIds, lessonMaterial: resolveConfirmedMaterial(session),
    };
  });
  if (semesterIds.size !== 1) throw new ApiError("多课次反馈计划必须属于同一个学期", 400, "invalid_request", false);
  const semesterId = [...semesterIds][0]!;
  const candidates = await prisma.feedbackPlan.findMany({
    where: { semesterId, structureVersion: 2, archivedAt: null },
    select: { id: true, inputSnapshot: true },
  });
  const duplicate = candidates.some((plan) => parseJson<{ draftRequestKey?: string }>(plan.inputSnapshot, {}).draftRequestKey === input.requestKey);
  const created = await createStudentFeedbackPlan({
    requestKey: input.requestKey, displayName: input.displayName, semesterId, type: input.type,
    outputRequirement: input.outputRequirement, generationApproach: input.generationApproach, scopes,
  });
  return { blocked: false, planId: created.id, duplicate };
}

function normalizeMaterialForKey(material: LessonFeedbackMaterial | undefined) {
  if (!material) return { key: "none", value: null };
  const { sessionCode: _sessionCode, ...rest } = material;
  void _sessionCode;
  const hasContent = Boolean(
    rest.lessonTitle || rest.lessonSummary || rest.classroomContent.length || rest.classroomFocus.length
    || rest.classroomExplanation.length || rest.homework.length || rest.assessmentFocus.length
    || rest.correctionAdvice.length || rest.otherNotes.length || rest.perfectPrivateTemplate
    || rest.errorPrivateTemplate || rest.lessonSummaryStatus,
  );
  if (!hasContent) return { key: "none", value: null };
  return { key: `mat_${sha256(JSON.stringify(rest)).slice(0, 12)}`, value: rest };
}

export async function getAgentFeedbackItems(input: {
  planId: string;
  itemIds?: string[];
  statuses?: string[];
  includeFinalText?: boolean;
}) {
  await assertFeedbackPlanAvailable(input.planId);
  const plan = await prisma.feedbackPlan.findUnique({
    where: { id: input.planId },
    include: {
      items: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          recordingReviews: { select: { recordingId: true, itemRevision: true, recordingUpdatedAt: true } },
          student: { select: { id: true, name: true, studentId: true, communicationPreference: { select: { preferenceSnapshot: true } } } },
          tasks: { select: { id: true, action: true, status: true, dueType: true, dueDate: true, dueSessionId: true } },
        },
      },
    },
  });
  if (!plan) throw new ApiError("反馈计划不存在", 404, "not_found", false);
  const byId = new Set(plan.items.map((item) => item.id));
  if (input.itemIds?.some((itemId) => !byId.has(itemId))) throw new ApiError("请求包含不属于该反馈计划的条目", 404, "not_found", false);
  const itemFilter = input.itemIds ? new Set(input.itemIds) : null;
  const statusFilter = input.statuses ? new Set(input.statuses) : null;
  const planSnapshot = FeedbackPlanInputSnapshotSchema.safeParse(parseJson(plan.inputSnapshot, null));
  const planWritable = !plan.archivedAt && !isHistoricalStudentPlan(plan)
    && normalizeStoredFeedbackGenerationApproach(plan.generationApproach) !== "legacy";
  const materialsByKey: Record<string, Omit<LessonFeedbackMaterial, "sessionCode">> = {};
  const sessionsById: Record<string, unknown> = {};
  const selected = plan.items.filter((item) => (!itemFilter || itemFilter.has(item.id)) && (!statusFilter || statusFilter.has(item.status)));
  const sessionIds = selected.map(item => parseStudentContext(item.contextSnapshot)?.session?.id ?? item.sessionId)
    .filter((id): id is string => Boolean(id));
  const additions = sessionIds.length ? await prisma.sessionRecording.findMany({
    where: {
      sessionId: { in: sessionIds },
      status: { not: "receiving" },
      OR: [
        { createdAt: { gt: plan.createdAt } },
        { updatedAt: { gt: plan.createdAt } },
        { completedAt: { gt: plan.createdAt } },
      ],
    },
    select: { sessionId: true, id: true, revision: true, status: true, createdAt: true, updatedAt: true, completedAt: true },
  }) : [];
  const items = selected.map((item) => {
    const context = parseStudentContext(item.contextSnapshot);
    const lessonMaterial = context?.lessonMaterial ?? (planSnapshot.success ? planSnapshot.data.lessonMaterial : undefined);
    const normalized = normalizeMaterialForKey(lessonMaterial);
    if (normalized.value && !materialsByKey[normalized.key]) materialsByKey[normalized.key] = normalized.value;
    const sessionKey = context?.session?.id ?? item.sessionId ?? "plan_default";
    if (!sessionsById[sessionKey]) {
      sessionsById[sessionKey] = {
        class: context?.class ?? null,
        session: context?.session ?? null,
        rangeStartSessionId: context?.rangeStartSessionId ?? plan.rangeStartSessionId,
        rangeEndSessionId: context?.rangeEndSessionId ?? plan.rangeEndSessionId,
        materialKey: normalized.key,
        addedRecordings: additions
          .filter((r) => r.sessionId === sessionKey)
          .map(({ sessionId, id, revision, status, updatedAt }) => ({ sessionId, id, revision, status, updatedAt })),
        transcriptFacts: context?.transcriptFacts ?? null,
      };
    }
    const pendingRecordingIds = additions.filter((r) => {
      if (r.sessionId !== sessionKey) return false;
      const latestReview = item.recordingReviews
        .filter((review) => review.recordingId === r.id)
        .sort((a, b) => b.recordingUpdatedAt.getTime() - a.recordingUpdatedAt.getTime())[0];
      if (!latestReview) {
        return r.createdAt > plan.createdAt
          || r.updatedAt > plan.createdAt
          || Boolean(r.completedAt && r.completedAt > plan.createdAt)
          || r.updatedAt > item.updatedAt;
      }
      return r.updatedAt.getTime() > latestReview.recordingUpdatedAt.getTime()
        || latestReview.itemRevision !== item.itemRevision;
    }).map((r) => r.id);
    const view = toFeedbackPlanItemView(item, plan.type);
    const effectiveConfig = effectiveFeedbackPlanConfig(plan, item);
    const sharedBg = new Set([...lessonMaterialBackground(lessonMaterial), ...actualLessonBackground(context?.transcriptFacts)]);
    const teachingBackground = view.evidence && "teachingBackground" in view.evidence ? view.evidence.teachingBackground : [];
    const extraTeachingBackground = teachingBackground.filter((line) => !sharedBg.has(line));
    const pref = item.student?.communicationPreference?.preferenceSnapshot
      ? CommunicationPreferenceSchema.safeParse(parseJson(item.student.communicationPreference.preferenceSnapshot, null))
      : null;
    return {
      itemId: item.id, studentId: item.studentId,
      student: item.student ? { id: item.student.id, name: item.student.name, studentNumber: item.student.studentId, communicationPreference: pref?.success ? pref.data : null } : null,
      evidenceUpdatePending: pendingRecordingIds.length > 0, pendingRecordingIds,
      sessionKey, status: item.status, itemRevision: item.itemRevision, reviewMode: item.reviewMode,
      writable: planWritable && !["approved", "exported", "queued", "generating", "pause_requested"].includes(item.status) && !(plan.batchId && item.status === "evidence_ready"),
      effectiveConfig,
      personalEvidence: view.evidence ? {
        teachingEvidence: view.evidence.teachingEvidence, assessmentEvidence: view.evidence.assessmentEvidence,
        communicationContext: view.evidence.communicationContext,
        historySnapshot: "historySnapshot" in view.evidence ? view.evidence.historySnapshot ?? null : null,
        executionConstraints: view.evidence.executionConstraints, activeTasks: item.tasks,
        ...(extraTeachingBackground.length ? { extraTeachingBackground } : {}),
      } : null,
      draft: {
        hasText: Boolean(view.finalText), finalTextHash: item.finalTextHash,
        ...(input.includeFinalText ? { finalText: view.finalText } : {}),
        auditStatus: view.audit?.status ?? null, auditIssues: view.audit?.items ?? [],
      },
    };
  });
  return {
    plan: { id: plan.id, displayName: plan.displayName, type: plan.type, status: plan.status, planRevision: plan.planRevision, archived: Boolean(plan.archivedAt), itemStatusCounts: generationProgress(plan.items) },
    materialsByKey, sessionsById, items,
  };
}