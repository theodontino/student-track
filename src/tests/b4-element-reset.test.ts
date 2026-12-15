import { describe, expect, it } from "vitest";
import { computeElementResetConfigHash, elementResetScheduleSchema } from "@/config/element-reset-rules";
import {
  classifyLateEntries,
  detectMissedResetNodes,
  evaluateAutoResetExecution,
  evaluateManualResetExecution,
  previewElementReset,
  projectStudentElementBalances,
} from "@/services/evaluation/element-reset";

const day = 86_400_000;
const qStart = Date.UTC(2026, 0, 1);
const node1At = qStart + 45 * day;
const node2At = qStart + 90 * day;

const baseSchedule = {
  scheduleId: "example-q1-reset",
  ruleVersion: "example-reset-v1",
  timezone: "Asia/Shanghai",
  scope: { kind: "all_students" as const },
  quarterKey: "2026-Q1",
  nodes: [
    { nodeId: "q1-mid", cutoffAt: node1At },
    { nodeId: "q1-end", cutoffAt: node2At },
  ],
  mode: "manual_confirm" as const,
  lateEntryPolicy: "next_period_carry" as const,
};

const entriesCrossClass = [
  {
    id: "example-e1",
    studentId: "example-stu-1",
    kind: "award" as const,
    points: 20,
    occurredAt: qStart + 5 * day,
    recordedAt: qStart + 5 * day,
    sourceKey: "event:1",
    classId: "class-a",
    semesterId: "sem-1",
  },
  {
    id: "example-e2",
    studentId: "example-stu-1",
    kind: "award" as const,
    points: 15,
    occurredAt: qStart + 20 * day,
    recordedAt: qStart + 20 * day,
    sourceKey: "event:2",
    classId: "class-b",
    semesterId: "sem-2",
  },
  {
    id: "example-s1",
    studentId: "example-stu-1",
    kind: "spend" as const,
    points: 5,
    occurredAt: qStart + 25 * day,
    recordedAt: qStart + 25 * day,
    sourceKey: "spend:1",
    classId: "class-b",
    semesterId: "sem-2",
  },
];

describe("B4 Element points twice-per-quarter reset and authorization", () => {
  it("requires exactly two strictly ordered nodes per quarter and valid IANA timezone", () => {
    expect(() =>
      elementResetScheduleSchema.parse({ ...baseSchedule, nodes: [{ nodeId: "only-one", cutoffAt: node1At }] }),
    ).toThrow();
    expect(() =>
      elementResetScheduleSchema.parse({
        ...baseSchedule,
        nodes: [
          { nodeId: "n1", cutoffAt: node2At },
          { nodeId: "n2", cutoffAt: node1At },
        ],
      }),
    ).toThrow();
    expect(() =>
      elementResetScheduleSchema.parse({ ...baseSchedule, timezone: "Invalid/Timezone" }),
    ).toThrow();
  });

  it("preserves cumulative earned history across class/semester transfers and clears only available balance", () => {
    const preview = previewElementReset(baseSchedule, "q1-mid", entriesCrossClass);
    expect(preview.items).toEqual([
      expect.objectContaining({
        studentId: "example-stu-1",
        status: "ready_to_clear",
        cumulativeEarned: 35,
        availableBalance: 30,
        clearPoints: 30,
      }),
    ]);

    const manualRejectedAgent = evaluateManualResetExecution(preview, {
      confirmedBy: "agent",
      confirmationRef: "agent-1",
      reviewedHash: preview.previewHash,
      executedAt: node1At,
    });
    expect(manualRejectedAgent).toMatchObject({ executable: false, reason: "teacher_confirmation_required" });

    const manualBadHash = evaluateManualResetExecution(preview, {
      confirmedBy: "teacher",
      confirmationRef: "teacher-1",
      reviewedHash: "0".repeat(64),
      executedAt: node1At,
    });
    expect(manualBadHash).toMatchObject({ executable: false, reason: "preview_hash_mismatch" });

    const approved = evaluateManualResetExecution(preview, {
      confirmedBy: "teacher",
      confirmationRef: "teacher-1",
      reviewedHash: preview.previewHash,
      executedAt: node1At,
    });
    expect(approved.executable).toBe(true);
    expect(approved.resetEntries).toHaveLength(1);

    const afterResetEntries = [
      ...entriesCrossClass,
      ...approved.resetEntries,
      {
        id: "example-e3",
        studentId: "example-stu-1",
        kind: "award" as const,
        points: 12,
        occurredAt: node1At + day,
        recordedAt: node1At + day,
        sourceKey: "event:3",
      },
    ];

    const idempotentPreview = previewElementReset(baseSchedule, "q1-mid", afterResetEntries);
    expect(idempotentPreview.items[0]).toMatchObject({ status: "already_executed", clearPoints: 0 });
    expect(projectStudentElementBalances(afterResetEntries, node1At + 2 * day)[0]).toMatchObject({
      cumulativeEarned: 47,
      historicalSpent: 5,
      historicalCleared: 30,
      availableBalance: 12,
    });
  });

  it("validates preauthorized_auto and invalidates immediately if rule, date, timezone, or scope changes", () => {
    const configHash = computeElementResetConfigHash(baseSchedule);
    const autoSchedule = {
      ...baseSchedule,
      mode: "preauthorized_auto" as const,
      preauthorization: {
        authorizedBy: "teacher" as const,
        authorizedAt: qStart,
        validFrom: qStart,
        validUntil: node2At + day,
        authorizedConfigHash: configHash,
        disabled: false,
      },
    };

    expect(evaluateAutoResetExecution(autoSchedule, "q1-mid", entriesCrossClass, node1At - 1)).toMatchObject({
      executable: false,
      status: "waiting",
      reason: "before_cutoff",
    });

    const validExec = evaluateAutoResetExecution(autoSchedule, "q1-mid", entriesCrossClass, node1At);
    expect(validExec).toMatchObject({ executable: true, status: "authorized" });

    const ruleChanged = { ...autoSchedule, ruleVersion: "example-reset-v2" };
    expect(evaluateAutoResetExecution(ruleChanged, "q1-mid", entriesCrossClass, node1At)).toMatchObject({
      executable: false,
      reason: "authorization_invalidated_config_changed",
    });

    const disabledAuth = { ...autoSchedule, preauthorization: { ...autoSchedule.preauthorization, disabled: true } };
    expect(evaluateAutoResetExecution(disabledAuth, "q1-mid", entriesCrossClass, node1At)).toMatchObject({
      executable: false,
      reason: "preauthorization_disabled",
    });

    const expiredAuth = evaluateAutoResetExecution(autoSchedule, "q1-mid", entriesCrossClass, node2At + 2 * day);
    expect(expiredAuth).toMatchObject({ executable: false, reason: "preauthorization_expired" });
  });

  it("detects missed reset nodes and classifies late-arriving entries without mutating past clearing", () => {
    const missed = detectMissedResetNodes(baseSchedule, ["q1-mid"], node2At + day);
    expect(missed.missedNodes.map((n) => n.nodeId)).toEqual(["q1-end"]);

    const late = classifyLateEntries(
      [
        ...entriesCrossClass,
        {
          id: "example-late",
          studentId: "example-stu-1",
          kind: "award",
          points: 9,
          occurredAt: node1At - 2 * day,
          recordedAt: node1At + 2 * day,
          sourceKey: "event:late",
        },
      ],
      [{ nodeId: "q1-mid", cutoffAt: node1At }],
      "next_period_carry",
    );
    expect(late).toEqual([
      expect.objectContaining({
        entryId: "example-late",
        nodeId: "q1-mid",
        action: "next_period_carry",
        mutatesPastReset: false,
      }),
    ]);
  });
});
