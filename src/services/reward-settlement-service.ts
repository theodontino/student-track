import type { Prisma } from "@/generated/prisma/client";
import { loadRewardRule } from "@/config/reward-rules";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { assertClassAvailable } from "./academic-scope-recycle-service";
import { sha256 } from "./feedback-plan-audit";

export const rewardPeriod = z.object({
  classId: z.string().trim().min(1),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  ruleVersion: z.string().trim().min(1).max(80),
}).strict();
type Period = z.infer<typeof rewardPeriod>;

function conflict(message: string): never {
  throw new ApiError(message, 409, "conflict", false);
}

// Read the whole class-month from the official event ledger. A card tap is never a reward source.
async function calculate(tx: Prisma.TransactionClient, input: Period) {
  const { classId, period, ruleVersion } = rewardPeriod.parse(input);
  const klass = await assertClassAvailable(classId, tx);
  const rule = await loadRewardRule(ruleVersion);
  const events = await tx.event.findMany({
    where: { type: "课堂表现", session: { classId, semesterId: klass.semesterId, type: "REGULAR", date: { startsWith: period + "-" } } },
    select: { id: true, studentId: true, sessionId: true, description: true, session: { select: { date: true } },
      student: { select: { name: true, enrollments: { where: { semesterId: klass.semesterId, classId }, select: { id: true } } } } },
    orderBy: { id: "asc" },
  });
  const entries = events.map(event => {
    if (!event.student.enrollments.length) conflict("课堂事件与学期班级归属不一致，请核对后结算");
    // Both factors use basis points. Round once after multiplying the independent factors.
    const numerator = BigInt(rule.basePoints) * BigInt(rule.eventBps) * BigInt(rule.periodBps);
    const points = Number((numerator + BigInt(50000000)) / BigInt(100000000));
    return { sourceEventId: event.id, studentId: event.studentId, studentName: event.student.name,
      sessionId: event.sessionId, date: event.session.date, description: event.description, points };
  });
  const previewHash = sha256(JSON.stringify({ classId, period, rule, entries }));
  return { classId, period, rule, entries, previewHash };
}

export async function previewSettlement(input: Period) {
  return prisma.$transaction(async tx => {
    const { classId, period } = rewardPeriod.parse(input);
    await assertClassAvailable(classId, tx);
    const frozen = await tx.rewardSettlement.findUnique({
      where: { classId_period: { classId, period } },
      include: { entries: { orderBy: { createdAt: "asc" } } },
    });
    if (frozen) return { frozen: true as const, ...frozen, rule: JSON.parse(frozen.ruleSnapshot) };
    return { frozen: false as const, ...await calculate(tx, input) };
  });
}

// Only the interactive teacher command calls the two write functions. Never expose them as Agent operations.
export async function settleReviewedPeriod(input: Period, reviewedHash: string) {
  return prisma.$transaction(async tx => {
    const { classId, period, ruleVersion } = rewardPeriod.parse(input);
    await assertClassAvailable(classId, tx);
    const previous = await tx.rewardSettlement.findUnique({ where: { classId_period: { classId, period } } });
    if (previous) {
      if (previous.previewHash !== reviewedHash || previous.ruleVersion !== ruleVersion) conflict("该班本月结算已经冻结");
      return previous;
    }
    const { entries, rule, previewHash } = await calculate(tx, input);
    if (!entries.length || previewHash !== reviewedHash) conflict("来源或规则已改变，或本期没有可结算事件，请重新预览");
    const ruleSnapshot = JSON.stringify(rule);
    const historic = await tx.rewardSettlement.findFirst({ where: { ruleVersion, ruleSnapshot: { not: ruleSnapshot } } });
    if (historic) conflict("旧规则版本已用于结算，更改规则请使用新版本号");
    return tx.rewardSettlement.create({ data: {
      classId, period, ruleVersion, ruleSnapshot, previewHash,
      entries: { create: entries.map(({ studentId, sourceEventId, sessionId, points, date }) => ({
        studentId, period, points, sourceEventId, sourceKey: "event:" + sourceEventId,
        ruleSnapshot: JSON.stringify({ ...rule, sessionId, date, rounding: "half_up" }),
      })) },
    } });
  });
}

export async function reverseReviewedEntry(entryId: string, settlementId: string) {
  return prisma.$transaction(async tx => {
    const entry = await tx.rewardEntry.findFirst({ where: { id: entryId, settlementId, reversalOf: null },
      include: { settlement: true } });
    if (!entry?.settlement) conflict("找不到该结算内的原始积分记录");
    await assertClassAvailable(entry.settlement.classId, tx);
    return tx.rewardEntry.upsert({
      where: { reversalOf: entryId }, update: {},
      create: { studentId: entry.studentId, period: entry.period, sourceKey: "reverse:" + entryId,
        settlementId, points: -entry.points, ruleSnapshot: entry.ruleSnapshot, reversalOf: entryId },
    });
  });
}
