import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-errors";
import type { AfterClassOp } from "@/lib/contracts/after-class-ops";
import { stripFeedbackInternalBoundary } from "@/lib/feedback-text-safety";
import { assertFeedbackPlanAvailable, assertSessionAvailable } from "./academic-scope-recycle-service";
import { parseStudentContext } from "./feedback-plan/model";

export async function feedbackHistory(input: Extract<AfterClassOp, { operation: "get_feedback_history" }>) {
  await assertFeedbackPlanAvailable(input.planId);
  const item = await prisma.feedbackPlanItem.findFirst({
    where: { id: input.itemId, planId: input.planId },
    select: {
      id: true, itemRevision: true, finalText: true, finalTextHash: true, reviewMode: true, updatedAt: true,
      status: true, approvedAt: true, exportedAt: true,
      textHistory: { orderBy: { revision: "desc" } },
      recordingReviews: { orderBy: { createdAt: "desc" } },
    },
  });
  if (!item) throw new ApiError("未找到计划条目", 404, "not_found", false);
  const { finalText, textHistory, ...current } = item;
  const text = (value: string | null) => input.includeText
    ? { finalText: value ? stripFeedbackInternalBoundary(value) : null } : {};
  return { ...current, ...text(finalText),
    previous: textHistory.map(({ finalText: previous, ...version }) => ({ ...version, ...text(previous) })) };
}

export async function reviewFeedbackRecording(input: Extract<AfterClassOp, { operation: "review_feedback_recording" }>) {
  await assertFeedbackPlanAvailable(input.planId);
  const { recordingId, planId } = input;
  return prisma.$transaction(async tx => {
    const recording = await tx.sessionRecording.findUnique({ where: { id: recordingId } });
    if (!recording) throw new ApiError("录音不存在", 404, "not_found", false);
    await assertSessionAvailable(recording.sessionId, tx);
    if (recording.updatedAt.toISOString() !== input.expectedRecordingUpdatedAt ||
        !["transcribed", "review_pending", "completed"].includes(recording.status)) {
      throw new ApiError("请先读取最新录音转写，再核对反馈", 409, "conflict", false);
    }
    const rows = await tx.feedbackPlanItem.findMany({
      where: { planId, id: { in: input.items.map(i => i.itemId) }, plan: { archivedAt: null, createdAt: { lt: recording.createdAt } } },
      select: { id: true, sessionId: true, contextSnapshot: true, itemRevision: true, finalTextHash: true },
    });
    const receipts = [];
    for (const { itemId, expectedItemRevision, decision } of input.items) {
      const row = rows.find(i => i.id === itemId);
      if (!row || (parseStudentContext(row.contextSnapshot)?.session?.id ?? row.sessionId) !== recording.sessionId ||
        row.itemRevision !== expectedItemRevision || (decision === "incorporated" && !row.finalTextHash)) {
        receipts.push({ itemId, outcome: "conflict" });
        continue;
      }
      const key = { itemId, recordingId, itemRevision: row.itemRevision, recordingUpdatedAt: recording.updatedAt };
      const saved = await tx.feedbackRecordingReview.upsert({
        where: { itemId_recordingId_itemRevision_recordingUpdatedAt: key }, create: { ...key, decision }, update: {},
      });
      receipts.push({ itemId, outcome: saved.decision === decision ? "recorded" : "conflict", decision: saved.decision });
    }
    return { receipts, needsAttention: receipts.some(r => r.outcome === "conflict") };
  });
}
