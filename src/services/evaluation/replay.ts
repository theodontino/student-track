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
  opportunityId: id.optional(),
  rank: z.int().positive().optional(),
  size: z.int().positive().optional(),
  cohort: id.optional(),
  source: id.default("example"),
  type: id.default("example"),
  verification: id.default("verified"),
  repeatIndex: z.int().nonnegative().default(0),
  early: z.boolean().default(false),
  override:z.number().min(0.5).max(1.5).default(1),
});
const request = z.strictObject({
  studentId: id,
  dimension: z.enum(dimensions),
  asOf: instant,
  // A count alone cannot establish which opportunities were observed.
  opportunities: z.int().nonnegative().nullable(),
  cohort: id.optional(),
  events: z.array(event),
});
// Supplied separately from submitted observations by the synthetic replay caller.
// Windows are half-open so adjacent sessions cannot claim the same instant.
const opportunity = z
  .strictObject({
    id,
    studentId: id,
    dimension: z.enum(dimensions),
    sessionId: id,
    start: instant,
    end: instant,
    state: z.enum(["observed", "unobserved", "not_assigned", "excused"]),
  })
  .refine((item) => item.start < item.end);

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
export function replay(rawInput: unknown, rawRules: unknown, rawRoster?: unknown) {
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

  const roster = new Map<string, z.output<typeof opportunity>>();
  const hasRoster = rawRoster !== undefined;
  if (hasRoster) {
    if (input.opportunities !== null) throw new Error("Conflicting opportunity sources");
    for (const item of z.array(opportunity).parse(rawRoster)) {
      if (item.studentId !== input.studentId || item.dimension !== input.dimension)
        throw new Error("Mixed opportunity scope");
      const previous = roster.get(item.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(item)) throw new Error("Conflicting opportunity");
      roster.set(item.id, item);
    }
  }
  const applicable = hasRoster
    ? [...roster.values()].filter(
        (item) => item.start <= input.asOf && (item.state === "observed" || item.state === "unobserved"),
      ).length
    : input.opportunities;
  const covered = new Set<string>();
  const sessions = new Set<string>();
  const contributions: { key: string; time: number; base: number; weight: number; contribution: number }[] = [];
  let weight = 0,
    positive = 0,
    negative = 0;
  let latest: number | null = null;
  const day = 86400000;
  for (const key of [...unique.keys()].sort()) {
    const row = unique.get(key)!;
    // Accumulated behaviors can stand alone. A referenced opportunity must
    // independently establish scope, session, time and observation status.
    const linked = row.opportunityId ? roster.get(row.opportunityId) : undefined;
    const matched =
      !!linked &&
      linked.state === "observed" &&
      row.sessionId === linked.sessionId &&
      row.time >= linked.start &&
      row.time < linked.end;
    if (row.opportunityId && !matched) continue;
    if ((level || exam) && hasRoster && !matched) continue;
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
        (row.early ? p.earlyWeight : 1) * row.override,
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
    if (matched) covered.add(linked!.id);
    contributions.push({ key, time: row.time, base, weight: effective, contribution });
  }
  const stale = latest !== null && (input.asOf - latest) / day > p.staleDays;
  const coverage = hasRoster && applicable ? covered.size / applicable : null;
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
    opportunities: applicable,
    coveredOpportunities: hasRoster ? covered.size : null,
    coverage,
    stale,
  };
  const unavailable = (status: "unknown" | "provisional" | "stale", reason: string) => ({
    ...common,
    status,
    reason,
    value: null,
    raw: null,
  });
  if (!exam && !level && !contributions.length && applicable === 0) {
    return { ...common, status: "inactive", value: 0, raw: null, reason: "未开始" };
  }
  if (stale && (level || exam || p.stalePolicy === "withhold")) return unavailable("stale", "证据已过期");
  if (!weight) return unavailable("unknown", "缺少可用证据");
  if (
    ((level || exam) && applicable === 0) ||
    contributions.length < p.minEpisodes ||
    sessions.size < p.minSessions ||
    ((level || p.minCoverage > 0) && (coverage === null || coverage < p.minCoverage))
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
  return {
    ...common,
    status: stale ? "stale" : "available",
    value,
    raw,
    reason: stale ? "证据已过期，仅显示衰减积累。" + reason : reason,
  };
}

/**
 * Synthetic sensitivity analysis only. Estimate effective exposure, never a grade.
 * Recompute both proxies from the same student's frozen inputs under one ruleset.
 */
export function compareParticipation(internal: unknown, compliance: unknown, initiative: unknown, rawRules: unknown) {
  const baseline = replay(internal, rawRules);
  if (baseline.dimension !== "internal") throw new Error("Only internal exposure can be compared");
  const unchanged = (reason: string) => ({
    baseline,
    reason,
    participation: null,
    factor: null,
    adjustedExposure: null,
  });
  if (baseline.status !== "available") return unchanged("缺少时效内的有效证据");
  if (baseline.opportunities !== null) return unchanged("已有实际机会数据，优先使用实际暴露量");
  const c = replay(compliance, baseline.rules);
  const a = replay(initiative, baseline.rules);
  if (
    c.dimension !== "compliance" ||
    a.dimension !== "initiative" ||
    [c, a].some((r) => r.studentId !== baseline.studentId || r.asOf !== baseline.asOf)
  ) {
    throw new Error("Mismatched participation scope");
  }
  if (c.status !== "available" || a.status !== "available" || c.value === null || a.value === null) {
    return unchanged("参与代理证据不足或过期");
  }
  const p = baseline.rules.participation;
  const participation = (p.complianceShare * c.value + (1 - p.complianceShare) * a.value) / baseline.rules.curve.max;
  const factor = Math.min(p.maxFactor, Math.max(p.minFactor, p.reference / Math.max(participation, p.epsilon)));
  return {
    baseline,
    participation,
    factor,
    adjustedExposure: finite(baseline.weight * factor),
    reason: "仅对照内部表现的有效暴露量，未改变属性分值",
  };
}
