import { z } from "zod";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
const quarterKeySchema = z.string().regex(/^\d{4}-Q[1-4]$/, "quarterKey must match YYYY-Q[1-4]");

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function quarterKeyAt(cutoffAt: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(cutoffAt));
  const year = parts.find((p) => p.type === "year")?.value;
  const month = Number(parts.find((p) => p.type === "month")?.value);
  if (!year || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("Unable to resolve calendar quarter in timezone");
  }
  return `${year}-Q${Math.ceil(month / 3)}`;
}

export const elementResetScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all_students") }),
  z.strictObject({ kind: z.literal("class_ids"), classIds: z.array(id).min(1) }),
]);

export const elementResetNodeSchema = z.strictObject({
  nodeId: id,
  cutoffAt: instant,
});

export const elementResetPreauthorizationSchema = z
  .strictObject({
    authorizedBy: z.literal("teacher"),
    authorizedAt: instant,
    validFrom: instant,
    validUntil: instant,
    authorizedConfigHash: sha256Hex,
    disabled: z.boolean(),
  })
  .refine((p) => p.validFrom <= p.validUntil, "Preauthorization validFrom must not exceed validUntil");

export const elementResetScheduleSchema = z
  .strictObject({
    scheduleId: id,
    ruleVersion: id,
    timezone: id.refine(isValidTimeZone, "Invalid IANA timezone"),
    scope: elementResetScopeSchema,
    quarterKey: quarterKeySchema,
    customPeriod:z.strictObject({start:instant,endExclusive:instant}).optional(),
    nodes: z.array(elementResetNodeSchema).length(2),
    mode: z.enum(["manual_confirm", "preauthorized_auto"]),
    lateEntryPolicy: z.enum(["next_period_carry", "flag_for_review"]),
    preauthorization: elementResetPreauthorizationSchema.optional(),
  })
  .refine(
    (s) => s.nodes[0]!.nodeId !== s.nodes[1]!.nodeId && s.nodes[0]!.cutoffAt < s.nodes[1]!.cutoffAt,
    "Twice-per-quarter reset nodes must have distinct IDs and strictly increasing cutoffAt",
  )
  .refine(
    (s) =>
      s.customPeriod ? s.customPeriod.start<=s.nodes[0]!.cutoffAt && s.customPeriod.endExclusive>s.nodes[1]!.cutoffAt :
      quarterKeyAt(s.nodes[0]!.cutoffAt, s.timezone) === s.quarterKey &&
      quarterKeyAt(s.nodes[1]!.cutoffAt, s.timezone) === s.quarterKey,
    "Reset nodes must fall inside the configured quarterKey in schedule.timezone",
  );

export type ElementResetSchedule = z.output<typeof elementResetScheduleSchema>;

export function computeElementResetConfigHash(rawSchedule: unknown): string {
  const s = elementResetScheduleSchema.parse(rawSchedule);
  return canonicalSha256({
    scheduleId: s.scheduleId,
    ruleVersion: s.ruleVersion,
    timezone: s.timezone,
    scope: s.scope,
    quarterKey: s.quarterKey,
    ...(s.customPeriod?{customPeriod:s.customPeriod}:{}),
    nodes: s.nodes,
    mode: s.mode,
    lateEntryPolicy: s.lateEntryPolicy,
  });
}
