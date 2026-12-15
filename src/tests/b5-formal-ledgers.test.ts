import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  cancelCommitment,
  confirmCommitmentDeliveryAndSettleCredit,
  createFormalCommitment,
  executeElementResetLedger,
  queryStudentCreditSummary,
  queryStudentElementPointsSummary,
  renegotiateCommitment,
  reverseCreditLedgerEntry,
  reverseElementResetStudentEntry,
} from "@/services/evaluation/formal-ledger-service";
import { runRegisteredB4ReportQuery } from "@/services/b4-ui/report-query-registry";

const P = "b5-ldg-";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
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
  // Immutable ledger rows are intentionally retained in the isolated temp DB; soft-delete test scopes so sibling tests never pick them as active default semester.
  await prisma.class.updateMany({ where: { id: { startsWith: P } }, data: { deletedAt: new Date() } });
  await prisma.semester.updateMany({ where: { id: { startsWith: P } }, data: { deletedAt: new Date() } });
});

describe("B5-02 formal commitment, Credit ledger, and Element Reset ledger", () => {
  it("tracks single-student commitments, preserves late renegotiation overdue history, excludes cancelled from onTimeRate, supports idempotent settlement and reversal, and blocks direct UPDATE/DELETE via SQLite triggers", async () => {
    const { sem, cls, s1 } = await seedStudents("credit");

    await expect(
      createFormalCommitment(
        prisma,
        { sourceKey: `${P}c0`, studentId: s1.id, action: "订正卷子", dueDate: "2026-10-10", faceValue: 5 },
        AGENT,
      ),
    ).rejects.toThrow(/仅教师/);

    const c1 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c1`, studentId: s1.id, action: "完成离子反应专项", dueDate: "2026-10-10", faceValue: 5 },
      TEACHER,
    );
    const c2 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c2`, studentId: s1.id, action: "补交错题本", dueDate: "2026-10-12", faceValue: 3 },
      TEACHER,
    );
    const c3 = await createFormalCommitment(
      prisma,
      { sourceKey: `${P}c3`, studentId: s1.id, action: "额外加练", dueDate: "2026-10-15", faceValue: 8 },
      TEACHER,
    );

    // c1 delivered on time -> +5
    const s1Settle = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c1.id,
      deliveredAt: new Date("2026-10-10T10:00:00.000Z"),
      idempotencyKey: `${P}idem-c1`,
      actor: TEACHER,
    });
    expect(s1Settle.ledgerEntry.delta).toBe(5);
    expect(s1Settle.idempotentReplay).toBe(false);

    // Idempotent replay
    const replay = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
      commitmentId: c1.id,
      deliveredAt: new Date("2026-10-10T10:00:00.000Z"),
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
      idempotencyKey: `${P}idem-c2`,
      actor: TEACHER,
    });
    // Because it was already overdue before renegotiation, settled as -3
    expect(s2Settle.ledgerEntry.delta).toBe(-3);

    // c3 cancelled -> excluded from onTimeRate denominator
    await cancelCommitment(prisma, { commitmentId: c3.id, reason: "教学计划调整", actor: TEACHER });

    const summary = await queryStudentCreditSummary(prisma, {
      studentId: s1.id,
      asOf: new Date("2026-10-20T00:00:00.000Z"),
    });
    expect(summary.current).toBe(2); // +5 - 3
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
    expect(pop.popProps.credit.current).toBe(2);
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
      reason: "教师复核免扣",
      idempotencyKey: `${P}rev-c2`,
      actor: TEACHER,
    });
    expect(rev.entry.delta).toBe(3);
    const summaryAfterRev = await queryStudentCreditSummary(prisma, {
      studentId: s1.id,
      asOf: new Date("2026-12-31T00:00:00.000Z"),
    });
    expect(summaryAfterRev.current).toBe(5);
  });

  it("executes Element Reset ledger with zero-balance completion, chronological order guard, late-entry reversal, and immutable triggers", async () => {
    const { s1, s2 } = await seedStudents("elem");

    await prisma.rewardEntry.create({
      data: {
        id: `${P}rew-1`,
        studentId: s1.id,
        period: "2026-Q4",
        sourceKey: `${P}rk-1`,
        ruleSnapshot: "{}",
        points: 12,
        createdAt: new Date("2026-10-05T08:00:00.000Z"),
      },
    });

    // Execute mid-quarter reset for both s1 (balance 12 -> clear 12) and s2 (balance 0 -> zero_balance_complete)
    const exec1 = await executeElementResetLedger(prisma, {
      quarterKey: "2026-Q4",
      nodeId: "mid_quarter",
      scopeKey: `${P}scope`,
      studentIds: [s1.id, s2.id],
      mode: "manual_confirm",
      cutoffAt: new Date("2026-11-15T23:59:59.000Z"),
      completedAt: new Date("2026-11-16T08:00:00.000Z"),
      configHash: HASH_A,
      previewHash: HASH_B,
      idempotencyKey: `${P}reset-mid`,
      authorizedAt: new Date("2026-11-16T08:00:00.000Z"),
      actor: TEACHER,
    });
    expect(exec1.idempotentReplay).toBe(false);
    const e1 = exec1.execution.entries.find((e) => e.studentId === s1.id)!;
    const e2 = exec1.execution.entries.find((e) => e.studentId === s2.id)!;
    expect(e1.entryKind).toBe("reset_clear");
    expect(e1.clearedAmount).toBe(12);
    expect(e1.balanceAfter).toBe(0);
    expect(e2.entryKind).toBe("zero_balance_complete");
    expect(e2.clearedAmount).toBe(0);

    // Reject out-of-order earlier node in same quarter
    await expect(
      executeElementResetLedger(prisma, {
        quarterKey: "2026-Q4",
        nodeId: "earlier_node",
        scopeKey: `${P}scope`,
        studentIds: [s1.id],
        mode: "manual_confirm",
        cutoffAt: new Date("2026-10-15T23:59:59.000Z"),
        completedAt: new Date("2026-11-17T08:00:00.000Z"),
        configHash: HASH_A,
        previewHash: HASH_B,
        idempotencyKey: `${P}reset-earlier`,
        authorizedAt: new Date("2026-11-17T08:00:00.000Z"),
        actor: TEACHER,
      }),
    ).rejects.toThrow(/禁止倒序清算/);

    // Summary reflects real three-bucket balances
    const pts = await queryStudentElementPointsSummary(prisma, { studentId: s1.id });
    expect(pts.availableBalance).toBe(0);
    expect(pts.cumulativeEarned).toBe(12);
    expect(pts.historicalCleared).toBe(12);

    // Late-entry reversal restores cleared amount cleanly
    const rev = await reverseElementResetStudentEntry(prisma, {
      entryId: e1.id,
      idempotencyKey: `${P}reset-rev-1`,
      actor: TEACHER,
    });
    expect(rev.entry.clearedAmount).toBe(-12);

    const ptsAfterRev = await queryStudentElementPointsSummary(prisma, { studentId: s1.id });
    expect(ptsAfterRev.availableBalance).toBe(12);
    expect(ptsAfterRev.historicalCleared).toBe(0);

    // SQLite trigger blocks DELETE on ElementResetStudentEntry
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM ElementResetStudentEntry WHERE id = '${e1.id}'`),
    ).rejects.toThrow(/immutable element reset ledger/);
  });
});
