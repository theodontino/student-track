import { inTransaction, type LedgerDatabase } from "./transaction";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { creditDeliverableKinds, experimentalCreditFaceValues, experimentalCreditRule } from "@/config/credit-rules";
import { projectStudentCreditSummary } from "@/services/evaluation/credit-commitments";
import { validEvidenceDay } from "@/services/evidence/time";
import type { TeachingCommitment } from "@/generated/prisma/client";
import { ServiceError } from "@/services/service-error";

export type LedgerActor = {
  role: "teacher" | "agent";
  actorId: string;
};

const ALLOWED_FACE_VALUES = new Set<number>(Object.values(experimentalCreditFaceValues.values));

function assertTeacher(actor: LedgerActor, actionLabel: string) {
  if (actor.role !== "teacher" || !actor.actorId.trim()) {
    throw new ServiceError(`仅教师本人可执行${actionLabel}，禁止 Agent 直接操作正式账本`, 403);
  }
}

function parseIsoOrDayEnd(dueDate: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    if (!validEvidenceDay(dueDate)) throw new ServiceError("无效截止日期", 400);
    return new Date(`${dueDate}T23:59:59.999Z`);
  }
  const d = new Date(dueDate);
  if (Number.isNaN(d.getTime())) throw new ServiceError("无效的截止日期格式", 400);
  return d;
}

const createCommitmentSchema = z.strictObject({
  sourceKey: z.string().trim().min(1),
  studentId: z.string().trim().min(1),
  action: z.string().trim().min(1),
  dueDate: z.string().trim().min(1),
  deliverableKind: z.enum(creditDeliverableKinds),
  recipientKind: z.enum(["parent", "student"]),
  promiseEvidenceRef: z.string().trim().min(1),
  promisedAt: z.iso.datetime({ offset: true }).optional(),
  faceValue: z.int().positive().optional(),
  ruleVersion: z.literal(experimentalCreditFaceValues.version).default(experimentalCreditFaceValues.version),
});

export async function createFormalCommitment(
  db: PrismaClient,
  rawInput: unknown,
  actor: LedgerActor,
) {
  assertTeacher(actor, "创建正式服务承诺");
  const input = createCommitmentSchema.parse(rawInput);
  const student = await db.student.findUnique({ where: { id: input.studentId }, select: { id: true } });
  if (!student) throw new ServiceError("目标学生不存在", 404);
  const now = new Date();
  const promisedAt = input.promisedAt ? new Date(input.promisedAt) : now;
  const effectiveDueAt = parseIsoOrDayEnd(input.dueDate);
  const faceValue = experimentalCreditFaceValues.values[input.deliverableKind];
  if (input.faceValue !== undefined && input.faceValue !== faceValue)
    throw new ServiceError("交付物类型与规则面值不一致", 400);
  if (promisedAt > now || effectiveDueAt < promisedAt)
    throw new ServiceError("承诺发生及到期时间不合法", 400);
  return db.$transaction(async (tx) => {
    const existing = await tx.teachingCommitment.findUnique({ where: { sourceKey: input.sourceKey } });
    if (existing) {
      if (!existing.promiseConfirmedAt || existing.studentId !== input.studentId ||
          existing.action !== input.action || existing.dueDate !== input.dueDate ||
          existing.faceValue !== faceValue || existing.ruleVersion !== input.ruleVersion ||
          existing.deliverableKind !== input.deliverableKind || existing.recipientKind !== input.recipientKind ||
          existing.promiseEvidenceRef !== input.promiseEvidenceRef ||
          (input.promisedAt && existing.promisedAt?.getTime() !== promisedAt.getTime()))
        throw new ServiceError("sourceKey 已绑定其他承诺事实或未经确认的旧候选", 409);
      return existing;
    }
    return tx.teachingCommitment.create({ data: {
      sourceKey: input.sourceKey, studentId: input.studentId, action: input.action,
      dueDate: input.dueDate, status: "active", faceValue, ruleVersion: input.ruleVersion,
      effectiveDueAt, renegotiationHistoryJson: "[]",
      deliverableKind: input.deliverableKind, recipientKind: input.recipientKind,
      promisedAt, promiseConfirmedAt: now, promiseConfirmedBy: actor.actorId,
      promiseEvidenceRef: input.promiseEvidenceRef,
    } });
  });
}

export interface RenegotiationRecord {
  previousDueAt: string;
  newDueAt: string;
  renegotiatedAt: string;
  reason: string;
  wasAlreadyOverdue: boolean;
  actorId: string;
}

function isConfirmedPromise(row: TeachingCommitment) {
  return row.promiseConfirmedAt !== null && row.promisedAt !== null &&
    Boolean(row.promiseConfirmedBy && row.promiseEvidenceRef && row.deliverableKind && row.recipientKind) &&
    row.ruleVersion === experimentalCreditFaceValues.version && row.faceValue !== null;
}

function requireConfirmedPromise(row: TeachingCommitment) {
  if (!isConfirmedPromise(row)) throw new ServiceError("承诺缺少教师确认或原始交付事实，不能进入正式账本", 409);
}

export async function renegotiateCommitment(
  db: PrismaClient,
  input: {
    commitmentId: string;
    newDueAt: Date;
    reason: string;
    renegotiatedAt?: Date;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "改期服务承诺");
  const reason = input.reason.trim();
  if (!reason) throw new ServiceError("改期必须提供原因", 400);
  return db.$transaction(async (tx) => {
  const row = await tx.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
  if (!row) throw new ServiceError("承诺不存在", 404);
  requireConfirmedPromise(row);
  if (row.status === "fulfilled" || row.status === "cancelled") {
    throw new ServiceError(`承诺当前状态为 ${row.status}，无法改期`, 409);
  }
  const at = input.renegotiatedAt ?? new Date();
  const prevDue = row.effectiveDueAt ?? parseIsoOrDayEnd(row.dueDate);
  if (!Number.isFinite(at.getTime()) || !Number.isFinite(input.newDueAt.getTime()) || at < row.promisedAt! || at > new Date() || input.newDueAt <= at || input.newDueAt <= prevDue) {
    throw new ServiceError("新截止时间必须晚于当前截止时间", 400);
  }
  const history: RenegotiationRecord[] = JSON.parse(row.renegotiationHistoryJson || "[]");
  if (history.some((h) => new Date(h.renegotiatedAt) >= at)) throw new ServiceError("改期时序不合法", 409);
  history.push({
    previousDueAt: prevDue.toISOString(),
    newDueAt: input.newDueAt.toISOString(),
    renegotiatedAt: at.toISOString(),
    reason,
    wasAlreadyOverdue: at.getTime() > prevDue.getTime(),
    actorId: input.actor.actorId,
  });

  return tx.teachingCommitment.update({
    where: { id: row.id },
    data: {
      effectiveDueAt: input.newDueAt,
      status: "active",
      renegotiationHistoryJson: JSON.stringify(history),
    },
  });
  });
}

export async function cancelCommitment(
  db: PrismaClient,
  input: {
    commitmentId: string;
    reason: string;
    cancelledAt?: Date;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "取消服务承诺");
  const reason = input.reason.trim();
  if (!reason) throw new ServiceError("取消承诺必须提供原因", 400);
  return db.$transaction(async (tx) => {
  const row = await tx.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
  if (!row) throw new ServiceError("承诺不存在", 404);
  requireConfirmedPromise(row);
  const at = input.cancelledAt ?? new Date();
  const history: RenegotiationRecord[] = JSON.parse(row.renegotiationHistoryJson || "[]");
  if (!Number.isFinite(at.getTime()) || at < row.promisedAt! || at > new Date() ||
      history.some(h => new Date(h.renegotiatedAt) > at)) throw new ServiceError("取消时间不合法", 409);
  if (row.status === "fulfilled") throw new ServiceError("已履约结算的承诺不可取消，请走冲正流程", 409);
  if (row.status === "cancelled") {
    if (row.cancelReason !== reason) throw new ServiceError("承诺已按其他理由取消", 409);
    return row;
  }
  return tx.teachingCommitment.update({
    where: { id: row.id },
    data: {
      status: "cancelled",
      cancelledAt: at,
      cancelledBy: input.actor.actorId,
      cancelReason: reason,
    },
  });
  });
}

export async function confirmCommitmentDeliveryAndSettleCredit(
  db: LedgerDatabase,
  input: {
    commitmentId: string;
    deliveredAt: Date;
    deliveryEvidenceRef: string;
    idempotencyKey: string;
    approvalBatchId?: string;
    note?: string;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "确认履约并结算 Credit");
  const key = input.idempotencyKey.trim();
  const evidenceRef = input.deliveryEvidenceRef?.trim();
  if (!key || !evidenceRef) throw new ServiceError("履约确认必须提供幂等键及实际交付证据", 400);

  return inTransaction(db, async (tx) => {
    const existingLedger = await tx.creditLedgerEntry.findUnique({
      where: { idempotencyKey: key },
    });
    if (existingLedger) {
      const commitment = await tx.teachingCommitment.findUniqueOrThrow({
        where: { id: input.commitmentId },
      });
      if (existingLedger.entryKind !== "delivery_settlement" ||
          existingLedger.commitmentId !== commitment.id || existingLedger.studentId !== commitment.studentId ||
          existingLedger.occurredAt.getTime() !== input.deliveredAt.getTime() ||
          commitment.deliveryEvidenceRef !== evidenceRef ||
          existingLedger.approvalBatchId !== (input.approvalBatchId ?? null))
        throw new ServiceError("幂等键已绑定其他履约请求", 409);
      return { commitment, ledgerEntry: existingLedger, idempotentReplay: true };
    }

    const commitment = await tx.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
    if (!commitment) throw new ServiceError("承诺不存在", 404);
    requireConfirmedPromise(commitment);
    const now = new Date();
    if (!Number.isFinite(input.deliveredAt.getTime()) || input.deliveredAt < commitment.promisedAt! || input.deliveredAt > now)
      throw new ServiceError("实际交付时间早于承诺或晚于确认时点", 400);
    if (commitment.status === "cancelled") {
      throw new ServiceError("已取消的承诺不能结算 Credit", 409);
    }
    if (commitment.status === "fulfilled") {
      throw new ServiceError("该承诺已完成结算，如需更正请走账本冲正", 409);
    }
    if (commitment.faceValue === null || !ALLOWED_FACE_VALUES.has(commitment.faceValue)) {
      throw new ServiceError("该承诺未配置有效 Credit 面值，无法进入正式 Credit 账本", 409);
    }

    const dueAt = commitment.effectiveDueAt ?? parseIsoOrDayEnd(commitment.dueDate);
    const history: RenegotiationRecord[] = JSON.parse(commitment.renegotiationHistoryJson || "[]");
    const hadPriorOverdue = history.some((h) => h.wasAlreadyOverdue);
    const isOnTime = input.deliveredAt.getTime() <= dueAt.getTime() && !hadPriorOverdue;
    if (history.some(h => new Date(h.renegotiatedAt) > input.deliveredAt))
      throw new ServiceError("实际交付早于已登记改期，需先更正承诺事实", 409);
    const delta = commitment.faceValue; // Late fulfillment earns Credit once; debt is independent.
    const confirmedAt = now;

    const updatedCommitment = await tx.teachingCommitment.update({
      where: { id: commitment.id },
      data: {
        status: "fulfilled",
        deliveredAt: input.deliveredAt,
        deliveryEvidenceRef: evidenceRef,
        confirmedAt,
        confirmedBy: input.actor.actorId,
      },
    });

    const ledgerEntry = await tx.creditLedgerEntry.create({
      data: {
        studentId: commitment.studentId,
        commitmentId: commitment.id,
        entryKind: "delivery_settlement",
        delta,
        faceValue: commitment.faceValue,
        ruleVersion: commitment.ruleVersion ?? experimentalCreditFaceValues.version,
        idempotencyKey: key,
        occurredAt: input.deliveredAt,
        confirmedBy: input.actor.actorId,
        confirmedAt,
        note: input.note ?? (isOnTime ? "按时交付结算" : "逾期补救完成，历史逾期保留"),
        approvalBatchId: input.approvalBatchId ?? null,
      },
    });

    return { commitment: updatedCommitment, ledgerEntry, idempotentReplay: false };
  });
}

export async function reverseCreditLedgerEntry(
  db: PrismaClient,
  input: {
    entryId: string;
    reason: string;
    idempotencyKey: string;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "冲正 Credit 账本");
  const key = input.idempotencyKey.trim();
  const reason = input.reason.trim();
  if (!key || !reason) throw new ServiceError("冲正必须提供幂等键与原因", 400);

  return db.$transaction(async (tx) => {
    const replay = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: key } });
    if (replay) {
      if (replay.entryKind !== "reversal" || replay.reversalOfId !== input.entryId ||
          replay.note !== `冲正(${input.entryId}): ${reason}`)
        throw new ServiceError("幂等键已绑定其他冲正请求", 409);
      return { entry: replay, idempotentReplay: true };
    }

    const original = await tx.creditLedgerEntry.findUnique({ where: { id: input.entryId } });
    if (!original) throw new ServiceError("待冲正的 Credit 账本记录不存在", 404);
    if (original.entryKind !== "delivery_settlement" || original.delta <= 0)
      throw new ServiceError("只能冲正正式正向履约分录", 409);
    const existingRev = await tx.creditLedgerEntry.findUnique({ where: { reversalOfId: original.id } });
    if (existingRev) throw new ServiceError("该 Credit 账本记录已被冲正，禁止重复冲正", 409);

    const reversal = await tx.creditLedgerEntry.create({
      data: {
        studentId: original.studentId,
        commitmentId: original.commitmentId,
        entryKind: "reversal",
        delta: -original.delta,
        faceValue: original.faceValue,
        ruleVersion: original.ruleVersion,
        idempotencyKey: key,
        reversalOfId: original.id,
        occurredAt: new Date(),
        confirmedBy: input.actor.actorId,
        note: `冲正(${original.id}): ${reason}`,
      },
    });
    return { entry: reversal, idempotentReplay: false };
  });
}

export interface StudentCreditSummary {
  current: number | null;
  overdueDebt: number | null;
  onTimeRate: number | null;
  fulfilledCount: number;
  activeOverdueCount: number;
  cancelledCount: number;
  overdueHistoryCount: number;
  projectionRuleVersion?: string;
  halfLifeDays?: number;
  historicalGranted?: number;
  historicalReversed?: number;
  historyStatus?: "partial" | "confirmed_subset";
}

export async function queryStudentCreditSummary(
  db: PrismaClient,
  input: { studentId: string; asOf?: Date },
): Promise<StudentCreditSummary> {
  const asOf = input.asOf ?? new Date();
  const [allCommitments, ledgerEntries] = await Promise.all([
    db.teachingCommitment.findMany({ where: { studentId: input.studentId }, orderBy: { createdAt: "asc" } }),
    db.creditLedgerEntry.findMany({
      where: { studentId: input.studentId, confirmedAt: { lte: asOf } },
      orderBy: { confirmedAt: "asc" },
    }),
  ]);
  const unknown: StudentCreditSummary = { current: null, overdueDebt: null, onTimeRate: null,
    fulfilledCount: 0, activeOverdueCount: 0, cancelledCount: 0, overdueHistoryCount: 0 };
  const commitments = allCommitments.filter(c => isConfirmedPromise(c) && c.promiseConfirmedAt! <= asOf);
  if (!commitments.length && !ledgerEntries.length) return unknown;
  // Old candidate promises and old nonconforming entries are never backfilled by inference.
  const validIds = new Set(commitments.map(c => c.id));
  if (ledgerEntries.some(e => !e.commitmentId || !validIds.has(e.commitmentId) ||
      !["delivery_settlement", "reversal"].includes(e.entryKind) ||
      (e.entryKind === "delivery_settlement" && (e.delta <= 0 || e.delta !== e.faceValue)))) return unknown;
  const obligations = commitments.map(c => {
    const history: RenegotiationRecord[] = JSON.parse(c.renegotiationHistoryJson || "[]");
    const delivered = c.status === "fulfilled" && c.deliveredAt && c.confirmedAt &&
      c.confirmedAt <= asOf && c.deliveryEvidenceRef && c.confirmedBy;
    const cancelled = c.status === "cancelled" && c.cancelledAt && c.cancelledAt <= asOf && c.cancelledBy;
    return {
      id: c.id, studentId: c.studentId, deliverableKind: c.deliverableKind,
      recipientKind: c.recipientKind, faceValue: c.faceValue, settlementRuleVersion: c.ruleVersion,
      promisedAt: c.promisedAt!.getTime(), dueAt: parseIsoOrDayEnd(c.dueDate).getTime(),
      confirmedBy: "teacher", confirmationRef: c.promiseEvidenceRef,
      status: delivered ? "fulfilled" : cancelled ? "cancelled" : c.status === "partial_delivered" ? "partial_delivered" : "active",
      renegotiations: history.map((r,i) => ({ id: `${c.id}:reneg:${i}`, dueAt: Date.parse(r.newDueAt),
        confirmedBy: "teacher", confirmationRef: `${r.actorId}:${r.reason}`, recordedAt: Date.parse(r.renegotiatedAt) })),
      ...(delivered ? { delivery: { deliveredAt: c.deliveredAt!.getTime(), deliveryConfirmedBy: "teacher",
        deliveryConfirmationRef: c.deliveryEvidenceRef } } : {}),
      ...(cancelled ? { cancellation: { cancelledAt: c.cancelledAt!.getTime(), cancelledBy: "teacher",
        confirmationRef: `${c.cancelledBy}:${c.cancelReason}`, reason: c.cancelReason ?? undefined } } : {}),
    };
  });
  const byId = new Map(commitments.map(c => [c.id,c]));
  const entries = ledgerEntries.map(e => {
    const common = { id: e.id, studentId: e.studentId, commitmentId: e.commitmentId!,
      recordedAt: e.confirmedAt.getTime(), confirmationRef: e.entryKind === "reversal" ? e.note : byId.get(e.commitmentId!)?.deliveryEvidenceRef };
    return e.entryKind === "reversal" ? { ...common, kind: "reversal", reversesId: e.reversalOfId }
      : { ...common, kind: "award", points: e.delta, deliveredAt: e.occurredAt.getTime(), settlementRuleVersion: e.ruleVersion };
  });
  try {
    const projected = projectStudentCreditSummary(
      { studentId: input.studentId, asOf: asOf.getTime(), periodStart: 0, entries },
      { studentId: input.studentId, asOf: asOf.getTime(), commitments: obligations }, experimentalCreditRule);
    return { current: projected.ledger.current, overdueDebt: projected.obligations.overdueDebt,
      onTimeRate: projected.obligations.onTimeRate,
      fulfilledCount: projected.obligations.fulfilledCount,
      activeOverdueCount: projected.obligations.overdueIds.length,
      cancelledCount: projected.obligations.commitments.filter(c => c.state === "cancelled").length,
      overdueHistoryCount: projected.obligations.overdueHistoryCount,
      projectionRuleVersion: projected.ledger.projectionRuleVersion,
      halfLifeDays: projected.ledger.halfLifeDays,
      historicalGranted: projected.ledger.historicalGranted, historicalReversed: projected.ledger.historicalReversed,
      historyStatus: allCommitments.length > commitments.length ? "partial" : "confirmed_subset",
    };
  } catch {
    // Invalid or incomplete ledger lineage cannot be shown as an official balance.
    return unknown;
  }
}

export async function reverseElementResetStudentEntry(
  db: PrismaClient,
  input: {
    entryId: string;
    idempotencyKey: string;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "冲正元素分清算记录");
  return db.$transaction(async (tx) => {
    const replay = await tx.elementResetStudentEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (replay) {
      if (replay.reversalOfId !== input.entryId) throw new ServiceError("清算冲正幂等键已绑定其他分录", 409);
      return { entry: replay, idempotentReplay: true };
    }

    const orig = await tx.elementResetStudentEntry.findUnique({ where: { id: input.entryId } });
    if (!orig) throw new ServiceError("待冲正的元素分清算记录不存在", 404);
    const existingRev = await tx.elementResetStudentEntry.findUnique({
      where: { reversalOfId: orig.id },
    });
    if (orig.reversalOfId || orig.clearedAmount <= 0) throw new ServiceError("仅可冲正原始正额清算", 409);
    if (existingRev) throw new ServiceError("该清算记录已被冲正", 409);

    const reversal = await tx.elementResetStudentEntry.create({
      data: {
        executionId: orig.executionId,
        studentId: orig.studentId,
        entryKind: "late_entry_reversal",
        balanceBefore: orig.balanceAfter,
        clearedAmount: -orig.clearedAmount,
        balanceAfter: orig.balanceBefore,
        reversalOfId: orig.id,
        idempotencyKey: input.idempotencyKey,
      },
    });
    return { entry: reversal, idempotentReplay: false };
  });
}

export async function queryStudentElementPointsSummary(
  db: PrismaClient,
  input: { studentId: string; asOf?: Date },
) {
  const asOf = input.asOf ?? new Date();
  const [rewardEntries, resetEntries] = await Promise.all([
    db.rewardEntry.findMany({
      where: { studentId: input.studentId, createdAt: { lte: asOf } },
      select: { points: true },
    }),
    db.elementResetStudentEntry.findMany({
      where: { studentId: input.studentId, createdAt: { lte: asOf } },
      select: { clearedAmount: true, execution: { select: { approvalBatch: { select: { status: true, batchType: true,approvedAt:true,approvedBy:true } } } } },
    }),
  ]);

  const legacyNet = rewardEntries.reduce((sum, r) => sum + r.points, 0);
  if (resetEntries.length === 0 || resetEntries.some(e => {
    const b=e.execution.approvalBatch;
    if(b?.batchType==="scheduled_reset")return !b.approvedAt||!b.approvedBy;
    return b?.status!=="executed"||b.batchType!=="element_reset";
  })) {
    return {
      availableBalance: null,
      cumulativeEarned: null,
      historicalCleared: null,
      legacyNet,
    };
  }
  const cumulativeEarned = rewardEntries.filter((r) => r.points > 0).reduce((s, r) => s + r.points, 0);
  const historicalCleared = resetEntries.reduce((s, e) => s + e.clearedAmount, 0);
  const availableBalance = legacyNet - historicalCleared;
  return {
    availableBalance,
    cumulativeEarned,
    historicalCleared,
    legacyNet,
  };
}
