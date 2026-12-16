import { FORMAL_DIMENSION_META } from "@/lib/b4-ui/catalog";
import type { PrismaClient } from "@/generated/prisma/client";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";
import { queryEffectiveStudentDimensions } from "./formal-assessment-service";

export type ProfileSummary = {
  ruleVersion: string | null;
  dimensions: DimensionEntry[];
};

// Callers supply IDs from the selected semester's non-deleted enrollments.
// The profile is longitudinal. The semester selects the roster, not a new scoring window.
export async function readProfiles(db: PrismaClient, ids: string[]) {
  const asOfMs = Date.now();
  const profiles = new Map<string, ProfileSummary>();
  if (!ids.length) return profiles;
  const first = await queryEffectiveStudentDimensions(db, { studentId: ids[0], asOfMs });
  const { dimensions, ruleVersion, rulesId } = first;
  profiles.set(ids[0], { dimensions, ruleVersion });
  if (!rulesId) {
    // The engine returns the same six unknown entries for everyone without a rule.
    for (const id of ids.slice(1)) profiles.set(id, { dimensions, ruleVersion });
    return profiles;
  }
  for (let i = 1; i < ids.length; i += 6) {
    await Promise.all(ids.slice(i, i + 6).map(async studentId => {
      const result = await queryEffectiveStudentDimensions(db, { studentId, rulesId, asOfMs });
      profiles.set(studentId, { dimensions: result.dimensions, ruleVersion });
    }));
  }
  return profiles;
}

export function summarizeDimensions(students: { dimensions: DimensionEntry[] }[]) {
  const keys = Object.keys(FORMAL_DIMENSION_META) as DimensionEntry["key"][];
  return keys.map(key => {
    const values = students.flatMap(student => student.dimensions.flatMap(d =>
      d.key === key && d.status === "published" && d.score !== null ? [d.score] : []
    )).sort((a, b) => a - b);
    const quantile = (p: number) => {
      if (!values.length) return null;
      const pos = (values.length - 1) * p;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return values[lo] + (values[hi] - values[lo]) * (pos - lo);
    };
    return {
      key, eligible: students.length, covered: values.length,
      mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      median: quantile(.5), q1: quantile(.25), q3: quantile(.75),
      distribution: [0, 20, 40, 60, 80].map(lo => ({ lo, count: values.filter(v => v >= lo && v < lo + 20).length })),
    };
  });
}

export async function readClassProfiles(db: PrismaClient, semesterId: string, classIds: string[]) {
  const roster = await db.studentClassEnrollment.findMany({
    where: { semesterId, classId: { in: classIds }, rosterStatus: "ACTIVE",
      class: { deletedAt: null }, semester: { deletedAt: null } },
    select: { classId: true, studentId: true },
  });
  const profiles = await readProfiles(db, roster.map(row => row.studentId));
  return new Map(classIds.map(id => {
    const students = roster.filter(row => row.classId === id).map(row => profiles.get(row.studentId)!);
    return [id, { ruleVersion: students[0]?.ruleVersion ?? null, dimensions: summarizeDimensions(students) }];
  }));
}

const PROFILE_COMPARISON_DAYS = 7;
const PROFILE_CONTRIBUTION_LIMIT = 12;

// Partition the complete replay, including records outside the visible recent rows.
// These values explain the change in weighted evidence, not points on the final scale.
type Contribution = { key: string; contribution: number };
export function compareContributions(now: Contribution[], then: Contribution[]) {
  const remaining = new Map(then.map(row => [row.key, row.contribution]));
  let added = 0, retained = 0, removed = 0;
  for (const row of now) {
    const prior = remaining.get(row.key);
    if (prior === undefined) added += row.contribution;
    else retained += row.contribution - prior;
    remaining.delete(row.key);
  }
  for (const old of remaining.values()) removed -= old;
  return { added, retained, removed };
}

export async function readProfileResearch(db: PrismaClient, studentId: string, asOfMs: number) {
  const current = await queryEffectiveStudentDimensions(db, { studentId, asOfMs, includeTrace: true });
  const beforeMs = asOfMs - PROFILE_COMPARISON_DAYS * 24 * 60 * 60 * 1000;
  const before = current.rulesId
    ? await queryEffectiveStudentDimensions(db, { studentId, asOfMs: beforeMs, includeTrace: true }).catch(() => undefined)
    : null;
  const requestedSources = Object.values(current.traces ?? {}).flatMap(trace => {
    const keys = new Set((trace.result?.contributions ?? []).toSorted((a, b) => b.time - a.time)
      .slice(0, PROFILE_CONTRIBUTION_LIMIT).map(row => row.key));
    return trace.facts.filter(isAssessmentSource).filter(fact => keys.has(fact.key));
  });
  const sourceIds = [...new Set(requestedSources.map(row => row.assessmentId))];
  const [assessmentSources, communicationSources] = sourceIds.length ? await Promise.all([
    db.eventAssessment.findMany({
      where: { studentId, id: { in: sourceIds } },
      select: {
        id: true, revision: true, approvalRef: true, effectiveReason: true, effectiveMultiplier: true, productionJson: true,
        event: { select: { type: true, description: true, rawText: true, recordingId: true, audioOffsetMs: true,
          session: { select: { code: true, semesterId: true, classId: true } } } },
        response: { select: { id: true, classification: true, questionId: true, classId: true, sessionId: true,
          session: { select: { semesterId: true } }, class: { select: { semesterId: true } } } },
      },
    }),
    db.communicationAssessment.findMany({
      where: { studentId, id: { in: sourceIds } },
      select: { id: true, revision: true, evidenceRef: true,
        communication: { select: { target: true, summary: true, sessionId: true } } },
    }),
  ]) : [[], []];
  const assessmentById = new Map(assessmentSources.map(row => [row.id, row]));
  const communicationById = new Map(communicationSources.map(row => [row.id, row]));
  return {
    asOfMs,
    beforeMs,
    ruleVersion: current.ruleVersion,
    beforeRuleVersion: before?.ruleVersion ?? null,
    beforeReadFailed: before === undefined,
    dimensions: current.dimensions.map(entry => {
      const trace = current.traces?.[entry.key];
      const result = trace?.result;
      const prior = before?.dimensions.find(item => item.key === entry.key);
      const sameRule = current.rulesId === before?.rulesId;
      const comparable = sameRule && entry.status === "published" && prior?.status === "published";
      const previous = sameRule ? before?.traces?.[entry.key]?.result : undefined;
      const previousContributions = previous
        ? new Map(previous.contributions.map(row => [row.key, row.contribution]))
        : null;
      const difference = comparable && entry.score !== null && prior.score !== null ? entry.score - prior.score : null;
      const policy = result?.rules.policies[entry.key];
      const facts = new Map(trace?.facts.filter(isAssessmentSource).map(row => [row.key, row.assessmentId]));
      return {
        ...entry,
        difference,
        priorStatus: prior?.status ?? null,
        priorScore: comparable ? prior.score : null,
        excludedCount: trace?.excluded?.length ?? 0,
        replay: result && {
          status: result.status,
          raw: result.raw,
          weight: result.weight,
          curve: result.rules.curve,
          floor: result.rules.floor,
          gain: policy?.gain ?? null,
          shrinkage: policy?.shrinkage ?? null,
          sessions: result.sessions,
          minSessions: policy?.minSessions ?? null,
          minCoverage: policy?.minCoverage ?? null,
          coverage: result.coverage,
          changes: comparable && previous ? compareContributions(result.contributions, previous.contributions) : null,
          positive: result.positive,
          negative: result.negative,
          opportunities: result.opportunities,
          coveredOpportunities: result.coveredOpportunities,
          halfLifeDays: policy?.halfLifeDays ?? null,
          minEpisodes: policy?.minEpisodes ?? null,
          count: result.contributions.length,
          rows: result.contributions.toSorted((a, b) => b.time - a.time).slice(0, PROFILE_CONTRIBUTION_LIMIT).map(row => {
            const id = facts.get(row.key) ?? "";
            const assessment = assessmentById.get(id);
            const communication = communicationById.get(id);
            return {
              ...row,
              priorContribution: previousContributions?.get(row.key) ?? null,
              priorComparable: previousContributions !== null,
              assessment: assessment && {
                event: assessment.event,
                response: assessment.response,
                revision: assessment.revision,
                effectiveMultiplier: assessment.effectiveMultiplier,
                effectiveReason: assessment.effectiveReason,
                rationale: readAssessmentRationale(assessment.productionJson),
                verification: assessment.approvalRef?.startsWith("rule-authorization:") ? "规则授权" : "教师确认",
              },
              communication,
            };
          }),
        },
      };
    }),
  };
}

function readAssessmentRationale(value: string | null) {
  if (!value) return null;
  try {
    const rationale: unknown = JSON.parse(value)?.rationale;
    return typeof rationale === "string" ? rationale : null;
  } catch {
    return null;
  }
}

function isAssessmentSource(fact: unknown): fact is { key: string; assessmentId: string } {
  return typeof fact === "object" && fact !== null && "key" in fact && typeof fact.key === "string" &&
    "assessmentId" in fact && typeof fact.assessmentId === "string";
}

export type ProfileResearch = Awaited<ReturnType<typeof readProfileResearch>>;
