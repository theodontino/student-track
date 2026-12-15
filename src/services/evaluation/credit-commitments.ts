import { z } from "zod";
import { creditDeliverableKinds } from "@/config/credit-rules";
import { projectCredit } from "@/services/evaluation/credit-projection";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const safeAdd = (a: number, b: number) => {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error("Commitment total exceeds safe integer range");
  return sum;
};

const renegotiationSchema = z.strictObject({
  id,
  dueAt: instant,
  confirmedBy: z.literal("teacher"),
  confirmationRef: id,
  recordedAt: instant,
});

const deliverySchema = z.strictObject({
  deliveredAt: instant,
  deliveryConfirmedBy: z.enum(["teacher", "agent"]),
  deliveryConfirmationRef: id,
});

const cancellationSchema = z.strictObject({
  cancelledAt: instant,
  cancelledBy: z.literal("teacher"),
  confirmationRef: id,
  reason: z.string().trim().min(1).optional(),
});

const commitmentSchema = z.strictObject({
  id,
  studentId: id,
  deliverableKind: z.enum(creditDeliverableKinds),
  faceValue: z.int().positive(),
  promisedAt: instant,
  dueAt: instant,
  recipientKind: z.enum(["parent", "student"]),
  settlementRuleVersion: id,
  confirmedBy: z.enum(["teacher", "agent"]),
  confirmationRef: id,
  status: z.enum(["candidate", "active", "partial_delivered", "fulfilled", "cancelled"]),
  renegotiations: z.array(renegotiationSchema).optional(),
  delivery: deliverySchema.optional(),
  cancellation: cancellationSchema.optional(),
  taskIds: z.array(id).optional(),
});

const commitmentsInputSchema = z.strictObject({
  studentId: id,
  asOf: instant,
  commitments: z.array(commitmentSchema),
});

export type ProjectedCommitment = {
  commitmentId: string;
  deliverableKind: (typeof creditDeliverableKinds)[number];
  recipientKind: "parent" | "student";
  faceValue: number;
  settlementRuleVersion: string;
  deliveredAt: number | null;
  effectiveDueAt: number;
  state: "candidate" | "pending" | "partial_delivered" | "overdue" | "fulfilled" | "cancelled";
  overdueNow: boolean;
  overdueEver: boolean;
  remediated: boolean;
  pendingDebt: number;
};

/**
 * Pure per-student commitment obligation and overdue-debt projection.
 * Agent candidates never settle Credit or incur overdue debt; delivery requires teacher confirmation.
 */
export function projectCommitmentObligations(raw: unknown) {
  const input = commitmentsInputSchema.parse(raw);
  const unique = new Map<string, z.output<typeof commitmentSchema>>();
  for (const row of input.commitments) {
    if (row.studentId !== input.studentId) throw new Error("Mixed commitment student scope");
    const prev = unique.get(row.id);
    if (prev && JSON.stringify(prev) !== JSON.stringify(row)) throw new Error("Conflicting commitment entry");
    unique.set(row.id, row);
  }
  const rows = [...unique.values()].sort((a, b) => a.promisedAt - b.promisedAt || a.id.localeCompare(b.id));

  let pendingCount = 0;
  let pendingFaceValue = 0;
  let overdueDebt = 0;
  let activeOverdueCount = 0;
  let overdueHistoryCount = 0;
  let fulfilledCount = 0;
  let onTimeFulfilledCount = 0;
  let dueFulfilledCount = 0;
  let dueOnTimeCount = 0;
  let remediatedCount = 0;
  const overdueIds: string[] = [];
  const commitments: ProjectedCommitment[] = [];

  for (const row of rows) {
    if (row.dueAt < row.promisedAt) throw new Error("Commitment dueAt precedes promisedAt");
    if (row.delivery && row.delivery.deliveredAt < row.promisedAt)
      throw new Error("Commitment deliveredAt precedes promisedAt");
    if (row.cancellation && row.cancellation.cancelledAt < row.promisedAt)
      throw new Error("Commitment cancelledAt precedes promisedAt");
    if (row.status === "fulfilled") {
      if (row.confirmedBy !== "teacher") throw new Error("Candidate commitment cannot be fulfilled");
      if (!row.delivery || row.delivery.deliveryConfirmedBy !== "teacher")
        throw new Error("Commitment fulfillment requires teacher confirmation");
    }
    if (row.status === "cancelled" && !row.cancellation)
      throw new Error("Cancelled commitment requires teacher cancellation record");
    if (row.promisedAt > input.asOf) continue;

    for (const r of row.renegotiations ?? []) {
      if (r.dueAt < row.promisedAt) throw new Error("Renegotiated dueAt precedes promisedAt");
      if (r.recordedAt < row.promisedAt) throw new Error("Renegotiation recordedAt precedes promisedAt");
      if (row.delivery && r.recordedAt > row.delivery.deliveredAt)
        throw new Error("Renegotiation recorded after delivery");
      if (row.cancellation && r.recordedAt > row.cancellation.cancelledAt)
        throw new Error("Renegotiation recorded after cancellation");
    }

    const validRenegotiations = (row.renegotiations ?? [])
      .filter((r) => r.recordedAt <= input.asOf)
      .sort((a, b) => a.recordedAt - b.recordedAt || a.id.localeCompare(b.id));

    let currentDueAt = row.dueAt;
    let overdueBeforeRenegotiation = false;
    for (const r of validRenegotiations) {
      if (r.recordedAt > currentDueAt) overdueBeforeRenegotiation = true;
      currentDueAt = r.dueAt;
    }
    const effectiveDueAt = currentDueAt;

    if (row.status === "candidate" || row.confirmedBy === "agent") {
      commitments.push({
        commitmentId: row.id,
        deliverableKind: row.deliverableKind,
        recipientKind: row.recipientKind,
        faceValue: row.faceValue,
        settlementRuleVersion: row.settlementRuleVersion,
        deliveredAt: null,
        effectiveDueAt,
        state: "candidate",
        overdueNow: false,
        overdueEver: false,
        remediated: false,
        pendingDebt: 0,
      });
      continue;
    }

    if (row.status === "cancelled" && row.cancellation && row.cancellation.cancelledAt <= input.asOf) {
      const overdueEver = overdueBeforeRenegotiation || effectiveDueAt < row.cancellation.cancelledAt;
      if (overdueEver) overdueHistoryCount += 1;
      commitments.push({
        commitmentId: row.id,
        deliverableKind: row.deliverableKind,
        recipientKind: row.recipientKind,
        faceValue: row.faceValue,
        settlementRuleVersion: row.settlementRuleVersion,
        deliveredAt: null,
        effectiveDueAt,
        state: "cancelled",
        overdueNow: false,
        overdueEver,
        remediated: false,
        pendingDebt: 0,
      });
      continue;
    }

    if (row.status === "fulfilled" && row.delivery && row.delivery.deliveredAt <= input.asOf) {
      const overdueEver = overdueBeforeRenegotiation || row.delivery.deliveredAt > effectiveDueAt;
      const remediated = overdueEver;
      fulfilledCount += 1;
      // Early fulfillment of a not-yet-due promise does not inflate the due denominator.
      const due = effectiveDueAt <= input.asOf || overdueBeforeRenegotiation;
      if (due) {
        dueFulfilledCount += 1;
        if (!overdueEver) dueOnTimeCount += 1;
      }
      if (overdueEver) {
        overdueHistoryCount += 1;
        remediatedCount += 1;
      } else {
        onTimeFulfilledCount += 1;
      }
      commitments.push({
        commitmentId: row.id,
        deliverableKind: row.deliverableKind,
        recipientKind: row.recipientKind,
        faceValue: row.faceValue,
        settlementRuleVersion: row.settlementRuleVersion,
        deliveredAt: row.delivery.deliveredAt,
        effectiveDueAt,
        state: "fulfilled",
        overdueNow: false,
        overdueEver,
        remediated,
        pendingDebt: 0,
      });
      continue;
    }

    const overdueNow = input.asOf > effectiveDueAt;
    const overdueEver = overdueBeforeRenegotiation || overdueNow;
    pendingCount += 1;
    pendingFaceValue = safeAdd(pendingFaceValue, row.faceValue);
    if (overdueNow) {
      activeOverdueCount += 1;
      overdueDebt = safeAdd(overdueDebt, row.faceValue);
      overdueIds.push(row.id);
    }
    if (overdueEver) overdueHistoryCount += 1;
    commitments.push({
      commitmentId: row.id,
      deliverableKind: row.deliverableKind,
      recipientKind: row.recipientKind,
      faceValue: row.faceValue,
      settlementRuleVersion: row.settlementRuleVersion,
      deliveredAt: null,
      effectiveDueAt,
      state: overdueNow ? "overdue" : row.status === "partial_delivered" ? "partial_delivered" : "pending",
      overdueNow,
      overdueEver,
      remediated: false,
      pendingDebt: overdueNow ? row.faceValue : 0,
    });
  }

  const resolvedDenominator = dueFulfilledCount + activeOverdueCount;
  const onTimeRate = resolvedDenominator > 0 ? dueOnTimeCount / resolvedDenominator : null;

  return {
    studentId: input.studentId,
    asOf: input.asOf,
    pendingCount,
    pendingFaceValue,
    overdueDebt,
    overdueIds,
    overdueHistoryCount,
    fulfilledCount,
    onTimeFulfilledCount,
    remediatedCount,
    onTimeRate,
    commitments,
  };
}

export function projectStudentCreditSummary(rawLedger: unknown, rawCommitments: unknown, rawRule: unknown) {
  const ledger = projectCredit(rawLedger, rawRule);
  const obligations = projectCommitmentObligations(rawCommitments);
  if (ledger.studentId !== obligations.studentId) throw new Error("Mixed student summary scope");
  if (ledger.asOf !== obligations.asOf) throw new Error("Mismatched student summary asOf");

  const byId = new Map(obligations.commitments.map((c) => [c.commitmentId, c]));
  for (const contribution of ledger.contributions) {
    if (contribution.reversalId) continue;
    const commitment = byId.get(contribution.commitmentId);
    if (!commitment) throw new Error("Active Credit references missing commitment");
    if (
      commitment.state !== "fulfilled" ||
      commitment.faceValue !== contribution.faceValue ||
      commitment.deliveredAt !== contribution.deliveredAt ||
      commitment.settlementRuleVersion !== contribution.settlementRuleVersion
    ) {
      throw new Error("Active Credit does not match verified commitment");
    }
  }

  return {
    studentId: ledger.studentId,
    asOf: ledger.asOf,
    ledger,
    obligations,
  };
}

export type StudentCreditSummary = ReturnType<typeof projectStudentCreditSummary>;

export function aggregateHouseholdCreditReadOnly(householdId: string, studentSummaries: StudentCreditSummary[]) {
  const cleanHouseholdId = id.parse(householdId);
  const seen = new Set<string>();
  const expectedAsOf = studentSummaries[0]?.asOf;
  const expectedRuleVersion = studentSummaries[0]?.ledger.projectionRuleVersion;
  let totalCurrent = 0;
  let totalHistoricalGranted = 0;
  let totalHistoricalReversed = 0;
  let totalActiveFaceValue = 0;
  let totalOverdueDebt = 0;
  let totalPendingFaceValue = 0;

  for (const summary of studentSummaries) {
    if (seen.has(summary.studentId)) throw new Error("Duplicate student in household summary");
    if (summary.asOf !== expectedAsOf) throw new Error("Mismatched household summary asOf");
    if (summary.ledger.projectionRuleVersion !== expectedRuleVersion)
      throw new Error("Mismatched household summary rule version");
    seen.add(summary.studentId);
    totalCurrent += summary.ledger.current;
    totalHistoricalGranted = safeAdd(totalHistoricalGranted, summary.ledger.historicalGranted);
    totalHistoricalReversed = safeAdd(totalHistoricalReversed, summary.ledger.historicalReversed);
    totalActiveFaceValue = safeAdd(totalActiveFaceValue, summary.ledger.activeFaceValue);
    totalOverdueDebt = safeAdd(totalOverdueDebt, summary.obligations.overdueDebt);
    totalPendingFaceValue = safeAdd(totalPendingFaceValue, summary.obligations.pendingFaceValue);
  }

  return {
    householdId: cleanHouseholdId,
    readOnly: true as const,
    sharedBalance: false as const,
    studentCount: studentSummaries.length,
    totalCurrent,
    totalHistoricalGranted,
    totalHistoricalReversed,
    totalActiveFaceValue,
    totalOverdueDebt,
    totalPendingFaceValue,
    students: studentSummaries,
  };
}
