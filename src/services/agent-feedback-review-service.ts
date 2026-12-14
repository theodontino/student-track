import type { AgentOperation } from "@/lib/agent-operations";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
import { toFeedbackPlanItemView } from "@/services/feedback-plan/view";
import { patchFeedbackPlanItem } from "@/services/feedback-plan/review";
import { assertFeedbackPlanAvailable } from "@/services/academic-scope-recycle-service";
import { buildWeComDraftPackage } from "@/services/feedback-export-service";
import { getAgentFeedbackItems } from "@/services/agent-feedback-harness-read-service";
import { submitAgentFeedbackDrafts } from "@/services/agent-feedback-harness-write-service";

type ReviewOperation = Extract<AgentOperation, { operation: "get_plan_item" | "edit_plan_item" | "get_wcg_draft_package" | "get_feedback_items" | "submit_feedback_drafts" }>;

async function itemView(itemId: string) {
  const item = await prisma.feedbackPlanItem.findUnique({
    where: { id: itemId },
    include: { student: { select: { id: true, name: true, studentId: true } },
      plan: { select: { type: true, archivedAt: true } } },
  });
  if (!item) throw new ApiError("反馈计划条目不存在", 404, "not_found", false);
  await assertFeedbackPlanAvailable(item.planId);
  const view = toFeedbackPlanItemView(item, item.plan.type);
  return {
    id: item.id, planId: item.planId, studentId: item.studentId,
    student: item.student, status: item.status, itemRevision: item.itemRevision,
    archived: Boolean(item.plan.archivedAt), reviewMode: item.reviewMode,
    finalText: view.finalText, finalTextHash: item.finalTextHash,
    evidence: view.evidence, composition: view.composition, audit: view.audit,
    context: view.context, generationConfig: view.generationConfig,
    generationExecution: view.generationExecution,
    approvedAt: item.approvedAt, exportedAt: item.exportedAt,
  };
}

export async function runAgentFeedbackReviewOperation(input: ReviewOperation) {
  if (input.operation === "get_wcg_draft_package") {
    await assertFeedbackPlanAvailable(input.planId);
    const resource = await buildWeComDraftPackage(prisma, input.planId, { itemIds: input.itemIds });
    return { operation: input.operation, state: "completed" as const, resource,
      next: ["get_plan"], retryable: false };
  }
  if (input.operation === "get_feedback_items") {
    const resource = await getAgentFeedbackItems(input);
    const needsAttention = resource.items.some((item) => ["needs_review", "stale", "generation_failed"].includes(item.status));
    return {
      operation: input.operation,
      state: needsAttention ? "needs_attention" as const : "completed" as const,
      resource,
      next: resource.items.some((item) => item.writable) ? ["submit_feedback_drafts", "get_plan"] : ["get_plan"],
      retryable: false,
    };
  }
  if (input.operation === "submit_feedback_drafts") {
    const resource = await submitAgentFeedbackDrafts(input);
    const needsDraftReview = resource.blockedAuditItemIds.length > 0 || resource.counts.failed > 0 || resource.counts.conflict > 0;
    const hasRemaining = resource.remainingUnfinishedItemIds.length > 0;
    return {
      operation: input.operation,
      state: "needs_attention" as const,
      resource: { ...resource, ...(needsDraftReview ? {
        reviewGuidance: "在当前对话展示受影响条目的现稿和具体问题，等待教师意见后再改。已保存稿可按条目读取正文；空稿明确说明尚无正文。",
      } : {}) },
      next: needsDraftReview ? ["get_feedback_items", "teacher_review"] : hasRemaining ? ["get_feedback_items", "submit_feedback_drafts", "get_plan"] : ["get_plan", "teacher_review"],
      retryable: false,
    };
  }
  if (input.operation === "get_plan_item") {
    const resource = await itemView(input.itemId);
    return { operation: input.operation, state: ["needs_review", "stale", "generation_failed"].includes(resource.status)
      ? "needs_attention" as const : "completed" as const,
      resource, next: ["edit_plan_item"], retryable: false };
  }
  const before = await itemView(input.itemId);
  if (before.archived) throw new ApiError("已归档反馈计划为只读，请先取消归档", 409, "conflict", false);
  if (["approved", "exported"].includes(before.status)) {
    throw new ApiError("已批准或已导出的反馈不可原位修改，请新建反馈计划", 409, "conflict", false);
  }
  if (["queued", "generating", "pause_requested"].includes(before.status)) {
    throw new ApiError("反馈正在生成，请刷新计划后重试", 409, "conflict", false);
  }
  if (before.itemRevision !== input.patch.expectedItemRevision) {
    throw new ApiError("反馈计划条目已被其他操作更新", 409, "conflict", false);
  }
  if (before.reviewMode === "teacher_edited" && !input.allowOverwriteTeacherEdit) {
    throw new ApiError("教师已手动修改该条目，默认不覆盖", 409, "conflict", false);
  }
  await patchFeedbackPlanItem(input.itemId, { ...input.patch, reviewMode: "model" }, prisma, { actor: "agent" });
  await prisma.systemLog.create({ data: { action: "agent.edit_plan_item", targetType: "FeedbackPlanItem", targetId: input.itemId,
    detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
  const resource = await itemView(input.itemId);
  return { operation: input.operation, state: "needs_attention" as const, resource,
    next: ["get_plan_item", "get_plan"], retryable: false };
}
