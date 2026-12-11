import { ApiError } from "@/lib/api-errors";
import { normalizeStoredFeedbackGenerationApproach, parseFeedbackGenerationExecutionSnapshot } from "@/lib/feedback-generation-approach";
import { FeedbackAuditSnapshotSchema, type FeedbackCompositionPlan } from "@/lib/feedback-plan";
import { stripFeedbackInternalBoundary } from "@/lib/feedback-text-safety";
import { prisma } from "@/lib/prisma";
import { assertFeedbackPlanAvailable } from "@/services/academic-scope-recycle-service";
import { sha256 } from "@/services/feedback-plan-audit";
import { assertStudentPlanWritable, parseJson } from "@/services/feedback-plan/model";
import { patchFeedbackPlanItem } from "@/services/feedback-plan/review";

export type AgentBatchDraftInput = {
  itemId: string;
  expectedItemRevision: number;
  finalText: string;
  composition?: FeedbackCompositionPlan;
  allowOverwriteTeacherEdit?: boolean;
};

function parseAuditSummary(raw: string | null | undefined) {
  const parsed = FeedbackAuditSnapshotSchema.safeParse(parseJson(raw, null));
  return parsed.success
    ? { status: parsed.data.status, issues: parsed.data.items }
    : { status: "needs_review" as const, issues: [] };
}

function conflictResult(
  item: { id: string; studentId: string | null; itemRevision: number; status: string; reviewMode: string; finalTextHash: string | null },
  code: string,
  message: string,
) {
  return {
    itemId: item.id,
    studentId: item.studentId,
    outcome: "conflict" as const,
    code,
    currentItemRevision: item.itemRevision,
    currentStatus: item.status,
    currentReviewMode: item.reviewMode,
    currentFinalTextHash: item.finalTextHash,
    message,
  };
}

async function processSingleDraft(planId: string, requestKey: string, draft: AgentBatchDraftInput) {
  const item = await prisma.feedbackPlanItem.findUnique({
    where: { id: draft.itemId },
    include: { plan: { select: { id: true, batchId: true } } },
  });
  if (!item || item.planId !== planId) {
    return { itemId: draft.itemId, studentId: null, outcome: "failed" as const, code: "not_in_plan", retryable: false, message: "条目不存在或不属于当前反馈计划" };
  }
  if (["approved", "exported"].includes(item.status)) {
    return conflictResult(item, "already_approved", "条目已批准或已导出，不可覆盖");
  }
  if (["queued", "generating", "pause_requested"].includes(item.status)) {
    return conflictResult(item, "item_generating", "条目正在生成，请刷新后重试");
  }
  if (item.plan.batchId && item.status === "evidence_ready") {
    return conflictResult(item, "batch_child_locked", "班级组尚未生成的条目不能单独写入正文");
  }
  if (item.itemRevision !== draft.expectedItemRevision) {
    const candidateHash = sha256(stripFeedbackInternalBoundary(draft.finalText));
    const exec = parseFeedbackGenerationExecutionSnapshot(item.generationExecutionSnapshot);
    const last = exec?.lastAgentSubmission;
    const isExactReplay = Boolean(
      last && last.requestKey === requestKey && last.baseItemRevision === draft.expectedItemRevision
      && last.savedItemRevision === item.itemRevision && last.finalTextHash === candidateHash
      && item.finalTextHash === candidateHash && item.reviewMode === "model" && item.status === "needs_review",
    );
    if (isExactReplay) {
      const audit = parseAuditSummary(item.auditSnapshot);
      return {
        itemId: item.id, studentId: item.studentId,
        outcome: audit.status === "blocked" ? "saved_audit_blocked" as const : "saved" as const,
        duplicate: true, itemRevision: item.itemRevision, status: item.status,
        reviewMode: item.reviewMode, finalTextHash: item.finalTextHash, audit,
      };
    }
    return conflictResult(
      item,
      item.reviewMode === "teacher_edited" ? "teacher_edited_conflict" : "revision_conflict",
      "条目版本已变化，保留现稿",
    );
  }
  if (item.reviewMode === "teacher_edited" && !draft.allowOverwriteTeacherEdit) {
    return conflictResult(item, "teacher_edited_protected", "教师已手动修改该条目，默认不覆盖");
  }
  try {
    const updated = await patchFeedbackPlanItem(
      draft.itemId,
      {
        expectedItemRevision: draft.expectedItemRevision,
        finalText: draft.finalText,
        ...(draft.composition ? { composition: draft.composition } : {}),
        reviewMode: "model",
      },
      prisma,
      { actor: "agent", agentRequestKey: requestKey },
    );
    const audit = parseAuditSummary(updated.auditSnapshot);
    return {
      itemId: updated.id, studentId: updated.studentId,
      outcome: audit.status === "blocked" ? "saved_audit_blocked" as const : "saved" as const,
      duplicate: false, itemRevision: updated.itemRevision, status: updated.status,
      reviewMode: updated.reviewMode, finalTextHash: updated.finalTextHash, audit,
    };
  } catch (error) {
    if (error instanceof ApiError && error.code === "conflict") {
      const latest = await prisma.feedbackPlanItem.findUnique({ where: { id: draft.itemId } });
      return latest
        ? conflictResult(latest, latest.reviewMode === "teacher_edited" ? "teacher_edited_conflict" : "revision_conflict", error.message)
        : { itemId: draft.itemId, studentId: item.studentId, outcome: "failed" as const, code: "not_found", retryable: false, message: error.message };
    }
    return {
      itemId: draft.itemId, studentId: item.studentId, outcome: "failed" as const,
      code: error instanceof ApiError ? error.code : "internal_error",
      retryable: error instanceof ApiError ? error.retryable : true,
      message: error instanceof Error ? error.message : "条目保存失败",
    };
  }
}

export async function submitAgentFeedbackDrafts(input: {
  planId: string;
  requestKey: string;
  drafts: AgentBatchDraftInput[];
}) {
  await assertFeedbackPlanAvailable(input.planId);
  const plan = await prisma.feedbackPlan.findUnique({
    where: { id: input.planId },
    select: { id: true, archivedAt: true, type: true, structureVersion: true, generationApproach: true },
  });
  if (!plan) throw new ApiError("反馈计划不存在", 404, "not_found", false);
  assertStudentPlanWritable(plan);
  if (plan.archivedAt) throw new ApiError("已归档反馈计划为只读，请先取消归档", 409, "conflict", false);
  if (normalizeStoredFeedbackGenerationApproach(plan.generationApproach) === "legacy") {
    throw new ApiError("旧生成方式已退役；请另存为新计划并选择受限反馈或自由反馈", 409, "legacy_generation_retired", false);
  }
  if (new Set(input.drafts.map((draft) => draft.itemId)).size !== input.drafts.length) {
    throw new ApiError("单次批量提交不能包含重复的 itemId", 400, "invalid_request", false);
  }
  const results = [];
  for (const draft of input.drafts) {
    results.push(await processSingleDraft(input.planId, input.requestKey, draft));
  }
  const latest = await prisma.feedbackPlan.findUniqueOrThrow({
    where: { id: input.planId },
    select: { id: true, status: true, planRevision: true, items: { select: { id: true, status: true, auditSnapshot: true } } },
  });
  const counts = {
    total: results.length,
    saved: results.filter((entry) => entry.outcome === "saved").length,
    savedAuditBlocked: results.filter((entry) => entry.outcome === "saved_audit_blocked").length,
    duplicate: results.filter((entry) => "duplicate" in entry && entry.duplicate).length,
    conflict: results.filter((entry) => entry.outcome === "conflict").length,
    failed: results.filter((entry) => entry.outcome === "failed").length,
  };
  await prisma.systemLog.create({
    data: { action: "agent.submit_feedback_drafts", targetType: "FeedbackPlan", targetId: input.planId, detail: JSON.stringify({ origin: "agent", counts }) },
  }).catch(() => undefined);
  return {
    planId: latest.id,
    planStatus: latest.status,
    planRevision: latest.planRevision,
    counts,
    remainingUnfinishedItemIds: latest.items.filter((entry) => ["evidence_ready", "generation_failed", "stale"].includes(entry.status)).map((entry) => entry.id),
    blockedAuditItemIds: latest.items.filter((entry) => parseAuditSummary(entry.auditSnapshot).status === "blocked").map((entry) => entry.id),
    results,
  };
}