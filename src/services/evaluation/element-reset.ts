import { z } from "zod";
import {
  computeElementResetConfigHash,
  elementResetScheduleSchema,
  type ElementResetSchedule,
} from "@/config/element-reset-rules";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

export const rewardLedgerEntrySchema = z.strictObject({
  id,
  studentId: id,
  kind: z.enum(["award", "reversal", "spend", "reset"]),
  points: z.int().positive(),
  occurredAt: instant,
  recordedAt: instant,
  sourceKey: id,
  resetKey: id.optional(),
  classId: id.optional(),
  semesterId: id.optional(),
});

export type RewardLedgerEntry = z.output<typeof rewardLedgerEntrySchema>;

const manualApprovalSchema = z.strictObject({
  confirmedBy: z.enum(["teacher", "agent"]),
  confirmationRef: id,
  reviewedHash: sha256Hex,
  executedAt: instant,
});

function safeAdd(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error("Element balance exceeds safe integer range");
  return sum;
}

function normalizeEntries(rawEntries: unknown[]): RewardLedgerEntry[] {
  const unique = new Map<string, RewardLedgerEntry>();
  for (const raw of rawEntries) {
    const row = rewardLedgerEntrySchema.parse(raw);
    const prev = unique.get(row.id);
    if (prev && JSON.stringify(prev) !== JSON.stringify(row)) {
      throw new Error("Conflicting reward ledger entry");
    }
    unique.set(row.id, row);
  }
  return [...unique.values()].sort((a, b) => a.recordedAt - b.recordedAt || a.id.localeCompare(b.id));
}

function buildResetKey(scheduleId: string, nodeId: string, studentId: string): string {
  return `reset:${scheduleId}:${nodeId}:${studentId}`;
}

export function projectStudentElementBalances(
  rawEntries: unknown[],
  asOf: number,
  studentIdsInScope?: string[],
) {
  const cleanAsOf = instant.parse(asOf);
  const rows = normalizeEntries(rawEntries).filter((r) => r.recordedAt <= cleanAsOf);
  const scopeSet = studentIdsInScope ? new Set(studentIdsInScope.map((s) => id.parse(s))) : null;

  const grouped = new Map<string, RewardLedgerEntry[]>();
  for (const s of scopeSet ?? []) grouped.set(s, []);
  for (const row of rows) {
    if (scopeSet && !scopeSet.has(row.studentId)) continue;
    const list = grouped.get(row.studentId) ?? [];
    list.push(row);
    grouped.set(row.studentId, list);
  }

  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([studentId, studentRows]) => {
      let cumulativeEarned = 0;
      let historicalReversed = 0;
      let historicalSpent = 0;
      let historicalCleared = 0;
      for (const row of studentRows) {
        if (row.kind === "award") cumulativeEarned = safeAdd(cumulativeEarned, row.points);
        else if (row.kind === "reversal") historicalReversed = safeAdd(historicalReversed, row.points);
        else if (row.kind === "spend") historicalSpent = safeAdd(historicalSpent, row.points);
        else historicalCleared = safeAdd(historicalCleared, row.points);
      }
      const availableBalance = cumulativeEarned - historicalReversed - historicalSpent - historicalCleared;
      return {
        studentId,
        cumulativeEarned,
        historicalReversed,
        historicalSpent,
        historicalCleared,
        availableBalance,
        resetKeys: new Set(studentRows.map((r) => r.resetKey).filter((k): k is string => Boolean(k))),
      };
    });
}

function resolveScopedStudentIds(
  schedule: ElementResetSchedule,
  entries: RewardLedgerEntry[],
  scopedStudentIds?: string[],
): string[] | undefined {
  if (scopedStudentIds) return scopedStudentIds;
  if (schedule.scope.kind === "all_students") return undefined;
  const classSet = new Set(schedule.scope.classIds);
  const matching = new Set<string>();
  for (const row of entries) {
    if (row.classId && classSet.has(row.classId)) matching.add(row.studentId);
  }
  return [...matching];
}

export function previewElementReset(
  rawSchedule: unknown,
  rawNodeId: string,
  rawEntries: unknown[],
  scopedStudentIds?: string[],
) {
  const schedule = elementResetScheduleSchema.parse(rawSchedule);
  const nodeId = id.parse(rawNodeId);
  const node = schedule.nodes.find((n) => n.nodeId === nodeId);
  if (!node) throw new Error(`Unknown element reset node: ${nodeId}`);

  const entries = normalizeEntries(rawEntries);
  const resolvedStudents = resolveScopedStudentIds(schedule, entries, scopedStudentIds);
  const balances = projectStudentElementBalances(entries, node.cutoffAt, resolvedStudents);

  const items = balances.map((b) => {
    const resetKey = buildResetKey(schedule.scheduleId, node.nodeId, b.studentId);
    if (b.resetKeys.has(resetKey)) {
      return {
        studentId: b.studentId,
        resetKey,
        status: "already_executed" as const,
        availableBalance: b.availableBalance,
        clearPoints: 0,
        cumulativeEarned: b.cumulativeEarned,
      };
    }
    if (b.availableBalance <= 0) {
      return {
        studentId: b.studentId,
        resetKey,
        status: "skipped_non_positive" as const,
        availableBalance: b.availableBalance,
        clearPoints: 0,
        cumulativeEarned: b.cumulativeEarned,
      };
    }
    return {
      studentId: b.studentId,
      resetKey,
      status: "ready_to_clear" as const,
      availableBalance: b.availableBalance,
      clearPoints: b.availableBalance,
      cumulativeEarned: b.cumulativeEarned,
    };
  });

  const configHash = computeElementResetConfigHash(schedule);
  const previewHash = canonicalSha256({
    scheduleId: schedule.scheduleId,
    ruleVersion: schedule.ruleVersion,
    nodeId: node.nodeId,
    cutoffAt: node.cutoffAt,
    configHash,
    items,
  });

  return {
    scheduleId: schedule.scheduleId,
    ruleVersion: schedule.ruleVersion,
    quarterKey: schedule.quarterKey,
    nodeId: node.nodeId,
    cutoffAt: node.cutoffAt,
    configHash,
    previewHash,
    readyCount: items.filter((i) => i.status === "ready_to_clear").length,
    alreadyExecutedCount: items.filter((i) => i.status === "already_executed").length,
    items,
  };
}

export type ElementResetPreview = ReturnType<typeof previewElementReset>;

function buildResetEntries(preview: ElementResetPreview, recordedAt: number) {
  return preview.items
    .filter((i) => i.status === "ready_to_clear")
    .map((i) => ({
      id: i.resetKey,
      studentId: i.studentId,
      kind: "reset" as const,
      points: i.clearPoints,
      occurredAt: preview.cutoffAt,
      recordedAt,
      sourceKey: i.resetKey,
      resetKey: i.resetKey,
    }));
}

export function evaluateManualResetExecution(preview: ElementResetPreview, rawApproval: unknown) {
  const approval = manualApprovalSchema.parse(rawApproval);
  if (approval.confirmedBy !== "teacher") {
    return { executable: false as const, status: "blocked" as const, reason: "teacher_confirmation_required", resetEntries: [] };
  }
  if (approval.reviewedHash !== preview.previewHash) {
    return { executable: false as const, status: "blocked" as const, reason: "preview_hash_mismatch", resetEntries: [] };
  }
  const resetEntries = buildResetEntries(preview, approval.executedAt);
  return {
    executable: true as const,
    status: resetEntries.length ? ("authorized" as const) : ("idempotent_noop" as const),
    reason: null,
    resetEntries,
  };
}

export function evaluateAutoResetExecution(
  rawSchedule: unknown,
  rawNodeId: string,
  rawEntries: unknown[],
  rawAsOf: number,
  scopedStudentIds?: string[],
) {
  const asOf = instant.parse(rawAsOf);
  const schedule = elementResetScheduleSchema.parse(rawSchedule);
  const preview = previewElementReset(schedule, rawNodeId, rawEntries, scopedStudentIds);

  if (schedule.mode !== "preauthorized_auto") {
    return { executable: false as const, status: "blocked" as const, reason: "mode_not_preauthorized_auto", preview, resetEntries: [] };
  }
  const preauth = schedule.preauthorization;
  if (!preauth) {
    return { executable: false as const, status: "blocked" as const, reason: "missing_preauthorization", preview, resetEntries: [] };
  }
  if (preauth.disabled) {
    return { executable: false as const, status: "blocked" as const, reason: "preauthorization_disabled", preview, resetEntries: [] };
  }
  if (asOf < preview.cutoffAt) {
    return { executable: false as const, status: "waiting" as const, reason: "before_cutoff", preview, resetEntries: [] };
  }
  if (asOf < preauth.validFrom || asOf > preauth.validUntil) {
    return { executable: false as const, status: "blocked" as const, reason: "preauthorization_expired", preview, resetEntries: [] };
  }
  if (preauth.authorizedConfigHash !== preview.configHash) {
    return { executable: false as const, status: "blocked" as const, reason: "authorization_invalidated_config_changed", preview, resetEntries: [] };
  }

  const resetEntries = buildResetEntries(preview, asOf);
  return {
    executable: true as const,
    status: resetEntries.length ? ("authorized" as const) : ("idempotent_noop" as const),
    reason: null,
    preview,
    resetEntries,
  };
}

export function detectMissedResetNodes(rawSchedule: unknown, executedNodeIds: string[], rawAsOf: number) {
  const schedule = elementResetScheduleSchema.parse(rawSchedule);
  const asOf = instant.parse(rawAsOf);
  const done = new Set(executedNodeIds);
  const missedNodes = schedule.nodes.filter((n) => n.cutoffAt <= asOf && !done.has(n.nodeId));
  return {
    scheduleId: schedule.scheduleId,
    quarterKey: schedule.quarterKey,
    asOf,
    missedNodes,
  };
}

export function classifyLateEntries(
  rawEntries: unknown[],
  executedNodes: Array<{ nodeId: string; cutoffAt: number }>,
  lateEntryPolicy: "next_period_carry" | "flag_for_review",
) {
  const entries = normalizeEntries(rawEntries).filter((e) => e.kind !== "reset");
  const sortedNodes = [...executedNodes].sort((a, b) => a.cutoffAt - b.cutoffAt);
  const findings = [];
  for (const entry of entries) {
    const bypassed = sortedNodes.find((n) => entry.occurredAt < n.cutoffAt && entry.recordedAt > n.cutoffAt);
    if (!bypassed) continue;
    findings.push({
      entryId: entry.id,
      studentId: entry.studentId,
      nodeId: bypassed.nodeId,
      cutoffAt: bypassed.cutoffAt,
      occurredAt: entry.occurredAt,
      recordedAt: entry.recordedAt,
      action: lateEntryPolicy,
      mutatesPastReset: false as const,
    });
  }
  return findings;
}
