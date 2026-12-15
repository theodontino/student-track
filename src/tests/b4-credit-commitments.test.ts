import { describe, expect, it } from "vitest";
import { experimentalCreditFaceValues, experimentalCreditRule } from "@/config/credit-rules";
import {
  aggregateHouseholdCreditReadOnly,
  projectCommitmentObligations,
  projectStudentCreditSummary,
} from "@/services/evaluation/credit-commitments";

const day = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const studentId = "example-student-a";

const baseCommitment = {
  id: "example-c1",
  studentId,
  deliverableKind: "targeted_practice" as const,
  faceValue: experimentalCreditFaceValues.values.targeted_practice,
  promisedAt: start,
  dueAt: start + 5 * day,
  recipientKind: "parent" as const,
  settlementRuleVersion: "example-credit-face-1",
  confirmedBy: "teacher" as const,
  confirmationRef: "example-confirm-1",
  status: "active" as const,
};

describe("B4 Credit commitments, debt and household read-only summary", () => {
  it("excludes candidate and agent-created commitments from debt and fulfillment", () => {
    const out = projectCommitmentObligations({
      studentId,
      asOf: start + 20 * day,
      commitments: [
        { ...baseCommitment, id: "example-cand", status: "candidate" },
        { ...baseCommitment, id: "example-agent", confirmedBy: "agent" },
      ],
    });
    expect(out).toMatchObject({
      pendingCount: 0,
      pendingFaceValue: 0,
      overdueDebt: 0,
      overdueHistoryCount: 0,
      onTimeRate: null,
    });
    expect(out.commitments.map((c) => c.state)).toEqual(["candidate", "candidate"]);
  });

  it("does not count early fulfillment before its due date in the due-rate denominator", () => {
    const early = { ...baseCommitment, status: "fulfilled" as const,
      delivery: { deliveredAt: start + day, deliveryConfirmedBy: "teacher" as const, deliveryConfirmationRef: "example-early" } };
    expect(projectCommitmentObligations({ studentId, asOf: start+2*day, commitments: [early] }).onTimeRate).toBeNull();
    expect(projectCommitmentObligations({ studentId, asOf: start+6*day, commitments: [early] }).onTimeRate).toBe(1);
  });

  it("records overdue debt at face value without time decay and keeps partial_delivered in debt", () => {
    const partial = { ...baseCommitment, id: "example-partial", status: "partial_delivered" as const };
    const atDay6 = projectCommitmentObligations({ studentId, asOf: start + 6 * day, commitments: [partial] });
    const atDay120 = projectCommitmentObligations({ studentId, asOf: start + 120 * day, commitments: [partial] });
    expect(atDay6.overdueDebt).toBe(5);
    expect(atDay120.overdueDebt).toBe(5);
    expect(atDay6.overdueIds).toEqual(["example-partial"]);
    expect(atDay6.onTimeRate).toBe(0);
  });

  it("clears current debt after late remediation while retaining overdue history in onTimeRate", () => {
    const remediated = {
      ...baseCommitment,
      id: "example-remediated",
      status: "fulfilled" as const,
      delivery: {
        deliveredAt: start + 8 * day,
        deliveryConfirmedBy: "teacher" as const,
        deliveryConfirmationRef: "example-delivery-1",
      },
    };
    const onTime = {
      ...baseCommitment,
      id: "example-ontime",
      faceValue: experimentalCreditFaceValues.values.personalized_feedback,
      deliverableKind: "personalized_feedback" as const,
      status: "fulfilled" as const,
      delivery: {
        deliveredAt: start + 4 * day,
        deliveryConfirmedBy: "teacher" as const,
        deliveryConfirmationRef: "example-delivery-2",
      },
    };
    const beforeDelivery = projectCommitmentObligations({
      studentId,
      asOf: start + 6 * day,
      commitments: [remediated, onTime],
    });
    expect(beforeDelivery).toMatchObject({
      overdueDebt: 5,
      fulfilledCount: 1,
      onTimeFulfilledCount: 1,
      overdueHistoryCount: 1,
      onTimeRate: 0.5,
    });

    const afterRemediation = projectCommitmentObligations({
      studentId,
      asOf: start + 10 * day,
      commitments: [remediated, onTime],
    });
    expect(afterRemediation).toMatchObject({
      overdueDebt: 0,
      fulfilledCount: 2,
      onTimeFulfilledCount: 1,
      remediatedCount: 1,
      overdueHistoryCount: 1,
      onTimeRate: 0.5,
    });
  });

  it("respects teacher renegotiation due dates and clears debt on cancellation without credit", () => {
    const renegotiated = {
      ...baseCommitment,
      id: "example-reneg",
      renegotiations: [
        {
          id: "example-r1",
          dueAt: start + 12 * day,
          confirmedBy: "teacher" as const,
          confirmationRef: "example-reneg-ref",
          recordedAt: start + 3 * day,
        },
      ],
    };
    const cancelled = {
      ...baseCommitment,
      id: "example-cancel",
      status: "cancelled" as const,
      cancellation: {
        cancelledAt: start + 6 * day,
        cancelledBy: "teacher" as const,
        confirmationRef: "example-cancel-ref",
      },
    };
    const out = projectCommitmentObligations({
      studentId,
      asOf: start + 10 * day,
      commitments: [renegotiated, cancelled],
    });
    expect(out.overdueDebt).toBe(0);
    expect(out.overdueHistoryCount).toBe(1);
    expect(out.commitments.find((c) => c.commitmentId === "example-reneg")?.state).toBe("pending");
    expect(out.commitments.find((c) => c.commitmentId === "example-cancel")?.state).toBe("cancelled");
  });

  it("rejects agent self-certified delivery and unfulfilled active credit awards", () => {
    expect(() =>
      projectCommitmentObligations({
        studentId,
        asOf: start + 10 * day,
        commitments: [
          {
            ...baseCommitment,
            status: "fulfilled",
            delivery: {
              deliveredAt: start + 2 * day,
              deliveryConfirmedBy: "agent",
              deliveryConfirmationRef: "example-self",
            },
          },
        ],
      }),
    ).toThrow("teacher confirmation");

    expect(() =>
      projectStudentCreditSummary(
        {
          studentId,
          asOf: start + 10 * day,
          periodStart: start,
          entries: [
            {
              id: "example-bad-award",
              kind: "award",
              studentId,
              commitmentId: baseCommitment.id,
              points: 5,
              deliveredAt: start + 2 * day,
              recordedAt: start + 2 * day,
              settlementRuleVersion: "example-credit-face-1",
              confirmationRef: "example-c",
            },
          ],
        },
        { studentId, asOf: start + 10 * day, commitments: [baseCommitment] },
        experimentalCreditRule,
      ),
    ).toThrow("Active Credit does not match verified commitment");
  });

  it("preserves overdue history on late renegotiation, excludes cancelled items from onTimeRate denominator, and guards drift", () => {
    const lateReneg = {
      ...baseCommitment,
      id: "example-late-reneg",
      renegotiations: [
        {
          id: "example-lr1",
          dueAt: start + 15 * day,
          confirmedBy: "teacher" as const,
          confirmationRef: "example-lr-ref",
          recordedAt: start + 7 * day,
        },
      ],
    };
    const atDay10 = projectCommitmentObligations({
      studentId,
      asOf: start + 10 * day,
      commitments: [lateReneg],
    });
    expect(atDay10).toMatchObject({ overdueDebt: 0, overdueHistoryCount: 1, onTimeRate: null });

    const onTimeDone = {
      ...baseCommitment,
      id: "example-done",
      status: "fulfilled" as const,
      delivery: {
        deliveredAt: start + 3 * day,
        deliveryConfirmedBy: "teacher" as const,
        deliveryConfirmationRef: "example-done-ref",
      },
    };
    const cancelledAfterOverdue = {
      ...baseCommitment,
      id: "example-cancelled-overdue",
      status: "cancelled" as const,
      cancellation: {
        cancelledAt: start + 6 * day,
        cancelledBy: "teacher" as const,
        confirmationRef: "example-c-ref",
      },
    };
    const withCancelled = projectCommitmentObligations({
      studentId,
      asOf: start + 10 * day,
      commitments: [onTimeDone, cancelledAfterOverdue],
    });
    expect(withCancelled).toMatchObject({
      overdueDebt: 0,
      overdueHistoryCount: 1,
      fulfilledCount: 1,
      onTimeFulfilledCount: 1,
      onTimeRate: 1,
    });

    expect(() =>
      projectCommitmentObligations({
        studentId,
        asOf: start + 10 * day,
        commitments: [
          {
            ...onTimeDone,
            renegotiations: [
              {
                id: "example-after-delivery",
                dueAt: start + 20 * day,
                confirmedBy: "teacher",
                confirmationRef: "example-bad",
                recordedAt: start + 4 * day,
              },
            ],
          },
        ],
      }),
    ).toThrow("after delivery");

    const baseAward = {
      id: "example-a1",
      kind: "award" as const,
      studentId,
      commitmentId: onTimeDone.id,
      points: 5,
      deliveredAt: start + 3 * day,
      recordedAt: start + 3 * day,
      settlementRuleVersion: "example-credit-face-1",
      confirmationRef: "example-c",
    };

    expect(() =>
      projectStudentCreditSummary(
        { studentId, asOf: start + 10 * day, periodStart: start, entries: [baseAward] },
        { studentId, asOf: start + 10 * day, commitments: [] },
        experimentalCreditRule,
      ),
    ).toThrow("missing commitment");

    for (const drifted of [
      { ...baseAward, points: 13 },
      { ...baseAward, deliveredAt: start + 2 * day },
      { ...baseAward, settlementRuleVersion: "example-other-rule" },
    ]) {
      expect(() =>
        projectStudentCreditSummary(
          { studentId, asOf: start + 10 * day, periodStart: start, entries: [drifted] },
          { studentId, asOf: start + 10 * day, commitments: [onTimeDone] },
          experimentalCreditRule,
        ),
      ).toThrow("does not match verified commitment");
    }
  });

  it("isolates sibling ledgers and computes read-only household totals without merging balances", () => {
    const asOf = start + 90 * day;
    const summaryA = projectStudentCreditSummary(
      {
        studentId: "example-s1",
        asOf,
        periodStart: start,
        entries: [
          {
            id: "example-a1",
            kind: "award",
            studentId: "example-s1",
            commitmentId: "example-c1",
            points: 8,
            deliveredAt: start,
            recordedAt: start,
            settlementRuleVersion: "example-credit-face-1",
            confirmationRef: "example-conf1",
          },
        ],
      },
      {
        studentId: "example-s1",
        asOf,
        commitments: [
          {
            ...baseCommitment,
            id: "example-c1",
            studentId: "example-s1",
            faceValue: 8,
            status: "fulfilled",
            delivery: {
              deliveredAt: start,
              deliveryConfirmedBy: "teacher",
              deliveryConfirmationRef: "example-d1",
            },
          },
        ],
      },
      experimentalCreditRule,
    );
    const summaryB = projectStudentCreditSummary(
      { studentId: "example-s2", asOf, periodStart: start, entries: [] },
      { studentId: "example-s2", asOf, commitments: [{ ...baseCommitment, id: "example-c2", studentId: "example-s2" }] },
      experimentalCreditRule,
    );

    const household = aggregateHouseholdCreditReadOnly("example-household-1", [summaryA, summaryB]);
    expect(household).toMatchObject({
      householdId: "example-household-1",
      readOnly: true,
      sharedBalance: false,
      studentCount: 2,
      totalCurrent: 4,
      totalHistoricalGranted: 8,
      totalActiveFaceValue: 8,
      totalOverdueDebt: 5,
      totalPendingFaceValue: 5,
    });
    expect(() => aggregateHouseholdCreditReadOnly("example-household-1", [summaryA, summaryA])).toThrow("Duplicate student");

    const summaryBDifferentRule = projectStudentCreditSummary(
      { studentId: "example-s2", asOf, periodStart: start, entries: [] },
      { studentId: "example-s2", asOf, commitments: [] },
      { version: "example-credit-2", halfLifeDays: 45 },
    );
    expect(() => aggregateHouseholdCreditReadOnly("example-household-1", [summaryA, summaryBDifferentRule])).toThrow(
      "Mismatched household summary rule version",
    );

    const summaryBDifferentAsOf = projectStudentCreditSummary(
      { studentId: "example-s2", asOf: asOf + day, periodStart: start, entries: [] },
      { studentId: "example-s2", asOf: asOf + day, commitments: [] },
      experimentalCreditRule,
    );
    expect(() => aggregateHouseholdCreditReadOnly("example-household-1", [summaryA, summaryBDifferentAsOf])).toThrow(
      "Mismatched household summary asOf",
    );
  });
});
