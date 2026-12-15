import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { experimentalCreditFaceValues } from "@/config/credit-rules";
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
  faceValue: z.int().refine((v) => ALLOWED_FACE_VALUES.has(v), "面值必须属于配置允许档位 (1/3/5/8/13)"),
  ruleVersion: z.string().trim().min(1).default(experimentalCreditFaceValues.version),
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
  const effectiveDueAt = parseIsoOrDayEnd(input.dueDate);

  const existing = await db.teachingCommitment.findUnique({ where: { sourceKey: input.sourceKey } });
  if (existing) {
    if (existing.studentId !== input.studentId) {
      throw new ServiceError("sourceKey 已被其他学生的承诺占用，禁止跨生混用", 409);
    }
    return existing;
  }

  return db.teachingCommitment.create({
    data: {
      sourceKey: input.sourceKey,
      studentId: input.studentId,
      action: input.action,
      dueDate: input.dueDate,
      status: "active",
      faceValue: input.faceValue,
      ruleVersion: input.ruleVersion,
      effectiveDueAt,
      renegotiationHistoryJson: "[]",
    },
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
  const row = await db.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
  if (!row) throw new ServiceError("承诺不存在", 404);
  if (row.status === "fulfilled" || row.status === "cancelled") {
    throw new ServiceError(`承诺当前状态为 ${row.status}，无法改期`, 409);
  }
  const at = input.renegotiatedAt ?? new Date();
  const prevDue = row.effectiveDueAt ?? parseIsoOrDayEnd(row.dueDate);
  if (input.newDueAt.getTime() <= prevDue.getTime()) {
    throw new ServiceError("新截止时间必须晚于当前截止时间", 400);
  }
  const history: RenegotiationRecord[] = JSON.parse(row.renegotiationHistoryJson || "[]");
  history.push({
    previousDueAt: prevDue.toISOString(),
    newDueAt: input.newDueAt.toISOString(),
    renegotiatedAt: at.toISOString(),
    reason,
    wasAlreadyOverdue: at.getTime() > prevDue.getTime(),
    actorId: input.actor.actorId,
  });

  return db.teachingCommitment.update({
    where: { id: row.id },
    data: {
      effectiveDueAt: input.newDueAt,
      status: "active",
      renegotiationHistoryJson: JSON.stringify(history),
    },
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
  const row = await db.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
  if (!row) throw new ServiceError("承诺不存在", 404);
  if (row.status === "fulfilled") throw new ServiceError("已履约结算的承诺不可取消，请走冲正流程", 409);
  if (row.status === "cancelled") return row;
  return db.teachingCommitment.update({
    where: { id: row.id },
    data: {
      status: "cancelled",
      cancelledAt: input.cancelledAt ?? new Date(),
      cancelReason: reason,
    },
  });
}

export async function confirmCommitmentDeliveryAndSettleCredit(
  db: PrismaClient,
  input: {
    commitmentId: string;
    deliveredAt: Date;
    idempotencyKey: string;
    approvalBatchId?: string;
    note?: string;
    actor: LedgerActor;
  },
) {
  assertTeacher(input.actor, "确认履约并结算 Credit");
  const key = input.idempotencyKey.trim();
  if (!key) throw new ServiceError("必须提供幂等键 idempotencyKey", 400);

  return db.$transaction(async (tx) => {
    const existingLedger = await tx.creditLedgerEntry.findUnique({
      where: { idempotencyKey: key },
    });
    if (existingLedger) {
      const commitment = await tx.teachingCommitment.findUniqueOrThrow({
        where: { id: input.commitmentId },
      });
      return { commitment, ledgerEntry: existingLedger, idempotentReplay: true };
    }

    const commitment = await tx.teachingCommitment.findUnique({ where: { id: input.commitmentId } });
    if (!commitment) throw new ServiceError("承诺不存在", 404);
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
    const delta = isOnTime ? commitment.faceValue : -commitment.faceValue;
    const confirmedAt = new Date();

    const updatedCommitment = await tx.teachingCommitment.update({
      where: { id: commitment.id },
      data: {
        status: "fulfilled",
        deliveredAt: input.deliveredAt,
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
        note: input.note ?? (isOnTime ? "按时交付结算" : "逾期交付扣减"),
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
    if (replay) return { entry: replay, idempotentReplay: true };

    const original = await tx.creditLedgerEntry.findUnique({ where: { id: input.entryId } });
    if (!original) throw new ServiceError("待冲正的 Credit 账本记录不存在", 404);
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
}

export async function queryStudentCreditSummary(
  db: PrismaClient,
  input: { studentId: string; asOf?: Date },
): Promise<StudentCreditSummary> {
  const asOf = input.asOf ?? new Date();
  const [commitments, ledgerEntries] = await Promise.all([
    db.teachingCommitment.findMany({
      where: { studentId: input.studentId, faceValue: { not: null } },
      orderBy: { createdAt: "asc" },
    }),
    db.creditLedgerEntry.findMany({
      where: { studentId: input.studentId, occurredAt: { lte: asOf } },
      orderBy: { occurredAt: "asc" },
    }),
  ]);

  if (commitments.length === 0 && ledgerEntries.length === 0) {
    return {
      current: null,
      overdueDebt: null,
      onTimeRate: null,
      fulfilledCount: 0,
      activeOverdueCount: 0,
      cancelledCount: 0,
      overdueHistoryCount: 0,
    };
  }

  let fulfilledCount = 0;
  let fulfilledOnTime = 0;
  let activeOverdueCount = 0;
  let overdueDebt = 0;
  let cancelledCount = 0;
  let overdueHistoryCount = 0;

  for (const c of commitments) {
    const history: RenegotiationRecord[] = JSON.parse(c.renegotiationHistoryJson || "[]");
    const priorOverdueCount = history.filter((h) => h.wasAlreadyOverdue).length;
    overdueHistoryCount += priorOverdueCount;
    const dueAt = c.effectiveDueAt ?? parseIsoOrDayEnd(c.dueDate);

    if (c.status === "cancelled") {
      cancelledCount += 1;
      continue;
    }
    if (c.status === "fulfilled" && c.deliveredAt) {
      fulfilledCount += 1;
      const onTime = c.deliveredAt.getTime() <= dueAt.getTime() && priorOverdueCount === 0;
      if (onTime) fulfilledOnTime += 1;
      else overdueHistoryCount += 1;
      continue;
    }
    if (asOf.getTime() > dueAt.getTime()) {
      activeOverdueCount += 1;
      overdueDebt += c.faceValue ?? 0;
    }
  }

  const current = ledgerEntries.reduce((sum, e) => sum + e.delta, 0);
  const denom = fulfilledCount + activeOverdueCount;
  const onTimeRate = denom > 0 ? Number((fulfilledOnTime / denom).toFixed(4)) : null;

  return {
    current,
    overdueDebt,
    onTimeRate,
    fulfilledCount,
    activeOverdueCount,
    cancelledCount,
    overdueHistoryCount,
  };
}

export async function executeElementResetLedger(
  db: PrismaClient,
  input: {
    quarterKey: string;
    nodeId: string;
    scopeKey: string;
    studentIds: string[];
    mode: "manual_confirm" | "preauthorized_auto";
    cutoffAt: Date;
    completedAt?: Date;
    configHash: string;
    previewHash: string;
    idempotencyKey: string;
    authorizedAt: Date;
    approvalBatchId?: string;
    actor: LedgerActor;
  },
) {
  if (input.mode === "manual_confirm") {
    assertTeacher(input.actor, "执行元素分双节点清算");
  } else if (!input.actor.actorId.trim()) {
    throw new ServiceError("预授权清算必须记录授权主体", 403);
  }

  const completedAt = input.completedAt ?? new Date();
  if (completedAt.getTime() < input.cutoffAt.getTime()) {
    throw new ServiceError("清算完成时间 completedAt 不得早于截止时间 cutoffAt", 400);
  }
  if (!/^\d{4}-Q[1-4]$/.test(input.quarterKey)) {
    throw new ServiceError("quarterKey 必须符合 YYYY-Q[1-4] 格式", 400);
  }

  return db.$transaction(async (tx) => {
    const replay = await tx.elementResetExecution.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { entries: true },
    });
    if (replay) return { execution: replay, idempotentReplay: true };

    const laterExecution = await tx.elementResetExecution.findFirst({
      where: {
        quarterKey: input.quarterKey,
        scopeKey: input.scopeKey,
        cutoffAt: { gt: input.cutoffAt },
      },
      select: { id: true, nodeId: true },
    });
    if (laterExecution) {
      throw new ServiceError(`同季度已存在更晚的清算节点 (${laterExecution.nodeId})，禁止倒序清算`, 409);
    }

    const execution = await tx.elementResetExecution.create({
      data: {
        quarterKey: input.quarterKey,
        nodeId: input.nodeId,
        scopeKey: input.scopeKey,
        mode: input.mode,
        cutoffAt: input.cutoffAt,
        completedAt,
        configHash: input.configHash,
        previewHash: input.previewHash,
        idempotencyKey: input.idempotencyKey,
        authorizedBy: input.actor.actorId,
        authorizedAt: input.authorizedAt,
        approvalBatchId: input.approvalBatchId ?? null,
      },
    });

    const uniqueStudents = Array.from(new Set(input.studentIds));
    const createdEntries = [];
    for (const studentId of uniqueStudents) {
      const [rewards, priorClears] = await Promise.all([
        tx.rewardEntry.findMany({
          where: { studentId, createdAt: { lte: input.cutoffAt } },
          select: { points: true },
        }),
        tx.elementResetStudentEntry.findMany({
          where: { studentId },
          select: { clearedAmount: true },
        }),
      ]);
      const earnedNet = rewards.reduce((s, r) => s + r.points, 0);
      const alreadyCleared = priorClears.reduce((s, c) => s + c.clearedAmount, 0);
      const balanceBefore = earnedNet - alreadyCleared;
      const clearedAmount = balanceBefore > 0 ? balanceBefore : 0;
      const balanceAfter = balanceBefore - clearedAmount;
      const entryKind = balanceBefore > 0 ? "reset_clear" : "zero_balance_complete";

      const entry = await tx.elementResetStudentEntry.create({
        data: {
          executionId: execution.id,
          studentId,
          entryKind,
          balanceBefore,
          clearedAmount,
          balanceAfter,
          idempotencyKey: `${input.idempotencyKey}:${studentId}`,
        },
      });
      createdEntries.push(entry);
    }

    return {
      execution: { ...execution, entries: createdEntries },
      idempotentReplay: false,
    };
  });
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
    if (replay) return { entry: replay, idempotentReplay: true };

    const orig = await tx.elementResetStudentEntry.findUnique({ where: { id: input.entryId } });
    if (!orig) throw new ServiceError("待冲正的元素分清算记录不存在", 404);
    const existingRev = await tx.elementResetStudentEntry.findUnique({
      where: { reversalOfId: orig.id },
    });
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
      select: { clearedAmount: true },
    }),
  ]);

  const legacyNet = rewardEntries.reduce((sum, r) => sum + r.points, 0);
  if (resetEntries.length === 0) {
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
