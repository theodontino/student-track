import { describe, expect, it } from "vitest";
import { freezeApprovalBatch, verifyBatchForExecution } from "@/services/evaluation/approval-batch";

const approvedAt = Date.UTC(2026, 0, 10);

const itemA = {
  itemId: "example-item-a",
  actionKind: "wcg_prefill" as const,
  targetId: "example-feedback-1",
  recipientRef: "parent:stu-1",
  scope: { classId: "class-1", semesterId: "sem-1" },
  revision: 2,
  payload: { draftHash: "abc123", summary: "Example practice plan" },
};

const itemB = {
  itemId: "example-item-b",
  actionKind: "credit_settlement" as const,
  targetId: "example-commitment-1",
  recipientRef: "parent:stu-1",
  scope: { studentId: "stu-1" },
  revision: 1,
  payload: { points: 5, deliveredAt: approvedAt },
};

const itemSend = {
  itemId: "example-item-send",
  actionKind: "external_send" as const,
  targetId: "example-msg-1",
  recipientRef: "parent:stu-1",
  scope: { studentId: "stu-1" },
  revision: 1,
  payload: { channel: "wecom" },
};

describe("B4 Frozen teacher approval batch and execution guard", () => {
  it("freezes a deterministic batch hash for teacher approval and rejects agent signing", () => {
    expect(() =>
      freezeApprovalBatch({ batchId: "b-agent", approvedBy: "agent", approvedAt, items: [itemA] }),
    ).toThrow("Teacher approval required");

    expect(() =>
      freezeApprovalBatch({
        batchId: "b-spoof",
        approvedBy: "teacher",
        approvedAt,
        items: [{ ...itemA, teacherConfirmed: true }],
      }),
    ).toThrow();

    const frozen1 = freezeApprovalBatch({
      batchId: "b-1",
      approvedBy: "teacher",
      teacherId: "teacher-1",
      approvedAt,
      items: [itemA, itemB],
    });
    const frozen2 = freezeApprovalBatch({
      batchId: "b-1",
      approvedBy: "teacher",
      teacherId: "teacher-1",
      approvedAt,
      items: [itemA, itemB],
    });
    expect(frozen1.batchHash).toBe(frozen2.batchHash);
  });

  it("supports partial execution when one item changes while unchanged items remain valid", () => {
    const frozen = freezeApprovalBatch({
      batchId: "b-partial",
      approvedBy: "teacher",
      approvedAt,
      items: [itemA, itemB],
    });

    const verification = verifyBatchForExecution(frozen, [
      { ...itemA, revision: 3, constraintsValid: true },
      { ...itemB, constraintsValid: true },
    ]);

    expect(verification.partialExecutable).toBe(true);
    expect(verification.executableItemIds).toEqual(["example-item-b"]);
    expect(verification.blockedItemIds).toEqual(["example-item-a"]);
    expect(verification.results).toEqual([
      expect.objectContaining({ itemId: "example-item-a", status: "invalidated_changed", noSendOnly: true }),
      expect.objectContaining({ itemId: "example-item-b", status: "executable", noSendOnly: false }),
    ]);
  });

  it("blocks failed constraints, enforces idempotency, and never allows external_send execution", () => {
    const frozen = freezeApprovalBatch({
      batchId: "b-guards",
      approvedBy: "teacher",
      approvedAt,
      items: [itemA, itemB, itemSend],
    });

    const verification = verifyBatchForExecution(
      frozen,
      [
        { ...itemA, constraintsValid: true },
        { ...itemB, constraintsValid: false, constraintReason: "prerequisite_version_changed" },
        { ...itemSend, constraintsValid: true },
      ],
      ["example-item-a"],
    );

    expect(verification.executableItemIds).toEqual([]);
    expect(verification.results).toEqual([
      expect.objectContaining({ itemId: "example-item-a", status: "already_executed", noSendOnly: true }),
      expect.objectContaining({
        itemId: "example-item-b",
        status: "blocked_constraint",
        reason: "prerequisite_version_changed",
      }),
      expect.objectContaining({
        itemId: "example-item-send",
        status: "requires_human_send",
        executable: false,
      }),
    ]);
  });

  it("rejects tampered frozen batch fields/hashes and non-JSON canonical payloads", () => {
    const frozen = freezeApprovalBatch({
      batchId: "b-tamper",
      approvedBy: "teacher",
      approvedAt,
      items: [itemA],
    });

    expect(() =>
      verifyBatchForExecution(
        { ...frozen, items: [{ ...frozen.items[0]!, actionKind: "credit_settlement" }] },
        [{ ...itemA, constraintsValid: true }],
      ),
    ).toThrow("Tampered frozen approval item");

    expect(() =>
      verifyBatchForExecution(
        { ...frozen, items: [{ ...frozen.items[0]!, scope: { classId: "class-999" } }] },
        [{ ...itemA, constraintsValid: true }],
      ),
    ).toThrow("Tampered frozen approval item");

    expect(() =>
      verifyBatchForExecution(
        { ...frozen, batchHash: "0".repeat(64) },
        [{ ...itemA, constraintsValid: true }],
      ),
    ).toThrow("Tampered frozen approval batch");

    expect(() =>
      freezeApprovalBatch({
        batchId: "b-nan",
        approvedBy: "teacher",
        approvedAt,
        items: [{ ...itemA, payload: { bad: Number.NaN } }],
      }),
    ).toThrow("Non-finite");

    expect(() =>
      freezeApprovalBatch({
        batchId: "b-undef",
        approvedBy: "teacher",
        approvedAt,
        items: [{ ...itemA, scope: { optional: undefined } }],
      }),
    ).toThrow("Unsupported canonical JSON");
  });
});
