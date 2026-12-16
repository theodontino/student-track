import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { computeElementResetConfigHash, elementResetScheduleSchema } from "@/config/element-reset-rules";
import { ServiceError } from "@/services/service-error";
import { evaluateAutoResetExecution, evaluateManualResetExecution, previewElementReset } from "./element-reset";
import { canonicalSha256 } from "./canonical-hash";

const requestSchema = z.strictObject({
  schedule: elementResetScheduleSchema,
  nodeId: z.string().trim().min(1),
  // Explicitly reviewed compatibility policy; no migration/backfill or invented opening points.
  balancePolicy: z.literal("reviewed_legacy_net"),
  authorizationWindow: z.strictObject({validFrom:z.int().nonnegative(),validUntil:z.int().nonnegative()}).optional(),
});

export async function prepareReset(tx: Prisma.TransactionClient, raw: unknown) {
  const { schedule:requestedSchedule, nodeId, balancePolicy, authorizationWindow } = requestSchema.parse(raw);
  // The requested time window is a proposal, not authority. Only a persisted teacher
  // approval later supplies the effective authorization timestamp.
  let schedule = requestedSchedule;
  if (schedule.mode === "preauthorized_auto") {
    const window = authorizationWindow ?? schedule.preauthorization;
    if (!window || window.validFrom > window.validUntil)
      throw new ServiceError("预授权必须明确有效时间窗口",400);
    schedule = elementResetScheduleSchema.parse({...schedule,preauthorization:{
      authorizedBy:"teacher", authorizedAt:0, validFrom:window.validFrom, validUntil:window.validUntil,
      authorizedConfigHash:computeElementResetConfigHash(schedule), disabled:false,
    }});
  } else if (schedule.preauthorization || authorizationWindow) {
    throw new ServiceError("手动清算不接受预授权参数",400);
  }
  if (schedule.lateEntryPolicy !== "next_period_carry")
    throw new ServiceError("旧奖励流水缺少独立发生时点，暂仅支持按实际入账时间结转",409);
  const index = schedule.nodes.findIndex(n => n.nodeId === nodeId);
  if (index < 0) throw new ServiceError("节点不属于当前清算计划", 400);
  const scope = schedule.scope;
  const classIds = scope.kind === "class_ids" ? [...new Set(scope.classIds)].sort() : undefined;
  if (scope.kind === "class_ids" && classIds!.length !== scope.classIds.length)
    throw new ServiceError("清算范围包含重复班级", 400);
  const classes = await tx.class.findMany({
    where: { id: classIds ? { in: classIds } : undefined, deletedAt: null, semester: { deletedAt: null } },
    select: { id: true },
  });
  if (classIds && classes.length !== classIds.length) throw new ServiceError("清算班级不可用", 409);
  const roster = await tx.studentClassEnrollment.findMany({
    where: { classId: { in: classes.map(c => c.id) }, rosterStatus: "ACTIVE", semester: { deletedAt: null } },
    select: { studentId: true, student: { select: { name: true } } }, orderBy: { studentId: "asc" },
  });
  const names = new Map(roster.map(r => [r.studentId, r.student.name]));
  const studentIds = [...names.keys()];
  if (!studentIds.length) throw new ServiceError("清算范围内没有在读学生", 409);
  const scopeKey = canonicalSha256(classIds ?? "all_students");
  const history = await tx.elementResetExecution.findMany({
    where: { quarterKey: schedule.quarterKey, scopeKey }, orderBy: { cutoffAt: "asc" },
  });
  const configHash = computeElementResetConfigHash(schedule);
  if (history.length !== index || history.some((h,i) => h.configHash !== configHash ||
      h.nodeId !== schedule.nodes[i]!.nodeId || +h.cutoffAt !== schedule.nodes[i]!.cutoffAt))
    throw new ServiceError("请按同一配置依次完成两个清算节点", 409);
  const cutoff = schedule.nodes[index]!.cutoffAt;
  if (schedule.mode==="preauthorized_auto" &&
      (cutoff<schedule.preauthorization!.validFrom || cutoff>schedule.preauthorization!.validUntil))
    throw new ServiceError("节点不在预授权窗口内",409);
  const rewards = await tx.rewardEntry.findMany({
    where: { studentId: { in: studentIds }, createdAt: { lte: new Date(cutoff) } },
    orderBy: { id: "asc" },
  });
  const clears = await tx.elementResetStudentEntry.findMany({
    where: { studentId: { in: studentIds } }, include: { execution: true }, orderBy: { id: "asc" },
  });
  if (clears.some(c => +c.execution.cutoffAt >= cutoff ||
      (c.execution.quarterKey === schedule.quarterKey && c.execution.scopeKey !== scopeKey)))
    throw new ServiceError("学生存在重复、倒序或重叠范围的清算", 409);
  const entries = [
    ...rewards.filter(r => r.points).map(r => ({
      id: "reward:" + r.id, studentId: r.studentId, kind: r.points > 0 ? "award" : "reversal",
      points: Math.abs(r.points), occurredAt: +r.createdAt, recordedAt: +r.createdAt, sourceKey: r.sourceKey,
    })),
    // This is the CURRENT sequential economic projection, not a reconstruction of
    // what was known at a historical instant. A completed prior reset is effective
    // at its cutoff even when processed late. Corrections carry at actual recording.
    ...clears.filter(c => c.clearedAmount && (!c.reversalOfId || +c.createdAt <= cutoff)).map(c => ({
      id: "reset:" + c.id, studentId: c.studentId, kind: c.clearedAmount > 0 ? "reset" : "award",
      points: Math.abs(c.clearedAmount), occurredAt: c.reversalOfId ? +c.createdAt : +c.execution.cutoffAt,
      recordedAt: c.reversalOfId ? +c.createdAt : +c.execution.cutoffAt, sourceKey: c.id,
    })),
  ];
  const preview = previewElementReset(schedule, nodeId, entries, studentIds);
  // Bind underlying fact identities, even if two changes happen to leave the net unchanged.
  const sourceFingerprint = canonicalSha256({
    rewards: rewards.map(r => ({ id:r.id, studentId:r.studentId, period:r.period, sourceKey:r.sourceKey,
      points:r.points, ruleSnapshot:r.ruleSnapshot, recordedAt:+r.createdAt, reversalOf:r.reversalOf,
      settlementId:r.settlementId })),
    prior: clears.filter(c => !c.reversalOfId || +c.createdAt <= cutoff).map(c => ({
      id:c.id, studentId:c.studentId, clearedAmount:c.clearedAmount, reversalOfId:c.reversalOfId,
      recordedAt:+c.createdAt, cutoffAt:+c.execution.cutoffAt, completedAt:+c.execution.completedAt,
    })),
  });
  const payload = { schedule, nodeId, balancePolicy, rosterBasis: "current_active_enrollment",
    sourceFingerprint, previewHash: preview.previewHash,
    items: preview.items.map(i => ({ studentId: i.studentId, name: names.get(i.studentId)!,
      balance: i.availableBalance, clear: i.clearPoints, cumulativeEarned: i.cumulativeEarned })) };
  return { payload, scopeKey, studentIds, entries, preview };
}

export async function settleFrozenReset(tx: Prisma.TransactionClient, raw: Record<string, unknown>,
  approval: { id: string; approvedAt: Date; approvedBy: string; scheduled?:boolean }) {
  if (!raw.schedule || !raw.nodeId) throw new ServiceError("缺少冻结计划，未执行任何清算", 409);
  const { payload, scopeKey, studentIds, entries, preview } = await prepareReset(tx,
    { schedule: raw.schedule, nodeId: raw.nodeId, balancePolicy: raw.balancePolicy });
  if (canonicalSha256(payload) !== canonicalSha256(raw))
    throw new ServiceError("清算范围或余额已变化，请重新预览并审批", 409);
  const { schedule, nodeId } = payload;
  const now = new Date();
  if (schedule.mode === "preauthorized_auto") {
    const auth = schedule.preauthorization;
    if (!auth || auth.authorizedConfigHash !== preview.configHash)
      throw new ServiceError("预授权配置无效", 409);
    // The persisted teacher decision is the authority; never use a client timestamp.
    const result = evaluateAutoResetExecution({ ...schedule, preauthorization: {
      ...auth, authorizedAt: +approval.approvedAt,
    } }, nodeId, entries, +now, studentIds);
    if (!result.executable) throw new ServiceError("预授权清算阻断: " + result.reason, 409);
  } else {
    if (+approval.approvedAt < preview.cutoffAt)
      throw new ServiceError("手动清算必须在截止后确认", 409);
    const result = evaluateManualResetExecution(schedule, nodeId, entries, {
      confirmedBy:"teacher", confirmationRef:approval.id, reviewedHash:preview.previewHash, executedAt:+now,
    }, studentIds);
    if (!result.executable) throw new ServiceError("手动清算阻断: " + result.reason, 409);
  }
  // Approval state and every ledger row commit together in the caller's transaction.
  const key="batch-reset:"+approval.id+(approval.scheduled?":"+nodeId:"");
  return tx.elementResetExecution.create({
    data: {
      quarterKey: schedule.quarterKey, nodeId, scopeKey, mode:schedule.mode,
      cutoffAt:new Date(preview.cutoffAt), completedAt:now, configHash:preview.configHash,
      previewHash:preview.previewHash, idempotencyKey:key,
      authorizedBy:approval.approvedBy, authorizedAt:approval.approvedAt, approvalBatchId:approval.id,
      entries: { create:preview.items.map(i => ({
        studentId:i.studentId, entryKind:i.clearPoints > 0 ? "reset_clear" : "zero_balance_complete",
        balanceBefore:i.availableBalance, clearedAmount:i.clearPoints,
        balanceAfter:i.availableBalance-i.clearPoints,
        idempotencyKey:key+":"+i.studentId,
      })) },
    }, include:{ entries:true },
  });
}
