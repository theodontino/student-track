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

function opportunity(id: string, sessionId: string, state = "observed", dimension = "ability") {
  return { id, studentId: "example-student", dimension, sessionId, start: AS_OF - DAY, end: AS_OF + DAY, state };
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
          opportunities: null,
          events: observations.map((row, i) => ({ ...row, opportunityId: String(i) })),
        },
        experimentalRules,
        Array.from({ length: opportunities }, (_, i) =>
          opportunity(
            String(i),
            observations[i]?.sessionId ?? `example-session-${i}`,
            i < observations.length ? "observed" : "unobserved",
          ),
        ),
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
      opportunity("a", "1"),
      opportunity("a", "1"),
      opportunity("b", "2", "unobserved"),
      opportunity("c", "3", "unobserved"),
      opportunity("d", "4", "not_assigned"),
      opportunity("e", "5", "excused"),
    ];
    const extra = ["b", "d", "e"].map((id) => ({ ...event(id, -5), opportunityId: id }));
    expect(
      replay({ ...input, opportunities: null, events: [...events, ...extra] }, experimentalRules, opportunities),
    ).toMatchObject({
      opportunities: 3,
      coveredOpportunities: 1,
      coverage: 1 / 3,
      episodes: 1,
      sessions: 1,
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
      replay(
        { ...input, opportunities: null, asOf: AS_OF + 113 * DAY },
        experimentalRules,
        opportunities.slice(0, 1),
      ),
    ).toMatchObject({ status: "stale", value: null });
  });

  it("binds opportunity evidence to the trusted student, dimension, session and time window", () => {
    const input = { studentId: "example-student", dimension: "ability", asOf: AS_OF, opportunities: null };
    const roster = [opportunity("a", "example-session")];
    const valid = { ...event("example-valid", 3, { sessionId: "example-session" }), opportunityId: "a" };
    const forged = [
      { ...valid, key: "example-other-session", sessionId: "other-session" },
      { ...valid, key: "example-before", time: AS_OF - DAY - 1 },
      { ...valid, key: "example-end", time: AS_OF + DAY },
    ];
    expect(
      replay({ ...input, asOf: AS_OF + DAY, events: [valid, ...forged] }, experimentalRules, roster),
    ).toMatchObject({
      episodes: 1,
      sessions: 1,
      coveredOpportunities: 1,
      status: "provisional",
    });
    expect(() =>
      replay({ ...input, events: [valid] }, experimentalRules, [{ ...roster[0], studentId: "other-student" }]),
    ).toThrow();
    expect(() =>
      replay({ ...input, events: [valid] }, experimentalRules, [{ ...roster[0], dimension: "relationship" }]),
    ).toThrow();
    expect(() =>
      replay({ ...input, events: [valid] }, experimentalRules, [
        ...roster,
        { ...roster[0], sessionId: "other-session" },
      ]),
    ).toThrow();
    expect(
      replay({ ...input, events: [valid, { ...valid, key: "example-copy" }] }, experimentalRules, roster),
    ).toMatchObject({ sessions: 1, coveredOpportunities: 1, value: null });
  });

  it("keeps independent accumulated behaviors when a roster contains inapplicable or unverified opportunities", () => {
    const input = {
      studentId: "example-student",
      dimension: "initiative",
      asOf: AS_OF,
      opportunities: null,
      events: [event("example-positive", 4), event("example-negative", -3)],
    };
    const roster = [
      opportunity("a", "example-session", "not_assigned", "initiative"),
      opportunity("b", "example-session", "excused", "initiative"),
      opportunity("c", "example-session", "unobserved", "initiative"),
    ];
    expect(replay(input, experimentalRules, roster)).toMatchObject({
      status: "available",
      episodes: 2,
      positive: 4,
      negative: -3,
      opportunities: 1,
      coveredOpportunities: 0,
    });
    expect(replay({ ...input, events: [] }, experimentalRules, roster)).toMatchObject({
      status: "unknown",
      value: null,
    });
    expect(replay({ ...input, events: [] }, experimentalRules, roster.slice(0, 2))).toMatchObject({
      status: "inactive",
      value: 0,
    });
    expect(
      replay(
        { ...input, events: [{ ...input.events[0], opportunityId: "c", sessionId: "example-session" }] },
        experimentalRules,
        roster,
      ),
    ).toMatchObject({ status: "unknown", episodes: 0, value: null });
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
