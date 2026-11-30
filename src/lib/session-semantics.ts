import { z } from "zod";

export const METRIC_DIMENSIONS = ["A", "B", "C", "D"] as const;
export type MetricDimension = typeof METRIC_DIMENSIONS[number];
export type SessionType = "REGULAR" | "CHECKPOINT";
export const DEFAULT_METRIC_DESCRIPTORS = { A: "学习与测验", B: "精神与纪律", C: "课后任务", D: "考勤" };
export const SessionConfigSchema = z.object({
  type: z.enum(["REGULAR", "CHECKPOINT"]).optional(),
  displayLabel: z.string().trim().max(120).nullable().optional(),
  disabledMetrics: z.array(z.enum(METRIC_DIMENSIONS)).max(4).optional(),
  metricDescriptors: z.object({
    A: z.string().trim().max(80).optional(), B: z.string().trim().max(80).optional(),
    C: z.string().trim().max(80).optional(), D: z.string().trim().max(80).optional(),
  }).strict().optional(),
}).strict();
export type SessionConfigInput = z.infer<typeof SessionConfigSchema>;
export interface SessionSemantics {
  type?: SessionType;
  disabledMetrics?: string | readonly string[];
  metricDescriptors?: string | Partial<Record<MetricDimension, string>>;
  displayLabel?: string | null;
  lessonNumber?: number | null;
}
export interface NullableScores { scoreA: number | null; scoreB: number | null; scoreC: number | null; scoreD: number | null; }

export function disabledDimensions(session?: SessionSemantics | null): MetricDimension[] {
  const value = typeof session?.disabledMetrics === "string" ? JSON.parse(session.disabledMetrics) : session?.disabledMetrics;
  return (value ?? (session?.type === "CHECKPOINT" ? ["B", "C", "D"] : [])) as MetricDimension[];
}
export function metricEnabled(session: SessionSemantics | null | undefined, dimension: MetricDimension) {
  return !disabledDimensions(session).includes(dimension);
}
export function isRegularSession(session?: SessionSemantics | null) { return session?.type !== "CHECKPOINT"; }
export function usesAttendance(session?: SessionSemantics | null) { return isRegularSession(session) && metricEnabled(session, "D"); }
export function metricDescriptors(session?: SessionSemantics | null) {
  const values = typeof session?.metricDescriptors === "string" ? JSON.parse(session.metricDescriptors) : session?.metricDescriptors;
  const overrides = Object.fromEntries(Object.entries(values ?? {}).filter(([, value]) => typeof value === "string" && value.trim()));
  return { ...DEFAULT_METRIC_DESCRIPTORS, ...overrides } as Record<MetricDimension, string>;
}
export function effectiveScores<T extends NullableScores>(metric: T, session?: SessionSemantics | null): T {
  const result = { ...metric };
  for (const dimension of METRIC_DIMENSIONS) if (!metricEnabled(session, dimension)) result[`score${dimension}`] = null;
  return result;
}
export function averagePresent(values: readonly (number | null | undefined)[]): number | null {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
}
export function sessionDisplayLabel(session: SessionSemantics = {}) {
  return session.displayLabel || (session.type === "CHECKPOINT" ? "检查点" : session.lessonNumber ? `授课 #${session.lessonNumber}` : "正常课");
}
export function sessionConfigSnapshot(session: SessionSemantics = {}) {
  return { type: session.type ?? "REGULAR", lessonNumber: session.lessonNumber ?? null,
    displayLabel: session.displayLabel ?? null, disabledMetrics: disabledDimensions(session), metricDescriptors: metricDescriptors(session) };
}

export const ASSESSMENT_CONVERSION_VERSION = "raw-ratio-5.v1";
export function deriveAssessmentA(rawScore: number, maxScore: number) {
  if (!Number.isFinite(rawScore) || !Number.isFinite(maxScore) || maxScore <= 0 || rawScore < 0 || rawScore > maxScore) {
    throw new Error("原始得分必须在 0 与满分之间，满分必须大于 0");
  }
  return Math.round(rawScore / maxScore * 50) / 10;
}
