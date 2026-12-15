import { describe, expect, it } from "vitest";
import { replay, positiveScore, compareParticipation } from "@/services/evaluation/replay";
import { experimentalRules } from "@/config/evaluation";

const DAY = 86_400_000;
const AS_OF = Date.UTC(2026, 0, 1);
const curve = { low: 5, threshold: 75, max: 99 };

function event(
  key: string,
  score: number,
  overrides: Partial<{
    time: number;
    sessionId: string;
    rank: number;
    size: number;
  }> = {},
) {
  return { key, studentId: "example-student", time: AS_OF, score, ...overrides };
}

function initiative(events: ReturnType<typeof event>[], opportunities: number | null, asOf = AS_OF) {
  return replay(
    {
      studentId: "example-student",
      dimension: "initiative",
      asOf,
      opportunities,
      events,
    },
    experimentalRules,
  );
}

describe("experimental evaluation replay", () => {
  it("keeps the curve continuous, positive and below its ceiling", () => {
    expect(positiveScore(0, curve)).toBeCloseTo(5 / Math.E);
    expect(positiveScore(5, curve)).toBe(5);
    expect(positiveScore(75, curve)).toBe(75);
    for (const boundary of [5, 75]) {
      const h = 0.0001;
      expect((positiveScore(boundary, curve) - positiveScore(boundary - h, curve)) / h).toBeCloseTo(1, 3);
      expect((positiveScore(boundary + h, curve) - positiveScore(boundary, curve)) / h).toBeCloseTo(1, 3);
    }
    const values = [-100, -5, 0, 5, 25, 75, 90, 1_000].map((x) => positiveScore(x, curve));
    expect(values.every((x) => Number.isFinite(x) && x > 0 && x < curve.max)).toBe(true);
    expect(values.every((x, i) => i === 0 || x >= values[i - 1]!)).toBe(true);
    expect(positiveScore(0, { ...curve, low: 6 })).toBeCloseTo(6 / Math.E);
  });

  it("rejects invalid curve parameters and non-finite values", () => {
    expect(() => positiveScore(0, { ...curve, low: 0 })).toThrow();
    expect(() => positiveScore(0, { ...curve, low: 75 })).toThrow();
    expect(() => positiveScore(0, { ...curve, max: 100 })).toThrow();
    expect(() => positiveScore(Number.NaN, curve)).toThrow();
  });

  it("distinguishes no opportunity, unknown and observed cancellation", () => {
    expect(initiative([], 0).value).toBe(0);
    expect(initiative([], null)).toMatchObject({ status: "unknown", value: null });
    expect(initiative([event("example-a", 4), event("example-b", -4)], 2)).toMatchObject({ raw: 0 });
    expect(initiative([event("example-a", 4), event("example-b", -4)], 2).value).toBeCloseTo(5 / Math.E);
  });

  it("replays at a fixed time and decays positive and negative contributions", () => {
    const events = [event("example-a", 4)];
    const first = initiative(events, 1);
    const later = initiative(events, 1, AS_OF + 28 * DAY);
    expect(first.raw).toBeCloseTo(4);
    expect(later.raw).toBeCloseTo(2);
    expect(initiative(events, 1, AS_OF)).toEqual(first);
    const stale = initiative(events, 1, AS_OF + 57 * DAY);
    expect(stale).toMatchObject({ status: "stale", stale: true });
    expect(stale.raw).toBeCloseTo(4 * 2 ** (-57 / 28));
    expect(stale.value).toBeGreaterThan(0);
    const negative = [event("example-negative", -4)];
    expect(initiative(negative, 1, AS_OF + 28 * DAY).raw).toBeCloseTo(-2);
    expect(initiative(negative, 1, AS_OF + 28 * DAY).value!).toBeGreaterThan(initiative(negative, 1).value!);
  });

  it("deduplicates identical keys and rejects conflicting records", () => {
    const a = event("example-a", 3);
    expect(initiative([a, { ...a }], 1)).toEqual(initiative([a], 1));
    expect(() => initiative([a, { ...a, score: 2 }], 1)).toThrow();
  });

  it("maps the last exam rank to a positive floor", () => {
    const result = replay(
      {
        studentId: "example-student",
        dimension: "external",
        asOf: AS_OF,
        opportunities: 1,
        cohort: "example-class",
        events: [{ ...event("example-exam", 0, { rank: 10, size: 10 }), cohort: "example-class" }],
      },
      experimentalRules,
    );
    expect(result.raw).toBeCloseTo(0);
    expect(result.value).toBeCloseTo(0.1);
  });

  it("requires sufficient evidence, distinct sessions and coverage for ability", () => {
    const events = [
      event("example-a", 3, { sessionId: "example-session-1" }),
      event("example-b", 3, { sessionId: "example-session-2" }),
      event("example-c", 3, { sessionId: "example-session-3" }),
    ];
    const ability = (observations: typeof events, opportunities: number) =>
      replay(
        {
          studentId: "example-student",
          dimension: "ability",
          asOf: AS_OF,
          opportunities: Array.from({ length: opportunities }, (_, i) => ({
            id: String(i),
            state: i < observations.length ? "observed" : "unobserved",
          })),
          events: observations.map((row, i) => ({ ...row, opportunityId: String(i) })),
        },
        experimentalRules,
      );
    expect(ability(events, 6).status).toBe("available");
    expect(ability(events.slice(0, 2), 4).status).not.toBe("available");
    expect(
      ability(
        events.map((e) => ({ ...e, sessionId: "example-session-1" })),
        3,
      ).status,
    ).not.toBe("available");
    expect(ability(events, 7).status).not.toBe("available");
  });

  it("counts matched opportunities once and does not infer observation from an episode count", () => {
    const events = [1, 2, 3].map((i) => ({ ...event(String(i), 3), sessionId: String(i), opportunityId: "a" }));
    const input = { studentId: "example-student", dimension: "ability", asOf: AS_OF, events };
    const opportunities = [
      { id: "a", state: "observed" },
      { id: "a", state: "observed" },
      { id: "b", state: "unobserved" },
      { id: "c", state: "unobserved" },
      { id: "d", state: "not_assigned" },
      { id: "e", state: "excused" },
    ];
    const extra = ["b", "d", "e"].map((id) => ({ ...event(id, -5), opportunityId: id }));
    expect(replay({ ...input, opportunities, events: [...events, ...extra] }, experimentalRules)).toMatchObject({
      opportunities: 3,
      coveredOpportunities: 1,
      coverage: 1 / 3,
      episodes: 3,
      negative: 0,
      value: null,
    });
    for (const count of [null, 1]) {
      expect(replay({ ...input, opportunities: count }, experimentalRules)).toMatchObject({
        coverage: null,
        value: null,
      });
    }
    expect(
      replay({ ...input, opportunities: opportunities.slice(0, 1), asOf: AS_OF + 113 * DAY }, experimentalRules),
    ).toMatchObject({ status: "stale", value: null });
  });

  it("compares effective exposure only, preferring real opportunities and rejecting circular inputs", () => {
    const sample = { studentId: "example-student", asOf: AS_OF, events: [event("example", 2)], opportunities: null };
    const internal = { ...sample, dimension: "internal" };
    const c = { ...sample, dimension: "compliance" };
    const a = { ...sample, dimension: "initiative" };
    const result = compareParticipation(internal, c, a, experimentalRules);
    expect(result.baseline).toEqual(replay(internal, experimentalRules));
    expect(result.adjustedExposure).toBeCloseTo(1.3);
    expect(compareParticipation({ ...internal, opportunities: 1 }, c, a, experimentalRules).factor).toBeNull();
    expect(compareParticipation(internal, c, { ...a, events: [] }, experimentalRules).factor).toBeNull();
    expect(() => compareParticipation(internal, internal, a, experimentalRules)).toThrow();
    expect(() => compareParticipation(internal, c, { ...a, asOf: AS_OF + 1 }, experimentalRules)).toThrow();
  });
});
