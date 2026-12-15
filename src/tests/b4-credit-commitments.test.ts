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
    ).toThrow("Unfulfilled commitment");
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
  });
});
