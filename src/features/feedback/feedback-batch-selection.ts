import { isHardFeedbackAuditIssue } from "@/lib/feedback-plan";

export type FeedbackBatchSelectionItem = {
  status: string;
  finalText?: string | null;
  studentId?: string | null;
  student?: unknown | null;
  audit?: { status?: string; items?: Array<{ code?: string }> } | null;
  auditSnapshot?: string | null;
};

const batchSelectableStatuses = new Set(["needs_review", "approved", "exported"]);

function auditForItem(item: FeedbackBatchSelectionItem) {
  if (item.audit && typeof item.audit === "object") return item.audit;
  if (!item.auditSnapshot) return null;
  try {
    const parsed: unknown = JSON.parse(item.auditSnapshot);
    return parsed && typeof parsed === "object" ? parsed as FeedbackBatchSelectionItem["audit"] : null;
  } catch {
    return null;
  }
}

function hasHardFeedbackBlocker(item: FeedbackBatchSelectionItem) {
  const audit = auditForItem(item);
  return audit?.status === "blocked"
    || Boolean(audit?.items?.some((issue) => issue.code && isHardFeedbackAuditIssue(issue.code)));
}

function hasFinalText(item: FeedbackBatchSelectionItem) {
  return Boolean(item.finalText?.trim());
}

function hasLoadedStudent(item: FeedbackBatchSelectionItem) {
  return !item.studentId || Boolean(item.student);
}

export function feedbackBatchSelectionReason(
  item: FeedbackBatchSelectionItem,
  itemPlanId: string,
  activePlanId: string,
  statusLabel = item.status,
) {
  if (itemPlanId !== activePlanId) return "请先打开所属计划";
  if (!batchSelectableStatuses.has(item.status)) return `当前状态为${statusLabel}，暂不能批量处理`;
  if (!hasFinalText(item)) return "缺少最终正文";
  if (!hasLoadedStudent(item)) return "学生关系未加载完整";
  return "";
}

export function feedbackBatchApprovalReason(item: FeedbackBatchSelectionItem, statusLabel = item.status) {
  if (item.status !== "needs_review") {
    if (item.status === "approved") return "已批准，无需重复批准";
    if (item.status === "exported") return "已导出，无需重复批准";
    return `当前状态为${statusLabel}，不能批准`;
  }
  if (!hasFinalText(item)) return "缺少最终正文";
  if (hasHardFeedbackBlocker(item)) return "程序核验阻断，先修改正文";
  if (!hasLoadedStudent(item)) return "学生关系未加载完整";
  return "";
}

export function feedbackBatchExportReason(item: FeedbackBatchSelectionItem, statusLabel = item.status) {
  if (!(["approved", "exported"] as const).includes(item.status as "approved" | "exported")) {
    return item.status === "needs_review" ? "需先批准反馈" : `当前状态为${statusLabel}，不能导出`;
  }
  if (!hasFinalText(item)) return "缺少最终正文";
  if (!hasLoadedStudent(item)) return "学生关系未加载完整";
  return "";
}

export function toggleFeedbackBatchSelection(current: string[], itemId: string, selected: boolean) {
  if (selected) return current.includes(itemId) ? current : [...current, itemId];
  return current.filter((id) => id !== itemId);
}

export function addFeedbackBatchSelection(current: string[], visibleItemIds: string[]) {
  return [...new Set([...current, ...visibleItemIds])];
}
