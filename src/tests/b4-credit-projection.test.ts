import { describe, expect, it } from "vitest";
import { projectCredit } from "@/services/evaluation/credit-projection";
import { experimentalCreditRule } from "@/config/credit-rules";

const day = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const award = {
  id: "example-award", kind: "award", studentId: "example-student",
  commitmentId: "example-commitment", points: 8, deliveredAt: start,
  recordedAt: start + day, settlementRuleVersion: "example-settlement",
  confirmationRef: "example-confirmation",
} as const;
const reversal = {
  id: "example-reversal", kind: "reversal", studentId: award.studentId,
  commitmentId: award.commitmentId, reversesId: award.id,
  recordedAt: start + 100 * day, confirmationRef: "example-correction",
} as const;
function project(entries: unknown[], asOf = start + 90 * day, periodStart = start) {
  return projectCredit({ studentId: award.studentId, entries, asOf, periodStart }, experimentalCreditRule);
}

describe("B4 Credit confirmed ledger projection", () => {
  it("decays from delivery, not delayed recording or the semester boundary", () => {
    expect(project([award])).toMatchObject({ current: 4, historicalGranted: 8, periodNet: 8, activeFaceValue: 8 });
    expect(project([award], start + 90 * day, start + 30 * day)).toMatchObject({ current: 4, periodNet: 0 });
    expect(project([award], start)).toMatchObject({ current: 0, historicalGranted: 0 });
  });
  it("reverses the original contribution completely, retaining both ledger amounts", () => {
    expect(project([reversal, award], start + 99 * day).current).toBeGreaterThan(0);
    expect(project([reversal, award], reversal.recordedAt, start + 30 * day)).toMatchObject({
      current: 0, historicalGranted: 8, historicalReversed: 8, activeFaceValue: 0, periodNet: -8,
    });
  });
  it("deduplicates identical records and rejects conflicting IDs", () => {
    expect(project([award, award])).toEqual(project([award]));
    expect(() => project([award, { ...award, points: 13 }])).toThrow("Conflicting");
  });
  it("never combines students, even when their commitment IDs match", () => {
    expect(() => project([award, { ...award, id: "example-sibling", studentId: "example-other-student" }])).toThrow("Mixed");
  });
  it("rejects repeated fulfillment and permits correction only after reversal", () => {
    const corrected = { ...award, id: "example-corrected", points: 5, recordedAt: reversal.recordedAt + day };
    expect(() => project([award, corrected], start + 180 * day)).toThrow("Overlapping");
    expect(project([corrected, reversal, award], start + 180 * day)).toMatchObject({
      current: 1.25, historicalGranted: 13, historicalReversed: 8, activeFaceValue: 5, periodNet: 5,
    });
  });
  it("rejects orphan, cross-commitment, early and double reversals", () => {
    const when = start + 180 * day;
    expect(() => project([reversal], when)).toThrow("Invalid");
    expect(() => project([award, { ...reversal, commitmentId: "example-other" }], when)).toThrow("Invalid");
    expect(() => project([award, { ...reversal, recordedAt: start }], when)).toThrow("Invalid");
    expect(() => project([award, reversal, { ...reversal, id: "example-second-reversal" }], when)).toThrow("Duplicate");
  });
  it("rejects future delivery at confirmation and arbitrary approval/status fields", () => {
    expect(() => project([{ ...award, deliveredAt: start + 2 * day }])).toThrow();
    expect(() => project([{ ...award, teacherApproved: true }])).toThrow();
    expect(() => project([{ ...award, confirmationRef: "" }])).toThrow();
  });
  it("compares rule snapshots without rewriting face value or original facts", () => {
    const input = { studentId: award.studentId, entries: [award], asOf: start + 90 * day, periodStart: start };
    expect(projectCredit(input, { version: "example-other-rule", halfLifeDays: 45 })).toMatchObject({
      current: 2, historicalGranted: 8, activeFaceValue: 8,
    });
    expect(() => projectCredit(input, { version: "example-invalid", halfLifeDays: 0 })).toThrow();
    expect(projectCredit(input, experimentalCreditRule).current).toBe(4);
  });
});
