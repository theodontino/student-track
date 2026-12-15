import { z } from "zod";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

export const approvalActionKinds = [
  "lesson_plan",
  "teaching_intervention",
  "credit_settlement",
  "element_reset",
  "wcg_prefill",
  "external_send",
] as const;

const approvalItemSchema = z.strictObject({
  itemId: id,
  actionKind: z.enum(approvalActionKinds),
  targetId: id,
  recipientRef: id.optional(),
  scope: z.record(z.string(), z.unknown()),
  revision: z.int().nonnegative(),
  payload: z.unknown(),
});

const approvalBatchSchema = z.strictObject({
  batchId: id,
  approvedBy: z.enum(["teacher", "agent"]),
  teacherId: id.optional(),
  approvedAt: instant,
  items: z.array(approvalItemSchema).min(1),
});

const liveItemSchema = approvalItemSchema.extend({
  constraintsValid: z.boolean(),
  constraintReason: z.string().trim().min(1).optional(),
});

const frozenApprovalItemSchema = approvalItemSchema.extend({
  itemHash: sha256Hex,
});

const frozenApprovalBatchSchema = z.strictObject({
  batchId: id,
  approvedBy: z.literal("teacher"),
  teacherId: id.nullable(),
  approvedAt: instant,
  batchHash: sha256Hex,
  items: z.array(frozenApprovalItemSchema).min(1),
});

function computeItemHash(item: z.output<typeof approvalItemSchema>): string {
  return canonicalSha256({
    itemId: item.itemId,
    actionKind: item.actionKind,
    targetId: item.targetId,
    recipientRef: item.recipientRef ?? null,
    scope: item.scope,
    revision: item.revision,
    payload: item.payload,
  });
}

export function freezeApprovalBatch(rawBatch: unknown) {
  const batch = approvalBatchSchema.parse(rawBatch);
  if (batch.approvedBy !== "teacher") {
    throw new Error("Teacher approval required; agent cannot sign approval batch");
  }
  const seen = new Set<string>();
  const items = batch.items.map((item) => {
    if (seen.has(item.itemId)) throw new Error(`Duplicate approval item: ${item.itemId}`);
    seen.add(item.itemId);
    return {
      ...item,
      itemHash: computeItemHash(item),
    };
  });
  const batchHash = canonicalSha256({
    batchId: batch.batchId,
    teacherId: batch.teacherId ?? null,
    approvedAt: batch.approvedAt,
    items: items.map((i) => ({ itemId: i.itemId, itemHash: i.itemHash })),
  });
  return {
    batchId: batch.batchId,
    approvedBy: "teacher" as const,
    teacherId: batch.teacherId ?? null,
    approvedAt: batch.approvedAt,
    batchHash,
    items,
  };
}

export type FrozenApprovalBatch = ReturnType<typeof freezeApprovalBatch>;

export function verifyBatchForExecution(
  rawFrozenBatch: FrozenApprovalBatch | unknown,
  rawLiveItems: unknown[],
  executedKeys: Iterable<string> = [],
) {
  const frozenBatch = frozenApprovalBatchSchema.parse(rawFrozenBatch);
  const frozenIds = new Set<string>();
  for (const item of frozenBatch.items) {
    if (frozenIds.has(item.itemId)) throw new Error(`Duplicate frozen approval item: ${item.itemId}`);
    frozenIds.add(item.itemId);
    if (computeItemHash(item) !== item.itemHash) {
      throw new Error(`Tampered frozen approval item: ${item.itemId}`);
    }
  }
  const expectedBatchHash = canonicalSha256({
    batchId: frozenBatch.batchId,
    teacherId: frozenBatch.teacherId,
    approvedAt: frozenBatch.approvedAt,
    items: frozenBatch.items.map((i) => ({ itemId: i.itemId, itemHash: i.itemHash })),
  });
  if (expectedBatchHash !== frozenBatch.batchHash) {
    throw new Error("Tampered frozen approval batch");
  }

  const liveMap = new Map<string, z.output<typeof liveItemSchema>>();
  for (const raw of rawLiveItems) {
    const parsed = liveItemSchema.parse(raw);
    if (liveMap.has(parsed.itemId)) throw new Error(`Duplicate live item: ${parsed.itemId}`);
    liveMap.set(parsed.itemId, parsed);
  }
  const executedSet = new Set(executedKeys);

  const results = frozenBatch.items.map((frozen) => {
    const noSendOnly = frozen.actionKind === "wcg_prefill";
    if (frozen.actionKind === "external_send") {
      return {
        itemId: frozen.itemId,
        actionKind: frozen.actionKind,
        status: "requires_human_send" as const,
        executable: false,
        noSendOnly: false,
        reason: "human_send_required",
      };
    }

    const live = liveMap.get(frozen.itemId);
    if (!live) {
      return {
        itemId: frozen.itemId,
        actionKind: frozen.actionKind,
        status: "invalidated_missing" as const,
        executable: false,
        noSendOnly,
        reason: "target_missing",
      };
    }

    const actualHash = computeItemHash(live);
    if (actualHash !== frozen.itemHash) {
      return {
        itemId: frozen.itemId,
        actionKind: frozen.actionKind,
        status: "invalidated_changed" as const,
        executable: false,
        noSendOnly,
        reason: "content_or_scope_changed",
      };
    }

    if (executedSet.has(frozen.itemId) || executedSet.has(`${frozen.itemId}:${frozen.itemHash}`)) {
      return {
        itemId: frozen.itemId,
        actionKind: frozen.actionKind,
        status: "already_executed" as const,
        executable: false,
        noSendOnly,
        reason: "idempotent_skip",
      };
    }

    if (!live.constraintsValid) {
      return {
        itemId: frozen.itemId,
        actionKind: frozen.actionKind,
        status: "blocked_constraint" as const,
        executable: false,
        noSendOnly,
        reason: live.constraintReason ?? "constraint_failed",
      };
    }

    return {
      itemId: frozen.itemId,
      actionKind: frozen.actionKind,
      status: "executable" as const,
      executable: true,
      noSendOnly,
      reason: null,
    };
  });

  const executableItemIds = results.filter((r) => r.executable).map((r) => r.itemId);
  const blockedItemIds = results.filter((r) => !r.executable).map((r) => r.itemId);

  return {
    batchId: frozenBatch.batchId,
    batchHash: frozenBatch.batchHash,
    results,
    executableItemIds,
    blockedItemIds,
    partialExecutable: executableItemIds.length > 0 && blockedItemIds.length > 0,
  };
}
