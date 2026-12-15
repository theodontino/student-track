import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";
import { approveAssessmentCandidate } from "@/services/evaluation/formal-assessment-service";
import { confirmCommitmentDeliveryAndSettleCredit } from "@/services/evaluation/formal-ledger-service";
import { ServiceError } from "@/services/service-error";

export type ApprovalActor = {
  role: "teacher" | "agent";
  actorId: string;
};

export const APPROVAL_BATCH_TYPES = [
  "assessment_publish",
  "credit_settlement",
  "element_reset",
  "wcg_prefill",
  "external_send",
] as const;

export type ApprovalBatchType = (typeof APPROVAL_BATCH_TYPES)[number];

const freezeBatchSchema = z.strictObject({
  batchType: z.enum(APPROVAL_BATCH_TYPES),
  title: z.string().trim().min(1).max(160),
  createdBy: z.string().trim().min(1).default("local_teacher"),
  items: z
    .array(
      z.strictObject({
        itemId: z.string().trim().min(1),
        summary: z.string().trim().min(1),
        payload: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1),
});

export interface FrozenApprovalItem {
  itemId: string;
  summary: string;
  payload: Record<string, unknown>;
  itemHash: string;
}

function assertTeacher(actor: ApprovalActor, actionLabel: string) {
  if (actor.role !== "teacher" || !actor.actorId.trim()) {
    throw new ServiceError(`仅可信教师入口可执行${actionLabel}，禁止 Agent 自报审批或越权`, 403);
  }
}

export async function freezePersistedApprovalBatch(
  db: PrismaClient,
  rawInput: unknown,
  actor: ApprovalActor,
) {
  assertTeacher(actor, "冻结审批批次");
  const input = freezeBatchSchema.parse(rawInput);

  const seenIds = new Set<string>();
  const frozenItems: FrozenApprovalItem[] = input.items.map((item) => {
    if (seenIds.has(item.itemId)) {
      throw new ServiceError(`审批批次存在重复 itemId: ${item.itemId}`, 400);
    }
    seenIds.add(item.itemId);
    const itemHash = canonicalSha256({ itemId: item.itemId, payload: item.payload });
    return {
      itemId: item.itemId,
      summary: item.summary,
      payload: item.payload,
      itemHash,
    };
  });

  const batchHash = canonicalSha256({
    batchType: input.batchType,
    items: frozenItems.map((i) => ({ itemId: i.itemId, itemHash: i.itemHash })),
  });

  return db.approvalBatch.create({
    data: {
      batchType: input.batchType,
      title: input.title,
      batchHash,
      frozenItemsJson: JSON.stringify(frozenItems),
      itemCount: frozenItems.length,
      status: "frozen",
      requiresHumanSend: input.batchType === "external_send",
      noSendOnly: input.batchType === "wcg_prefill",
      createdBy: input.createdBy,
      frozenBy: actor.actorId,
    },
  });
}

export async function decideApprovalBatch(
  db: PrismaClient,
  input: {
    batchId: string;
    decision: "approve" | "reject";
    expectedBatchHash: string;
    reason?: string;
    actor: ApprovalActor;
  },
) {
  assertTeacher(input.actor, input.decision === "approve" ? "批准审批批次" : "驳回审批批次");
  const batch = await db.approvalBatch.findUnique({ where: { id: input.batchId } });
  if (!batch) throw new ServiceError("审批批次不存在", 404);
  if (batch.status !== "frozen") {
    throw new ServiceError(`审批批次当前状态为 ${batch.status}，仅 frozen 批次可审批`, 409);
  }
  if (batch.batchHash !== input.expectedBatchHash) {
    throw new ServiceError("审批批次哈希不匹配，疑似内容漂移或错批", 409);
  }

  const now = new Date();
  if (input.decision === "reject") {
    return db.approvalBatch.update({
      where: { id: batch.id },
      data: {
        status: "rejected",
        rejectedBy: input.actor.actorId,
        rejectedAt: now,
        rejectionReason: input.reason?.trim() || "教师驳回",
      },
    });
  }

  return db.approvalBatch.update({
    where: { id: batch.id },
    data: {
      status: "approved",
      approvedBy: input.actor.actorId,
      approvedAt: now,
    },
  });
}

export interface BatchExecutionItemResult {
  itemId: string;
  status: "executed" | "invalidated" | "requires_human_send" | "prefill_ready_no_send";
  detail: string;
}

export async function executeApprovedBatch(
  db: PrismaClient,
  input: {
    batchId: string;
    expectedBatchHash: string;
    executionKey: string;
    actor: ApprovalActor;
  },
) {
  const execKey = input.executionKey.trim();
  if (!execKey) throw new ServiceError("执行审批批次必须提供幂等 executionKey", 400);

  const replay = await db.approvalBatch.findUnique({ where: { executionKey: execKey } });
  if (replay) {
    if (replay.id !== input.batchId || replay.batchHash !== input.expectedBatchHash) {
      throw new ServiceError("executionKey 已绑定其他批次或版本", 409);
    }
    return {
      batch: replay,
      results: JSON.parse(replay.executionResultJson || "[]") as BatchExecutionItemResult[],
      idempotentReplay: true,
    };
  }

  const batch = await db.approvalBatch.findUnique({ where: { id: input.batchId } });
  if (!batch) throw new ServiceError("审批批次不存在", 404);
  if (batch.status !== "approved" || !batch.approvedBy || !batch.approvedAt) {
    throw new ServiceError(`审批批次尚未获教师批准（当前状态 ${batch.status}），门禁阻断执行`, 403);
  }
  if (batch.batchHash !== input.expectedBatchHash) {
    throw new ServiceError("执行请求的 batchHash 与服务端冻结批次不一致，拒绝执行", 409);
  }

  // Re-verify integrity of frozen items against stored batchHash
  const frozenItems = JSON.parse(batch.frozenItemsJson) as FrozenApprovalItem[];
  const recomputedHash = canonicalSha256({
    batchType: batch.batchType,
    items: frozenItems.map((i) => ({
      itemId: i.itemId,
      itemHash: canonicalSha256({ itemId: i.itemId, payload: i.payload }),
    })),
  });
  if (recomputedHash !== batch.batchHash) {
    throw new ServiceError("冻结批次内部摘要校验失败，疑似数据篡改", 409);
  }

  const results: BatchExecutionItemResult[] = [];
  const trustedTeacherActor: ApprovalActor = { role: "teacher", actorId: batch.approvedBy };

  if (batch.requiresHumanSend || batch.batchType === "external_send") {
    for (const item of frozenItems) {
      results.push({
        itemId: item.itemId,
        status: "requires_human_send",
        detail: "外部消息严禁自动发送，已就绪待教师人工发送",
      });
    }
  } else if (batch.noSendOnly || batch.batchType === "wcg_prefill") {
    for (const item of frozenItems) {
      results.push({
        itemId: item.itemId,
        status: "prefill_ready_no_send",
        detail: "WCG 仅限无发送预填 (noSendOnly=true)，禁止触发发送",
      });
    }
  } else if (batch.batchType === "assessment_publish") {
    for (const item of frozenItems) {
      const assessmentId = String(item.payload.assessmentId ?? "");
      try {
        await approveAssessmentCandidate(db, {
          assessmentId,
          approvalRef: `batch:${batch.id}:${item.itemId}`,
          revokePrevious: Boolean(item.payload.revokePrevious),
          actor: trustedTeacherActor,
        });
        results.push({ itemId: item.itemId, status: "executed", detail: `已发布评价 ${assessmentId}` });
      } catch (err) {
        results.push({
          itemId: item.itemId,
          status: "invalidated",
          detail: err instanceof Error ? err.message : "评价项已失效",
        });
      }
    }
  } else if (batch.batchType === "credit_settlement") {
    for (const item of frozenItems) {
      const commitmentId = String(item.payload.commitmentId ?? "");
      const deliveredAt = new Date(String(item.payload.deliveredAt ?? ""));
      try {
        await confirmCommitmentDeliveryAndSettleCredit(db, {
          commitmentId,
          deliveredAt,
          idempotencyKey: `${execKey}:${item.itemId}`,
          approvalBatchId: batch.id,
          actor: trustedTeacherActor,
        });
        results.push({ itemId: item.itemId, status: "executed", detail: `已结算承诺 ${commitmentId}` });
      } catch (err) {
        results.push({
          itemId: item.itemId,
          status: "invalidated",
          detail: err instanceof Error ? err.message : "承诺项已失效",
        });
      }
    }
  } else {
    // No persisted reset dispatcher is wired to approved batch payloads yet.
    // Do not consume an approval or fabricate a successful clearing result.
    throw new ServiceError("元素分清算批次尚未接通可信执行器，未执行任何清算", 409);
  }

  const hasInvalidated = results.some((r) => r.status === "invalidated");
  const nextStatus = hasInvalidated ? "partially_invalidated" : "executed";
  const updated = await db.approvalBatch.update({
    where: { id: batch.id },
    data: {
      status: nextStatus,
      executionKey: execKey,
      executedBy: input.actor.actorId,
      executedAt: new Date(),
      executionResultJson: JSON.stringify(results),
    },
  });

  return { batch: updated, results, idempotentReplay: false };
}

export async function listApprovalBatches(
  db: PrismaClient,
  filter?: { status?: string; batchType?: string; limit?: number },
) {
  return db.approvalBatch.findMany({
    where: {
      ...(filter?.status ? { status: filter.status } : {}),
      ...(filter?.batchType ? { batchType: filter.batchType } : {}),
    },
    orderBy: { frozenAt: "desc" },
    take: filter?.limit ?? 30,
  });
}
