import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  cancelCommitment,
  confirmCommitmentDeliveryAndSettleCredit,
  createFormalCommitment,
  queryStudentCreditSummary,
  queryStudentElementPointsSummary,
  renegotiateCommitment,
  reverseCreditLedgerEntry,
  reverseElementResetStudentEntry,
} from "@/services/evaluation/formal-ledger-service";
import { prepareReset } from "@/services/evaluation/persisted-reset";
import { freezePersistedApprovalBatch, decideApprovalBatch, executeApprovedBatch } from "@/services/evaluation/formal-approval-service";
import { runRegisteredB4ReportQuery } from "@/services/b4-ui/report-query-registry";

const P = "b5-ldg-";
const TEACHER = { role: "teacher" as const, actorId: "teacher-main" };
const AGENT = { role: "agent" as const, actorId: "agent-assistant" };

async function seedStudents(tag: string) {
  const sem = await prisma.semester.create({
    data: { id: `${P}${tag}-sem`, name: `B5 Ledger ${tag}`, startDate: "2026-09-01", endDate: "2027-01-31" },
  });
  const cls = await prisma.class.create({
    data: { id: `${P}${tag}-cls`, code: `${P}${tag}-CLS`, name: "B5 账本班", semesterId: sem.id },
  });
  const s1 = await prisma.student.create({
    data: { id: `${P}${tag}-s1`, studentId: `${P}${tag}-S01`, name: "周明远", gender: "男" },
  });
  const s2 = await prisma.student.create({
    data: { id: `${P}${tag}-s2`, studentId: `${P}${tag}-S02`, name: "许知微", gender: "女" },
  });
  await prisma.studentClassEnrollment.createMany({
    data: [
      { semesterId: sem.id, classId: cls.id, studentId: s1.id },
      { semesterId: sem.id, classId: cls.id, studentId: s2.id },
    ],
  });
  return { sem, cls, s1, s2 };
}

afterEach(async () => {
  // Remove synthetic academic scopes; leave append-only student ledger/audit facts
  // in the isolated DB. A soft-deleted fixture would leak into global purge tests.
  await prisma.eventAssessment.deleteMany({ where: { studentId: { startsWith: P } } });
  await prisma.event.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.classSession.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.studentClassEnrollment.deleteMany({ where: { semesterId: { startsWith: P } } });
  await prisma.class.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.semester.deleteMany({ where: { id: { startsWith: P } } });
});

describe("B5-02 formal commitment, Credit ledger, and Element Reset ledger", () => {
  it("tracks single-student commitments, preserves late renegotiation overdue history, excludes cancelled from onTimeRate, supports idempotent settlement and reversal, and blocks direct UPDATE/DELETE via SQLite triggers", async () => {
    const { sem, cls, s1 } = await seedStudents("credit");

    await expect(
      createFormalCommitment(
        prisma,
        { sourceKey: `${P}c0`, studentId: s1.id, action: "订正卷子", dueDate: "2026-10-10", faceValue: 5, deliverableKind: "targeted_practice", recipientKind: "parent", promisedAt: "2026-10-01T00:00:00.000Z", promiseEvidenceRef: "example-teacher-promise" },
        AGENT,
      ),
    ).rejects.toThrow(/仅教师/);

    const c1 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c1`, studentId: s1.id, action: "完成离子反应专项", dueDate: "2026-10-10", faceValue: 5, deliverableKind: "targeted_practice", recipientKind: "parent", promisedAt: "2026-10-01T00:00:00.000Z", promiseEvidenceRef: "example-teacher-promise" },
      TEACHER,
    );
    const c2 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c2`, studentId: s1.id, action: "补交错题本", dueDate: "2026-10-12", faceValue: 3, deliverableKind: "personalized_feedback", recipientKind: "parent", promisedAt: "2026-10-01T00:00:00.000Z", promiseEvidenceRef: "example-teacher-promise" },
      TEACHER,
    );
    const c3 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c3`, studentId: s1.id, action: "额外加练", dueDate: "2026-10-15", faceValue: 8, deliverableKind: "full_exam_analysis", recipientKind: "parent", promisedAt: "2026-10-01T00:00:00.000Z", promiseEvidenceRef: "example-teacher-promise" },
      TEACHER,
    );

    // c1 delivered on time -> +5
    const s1Settle = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c1.id,
      deliveredAt: new Date("2026-10-10T10:00:00.000Z"),
      deliveryEvidenceRef: "example-delivery-c1",
      idempotencyKey: `${P}idem-c1`,
      actor: TEACHER,
    });
    expect(s1Settle.ledgerEntry.delta).toBe(5);
    expect(s1Settle.idempotentReplay).toBe(false);

    // Idempotent replay
    const replay = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c1.id,
      deliveredAt: new Date("2026-10-10T10:00:00.000Z"),
      deliveryEvidenceRef: "example-delivery-c1",
      idempotencyKey: `${P}idem-c1`,
      actor: TEACHER,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.ledgerEntry.id).toBe(s1Settle.ledgerEntry.id);

    // c2 late renegotiated AFTER original dueDate -> historical overdue preserved
    await renegotiateCommitment(prisma, {
      commitmentId: c2.id,
      newDueAt: new Date("2026-10-16T23:59:59.000Z"),
      renegotiatedAt: new Date("2026-10-13T09:00:00.000Z"),
      reason: "生病请假延后",
      actor: TEACHER,
    });
    const s2Settle = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c2.id,
      deliveredAt: new Date("2026-10-15T10:00:00.000Z"),
      deliveryEvidenceRef: "example-delivery-c2",
      idempotencyKey: `${P}idem-c2`,
      actor: TEACHER,
    });
    // Late remediation earns positive Credit; overdue history is independent.
    expect(s2Settle.ledgerEntry.delta).toBe(3);

    // c3 cancelled -> excluded from onTimeRate denominator
    await cancelCommitment(prisma, { commitmentId: c3.id, reason: "教学计划调整", actor: TEACHER });

    const asOf = new Date();
    const expected = (points: number, date: string, at: number) =>
      points * 2 ** (-(at - Date.parse(date)) / (90 * 86400000));
    const summary = await queryStudentCreditSummary(prisma, { studentId: s1.id, asOf });
    expect(summary.current).toBeCloseTo(expected(5,"2026-10-10T10:00:00.000Z",asOf.getTime()) +
      expected(3,"2026-10-15T10:00:00.000Z",asOf.getTime()), 10);
    expect(summary.historicalGranted).toBe(8);
    expect((await queryStudentCreditSummary(prisma, {
      studentId: s1.id, asOf: new Date("2026-10-20T00:00:00.000Z"),
    })).current).toBeNull(); // not yet teacher-confirmed at that time
    expect(summary.fulfilledCount).toBe(2);
    expect(summary.cancelledCount).toBe(1);
    expect(summary.onTimeRate).toBe(0.5); // 1 on time / 2 fulfilled (c3 excluded)
    expect(summary.overdueHistoryCount).toBeGreaterThanOrEqual(1);

    // POP exposes real Credit summary
    const pop = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.pop.student_live",
        params: {
          semesterId: sem.id,
          classId: cls.id,
          studentId: s1.id,
          from: "2026-10-01",
          through: "2026-10-31",
        },
      },
      { classIds: [cls.id], studentIds: [s1.id] },
    );
    if (pop.queryId !== "b4.pop.student_live") throw new Error("Unexpected queryId");
    expect(pop.popProps.credit.current).toBeCloseTo(
      expected(5,"2026-10-10T10:00:00.000Z",pop.definition.queryRef.asOf) +
      expected(3,"2026-10-15T10:00:00.000Z",pop.definition.queryRef.asOf), 10);
    expect(pop.popProps.credit.onTimeRate).toBe(0.5);

    // SQLite trigger blocks direct UPDATE and DELETE on CreditLedgerEntry
    await expect(
      prisma.$executeRawUnsafe(`UPDATE CreditLedgerEntry SET delta = 999 WHERE id = '${s1Settle.ledgerEntry.id}'`),
    ).rejects.toThrow(/immutable credit ledger/);
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM CreditLedgerEntry WHERE id = '${s1Settle.ledgerEntry.id}'`),
    ).rejects.toThrow(/immutable credit ledger/);

    // Reversal entry works cleanly
    const rev = await reverseCreditLedgerEntry(prisma, {
      entryId: s2Settle.ledgerEntry.id,
      reason: "教师复核撤回第二次交付",
      idempotencyKey: `${P}rev-c2`,
      actor: TEACHER,
    });
    expect(rev.entry.delta).toBe(-3);
    const after = new Date();
    const summaryAfterRev = await queryStudentCreditSummary(prisma, { studentId: s1.id, asOf: after });
    expect(summaryAfterRev.current).toBeCloseTo(expected(5,"2026-10-10T10:00:00.000Z",after.getTime()),10);
    expect(summaryAfterRev.historicalReversed).toBe(3);
    await expect(reverseCreditLedgerEntry(prisma, {
      entryId: rev.entry.id, reason: "合成重复冲正", idempotencyKey: `${P}rev-rev`, actor: TEACHER,
    })).rejects.toThrow("只能冲正正式正向");
    await expect(confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c2.id, deliveredAt: new Date("2026-10-15T10:00:00.000Z"),
      deliveryEvidenceRef: "example-delivery-c2", idempotencyKey: `${P}idem-c1`, actor: TEACHER,
    })).rejects.toThrow("幂等键已绑定");
  });

  it("executes reviewed reset nodes atomically, preserves zero-balance completion and rejects drift or duplicate scope", async () => {
    const { cls, s1, s2 } = await seedStudents("elem");
    const reward = (id: string, points: number, time: string) => prisma.rewardEntry.create({ data: {
      id: P + id, studentId: s1.id, period:"2026-Q4", sourceKey:P+id, ruleSnapshot:"{}", points, createdAt:new Date(time),
    }});
    await reward("rew-1",12,"2026-10-05T08:00:00.000Z");
    const schedule = { scheduleId:P+"schedule",ruleVersion:"example-reset-v1",timezone:"UTC",
      scope:{kind:"class_ids",classIds:[cls.id]},quarterKey:"2026-Q4",mode:"manual_confirm",
      lateEntryPolicy:"next_period_carry",
      nodes:[{nodeId:"mid",cutoffAt:Date.parse("2026-11-15T23:59:59Z")},{nodeId:"end",cutoffAt:Date.parse("2026-12-01T23:59:59Z")}],
    };
    const request = (nodeId:string) => ({schedule,nodeId,balancePolicy:"reviewed_legacy_net"});
    const preview = (nodeId:string) => prisma.$transaction(tx=>prepareReset(tx,request(nodeId)));
    async function freeze(nodeId:string) {
      const {payload}=await preview(nodeId);
      return freezePersistedApprovalBatch(prisma,{batchType:"element_reset",title:"合成清算节点",
        items:[{itemId:nodeId,summary:nodeId,payload}]},TEACHER);
    }
    const decide = (batch:{id:string;batchHash:string}) => decideApprovalBatch(prisma,{
      batchId:batch.id,expectedBatchHash:batch.batchHash,decision:"approve",actor:TEACHER,
    });
    const execute = (batch:{id:string;batchHash:string},key:string) => executeApprovedBatch(prisma,{
      batchId:batch.id,expectedBatchHash:batch.batchHash,executionKey:P+key,actor:AGENT,
    });
    await expect(preview("end")).rejects.toThrow("依次完成");
    const first = await freeze("mid");
    await expect(execute(first,"before-approval")).rejects.toThrow("尚未获教师批准");
    await decide(first);
    const result=await execute(first,"reset-mid");
    expect(result.results[0]?.status).toBe("executed");
    expect((await execute(first,"reset-mid")).idempotentReplay).toBe(true);
    const exec1=await prisma.elementResetExecution.findFirstOrThrow({where:{approvalBatchId:first.id},include:{entries:true}});
    const e1=exec1.entries.find(e=>e.studentId===s1.id)!;
    const e2=exec1.entries.find(e=>e.studentId===s2.id)!;
    expect(e1).toMatchObject({entryKind:"reset_clear",clearedAmount:12,balanceAfter:0});
    expect(e2).toMatchObject({entryKind:"zero_balance_complete",clearedAmount:0});
    expect(exec1.completedAt.getTime()).toBeGreaterThanOrEqual(schedule.nodes[0]!.cutoffAt);
    await expect(preview("mid")).rejects.toThrow("依次完成");
    const pts=await queryStudentElementPointsSummary(prisma,{studentId:s1.id});
    expect(pts).toMatchObject({availableBalance:0,cumulativeEarned:12,historicalCleared:12});
    await reward("rew-2",7,"2026-11-20T08:00:00.000Z");
    const stale=await freeze("end");
    await decide(stale);
    // A newly discovered historical entry changes the reviewed source, so no write is allowed.
    await reward("rew-3",1,"2026-11-21T08:00:00.000Z");
    await expect(execute(stale,"reset-stale")).rejects.toThrow("已变化");
    expect(await prisma.elementResetExecution.count({where:{approvalBatchId:stale.id}})).toBe(0);
    expect((await prisma.approvalBatch.findUniqueOrThrow({where:{id:stale.id}})).status).toBe("approved");
    const second=await freeze("end");
    await decide(second);
    await execute(second,"reset-end");
    const exec2=await prisma.elementResetExecution.findFirstOrThrow({where:{approvalBatchId:second.id},include:{entries:true}});
    expect(exec2.entries.find(e=>e.studentId===s1.id)).toMatchObject({balanceBefore:8,clearedAmount:8,balanceAfter:0});
    // Both nodes were processed late; prior clearing is applied once, never a second 12-point deduction.
    const rev=await reverseElementResetStudentEntry(prisma,{entryId:e1.id,idempotencyKey:P+"reset-rev",actor:TEACHER});
    expect(rev.entry.clearedAmount).toBe(-12);
    const after=await queryStudentElementPointsSummary(prisma,{studentId:s1.id});
    expect(after).toMatchObject({availableBalance:12,historicalCleared:8});
    await expect(reverseElementResetStudentEntry(prisma,{entryId:rev.entry.id,idempotencyKey:P+"rev-rev",actor:TEACHER})).rejects.toThrow("仅可冲正");
    await expect(prisma.$executeRawUnsafe(`DELETE FROM ElementResetStudentEntry WHERE id = '${e1.id}'`)).rejects.toThrow(/immutable element reset ledger/);
  });
  it("uses actual teacher approval time for a frozen preauthorization and blocks withdrawal or early execution",async()=>{
    const {cls,s1}=await seedStudents("auto");
    const before=Date.parse("2030-10-10T00:00:00Z");
    const cutoff=Date.parse("2030-10-15T00:00:00Z");
    vi.setSystemTime(before);
    try {
      const schedule={scheduleId:P+"auto",ruleVersion:"example-reset-v1",timezone:"UTC",scope:{kind:"class_ids",classIds:[cls.id]},
        quarterKey:"2030-Q4",mode:"preauthorized_auto",lateEntryPolicy:"next_period_carry",
        nodes:[{nodeId:"mid",cutoffAt:cutoff},{nodeId:"end",cutoffAt:Date.parse("2030-12-15T00:00:00Z")}]};
      const {payload}=await prisma.$transaction(tx=>prepareReset(tx,{schedule,nodeId:"mid",balancePolicy:"reviewed_legacy_net",
        authorizationWindow:{validFrom:before,validUntil:cutoff+86400000}}));
      async function freeze() {
        const batch=await freezePersistedApprovalBatch(prisma,{batchType:"element_reset",title:"合成预授权",
          items:[{itemId:"mid",summary:"合成预授权",payload}]},TEACHER);
        return decideApprovalBatch(prisma,{batchId:batch.id,expectedBatchHash:batch.batchHash,decision:"approve",actor:TEACHER});
      }
      const withdrawn=await freeze();
      await decideApprovalBatch(prisma,{batchId:withdrawn.id,expectedBatchHash:withdrawn.batchHash,decision:"reject",actor:TEACHER});
      await expect(executeApprovedBatch(prisma,{batchId:withdrawn.id,expectedBatchHash:withdrawn.batchHash,
        executionKey:P+"withdrawn",actor:AGENT})).rejects.toThrow("尚未获教师批准");
      const approved=await freeze();
      await expect(executeApprovedBatch(prisma,{batchId:approved.id,expectedBatchHash:approved.batchHash,
        executionKey:P+"too-early",actor:AGENT})).rejects.toThrow("before_cutoff");
      expect(await prisma.elementResetExecution.count({where:{approvalBatchId:approved.id}})).toBe(0);
      vi.setSystemTime(cutoff+1000);
      await executeApprovedBatch(prisma,{batchId:approved.id,expectedBatchHash:approved.batchHash,executionKey:P+"auto-valid",actor:AGENT});
      const executed=await prisma.elementResetExecution.findFirstOrThrow({where:{approvalBatchId:approved.id},include:{entries:true}});
      expect(+executed.authorizedAt).toBe(before);
      expect(+executed.completedAt).toBe(cutoff+1000);
      expect(executed.entries.find(e=>e.studentId===s1.id)?.entryKind).toBe("zero_balance_complete");
    } finally {vi.useRealTimers();}
  });

});

it("recomputes authorized balances on restart and carries late income to the next scheduled cutoff",async()=>{
  const {runDueResets}=await import("@/services/evaluation/reset-scheduler");
  const {cls,s1}=await seedStudents("scheduler");
  const start=Date.parse("2031-01-01T00:00:00Z");
  const schedule={scheduleId:P+"scheduled",ruleVersion:"example-v1",timezone:"Asia/Shanghai",
    scope:{kind:"class_ids",classIds:[cls.id]},quarterKey:"2031-Q1",mode:"preauthorized_auto",lateEntryPolicy:"next_period_carry",
    nodes:[{nodeId:"first",cutoffAt:start+10000},{nodeId:"second",cutoffAt:start+20000}]};
  vi.setSystemTime(start);
  try{
    const {payload}=await prisma.$transaction(tx=>prepareReset(tx,{schedule,nodeId:"first",balancePolicy:"reviewed_legacy_net",
      authorizationWindow:{validFrom:start,validUntil:start+40000}}));
    const batch=await freezePersistedApprovalBatch(prisma,{batchType:"scheduled_reset",title:"合成周期",
      items:[{itemId:"first",summary:"两个节点",payload}]},TEACHER);
    await decideApprovalBatch(prisma,{batchId:batch.id,expectedBatchHash:batch.batchHash,decision:"approve",actor:TEACHER});
    expect((await runDueResets(prisma)).executed).toBe(0);
    for(const [offset,points] of [[5000,12],[15000,3],[25000,7]] as const)
      await prisma.rewardEntry.create({data:{studentId:s1.id,points,period:"2031-Q1",ruleSnapshot:"{}",sourceKey:P+offset,createdAt:new Date(start+offset)}});
    vi.setSystemTime(start+30000);
    expect(await runDueResets(prisma)).toEqual({executed:2,blocked:0});
    expect((await runDueResets(prisma)).executed).toBe(0);
    expect(await queryStudentElementPointsSummary(prisma,{studentId:s1.id})).toMatchObject({availableBalance:7,historicalCleared:15});
  }finally{vi.useRealTimers();}
});
