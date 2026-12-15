import { z } from "zod";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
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
    quarterKey: id,
    nodes: z.array(elementResetNodeSchema).length(2),
    mode: z.enum(["manual_confirm", "preauthorized_auto"]),
    lateEntryPolicy: z.enum(["next_period_carry", "flag_for_review"]),
    preauthorization: elementResetPreauthorizationSchema.optional(),
  })
  .refine(
    (s) => s.nodes[0]!.nodeId !== s.nodes[1]!.nodeId && s.nodes[0]!.cutoffAt < s.nodes[1]!.cutoffAt,
    "Twice-per-quarter reset nodes must have distinct IDs and strictly increasing cutoffAt",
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
    nodes: s.nodes,
    lateEntryPolicy: s.lateEntryPolicy,
  });
}
