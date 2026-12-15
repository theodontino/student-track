import { z } from "zod";
import { curveSchema, dimensions, rulesSchema } from "@/config/evaluation";

const id = z.string().trim().min(1);
const instant = z.int().refine((t) => Number.isFinite(new Date(t).valueOf()));
const event = z.strictObject({
  key: id,
  studentId: id,
  time: instant,
  score: z.int().min(-5).max(5).nullable(),
  sessionId: id.optional(),
  rank: z.int().positive().optional(),
  size: z.int().positive().optional(),
  cohort: id.optional(),
  source: id.default("example"),
  type: id.default("example"),
  verification: id.default("verified"),
  repeatIndex: z.int().nonnegative().default(0),
  early: z.boolean().default(false),
});
const request = z.strictObject({
  studentId: id,
  dimension: z.enum(dimensions),
  asOf: instant,
  opportunities: z.int().nonnegative().nullable(),
  cohort: id.optional(),
  events: z.array(event),
});

function finite(x: number) {
  if (!Number.isFinite(x)) throw new RangeError("Non-finite evaluation");
  return x;
}

export function positiveScore(x: number, curve: z.input<typeof curveSchema>) {
  finite(x);
  const { low, threshold, max } = curveSchema.parse(curve);
  if (x < low) return Math.max(Number.MIN_VALUE, low * Math.exp((x - low) / low));
  if (x <= threshold) return x;
  // Keep the floating point result strictly below the asymptote, even at overflow.
  return Math.min(
    Math.max(threshold, max - Math.max(Number.MIN_VALUE, max * Number.EPSILON)),
    max - (max - threshold) * Math.exp(-(x - threshold) / (max - threshold)),
  );
}

function lookup(table: Record<string, number>, key: string) {
  if (!Object.hasOwn(table, key)) throw new Error("Unknown weight key");
  return table[key];
}

/** Replay a frozen, single-dimension set of resolved facts. No approval flags or model writes. */
export function replay(rawInput: unknown, rawRules: unknown) {
  const input = request.parse(rawInput);
  const rules = rulesSchema.parse(rawRules);
  const p = rules.policies[input.dimension];
  const exam = input.dimension === "external";
  const level = input.dimension === "ability" || input.dimension === "relationship";
  const unique = new Map<string, z.output<typeof event>>();
  for (const row of input.events) {
    if (row.studentId !== input.studentId) throw new Error("Mixed student scope");
    if (row.time > input.asOf) continue;
    const previous = unique.get(row.key);
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error("Conflicting episode");
    unique.set(row.key, row);
  }

  const sessions = new Set<string>();
  const contributions: { key: string; time: number; base: number; weight: number; contribution: number }[] = [];
  let weight = 0,
    positive = 0,
    negative = 0;
  let latest: number | null = null;
  const day = 86400000;
  for (const key of [...unique.keys()].sort()) {
    const row = unique.get(key)!;
    let base = row.score;
    if (exam) {
      if (
        !input.cohort ||
        row.cohort !== input.cohort ||
        !row.rank ||
        !row.size ||
        row.size <= 1 ||
        row.rank > row.size
      )
        continue;
      base = (100 * (row.size - row.rank)) / (row.size - 1);
    }
    if (base === null) continue;
    const age = (input.asOf - row.time) / day;
    const factor = finite(
      lookup(p.sourceWeights, row.source) *
        lookup(p.typeWeights, row.type) *
        lookup(p.verificationWeights, row.verification) *
        p.repeatWeights[Math.min(row.repeatIndex, p.repeatWeights.length - 1)] *
        (row.early ? p.earlyWeight : 1),
    );
    if (!factor) continue;
    latest = Math.max(latest ?? row.time, row.time);
    const effective = finite(factor * 2 ** (-age / p.halfLifeDays));
    if (!effective) continue;
    const contribution = finite(effective * base);
    weight = finite(weight + effective);
    if (contribution > 0) positive = finite(positive + contribution);
    else negative = finite(negative + contribution);
    if (row.sessionId) sessions.add(row.sessionId);
    contributions.push({ key, time: row.time, base, weight: effective, contribution });
  }
  const common = {
    studentId: input.studentId,
    dimension: input.dimension,
    asOf: input.asOf,
    ruleVersion: rules.version,
    rules,
    weight,
    positive,
    negative,
    contributions,
    episodes: contributions.length,
    sessions: sessions.size,
    latest,
    opportunities: input.opportunities,
  };
  const unavailable = (status: "unknown" | "provisional" | "stale", reason: string) => ({
    ...common,
    status,
    reason,
    value: null,
    raw: null,
  });
  if (!exam && !level && !unique.size && input.opportunities === 0) {
    return { ...common, status: "inactive", value: 0, raw: null, reason: "未开始" };
  }
  if (latest !== null && (input.asOf - latest) / day > p.staleDays) return unavailable("stale", "证据已过期");
  if (!weight) return unavailable("unknown", "缺少可用证据");
  if (
    input.opportunities === 0 ||
    contributions.length < p.minEpisodes ||
    sessions.size < p.minSessions ||
    (p.minCoverage > 0 &&
      (input.opportunities === null || contributions.length / input.opportunities < p.minCoverage))
  ) {
    return unavailable("provisional", "独立证据、课次或机会覆盖不足");
  }
  const sum = positive + negative;
  const raw = finite(
    exam ? sum / weight : level ? p.gain * 50 * (1 + sum / finite(weight + p.shrinkage) / 5) : p.gain * sum,
  );
  const value =
    level || exam
      ? rules.floor + (rules.curve.max - rules.floor) * Math.min(1, Math.max(0, raw / 100))
      : positiveScore(raw, rules.curve);
  const reason = negative < 0 ? "含负向贡献，时间衰减可带来自然恢复，不能据此认定学习进步。" : "按证据时间衰减";
  return { ...common, status: "available", value, raw, reason };
}
