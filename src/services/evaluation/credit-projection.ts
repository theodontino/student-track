import { z } from "zod";
import { creditRuleSchema } from "@/config/credit-rules";

const id = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const points = z.int().positive();
const common = { id, studentId: id, commitmentId: id, recordedAt: instant };
const entry = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("award"),
    points,
    deliveredAt: instant,
    settlementRuleVersion: id,
    confirmationRef: id,
  }).refine((row) => row.deliveredAt <= row.recordedAt),
  z.strictObject({
    ...common,
    kind: z.literal("reversal"),
    reversesId: id,
    confirmationRef: id,
  }),
]);
const inputSchema = z.strictObject({
  studentId: id,
  asOf: instant,
  periodStart: instant,
  entries: z.array(entry),
}).refine((input) => input.periodStart <= input.asOf);

function safeAdd(a: number, b: number) {
  const result = a + b;
  if (!Number.isSafeInteger(result)) throw new Error("Credit total exceeds safe integer range");
  return result;
}

/**
 * Pure projection of a complete, already confirmed, single-student ledger.
 * No settlement, authorization, database or Agent entrypoint. The caller must
 * establish confirmation provenance and history completeness before invoking.
 * The historical clock is recording time, decay starts at actual delivery.
 */
export function projectCredit(raw: unknown, rawRule: unknown) {
  const input = inputSchema.parse(raw);
  const rule = creditRuleSchema.parse(rawRule);
  const unique = new Map<string, z.output<typeof entry>>();
  for (const row of input.entries) {
    if (row.studentId !== input.studentId) throw new Error("Mixed credit student scope");
    if (row.recordedAt > input.asOf) continue;
    const old = unique.get(row.id);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) throw new Error("Conflicting credit entry");
    unique.set(row.id, row);
  }
  const rows = [...unique.values()].sort((a, b) => a.recordedAt - b.recordedAt || a.id.localeCompare(b.id));
  const awards = new Map<string, Extract<z.output<typeof entry>, { kind: "award" }>>();
  for (const row of rows) if (row.kind === "award") awards.set(row.id, row);
  const reversed = new Map<string, Extract<z.output<typeof entry>, { kind: "reversal" }>>();
  for (const row of rows) {
    if (row.kind !== "reversal") continue;
    const original = awards.get(row.reversesId);
    if (!original || original.commitmentId !== row.commitmentId || original.recordedAt > row.recordedAt)
      throw new Error("Invalid credit reversal");
    if (reversed.has(original.id)) throw new Error("Duplicate credit reversal");
    reversed.set(original.id, row);
  }
  // A corrected award may follow a reversal, but valid award intervals for
  // the same commitment must not overlap, even in historical ledger segments.
  const byCommitment = new Map<string, typeof rows>();
  for (const row of awards.values()) {
    const list = byCommitment.get(row.commitmentId) ?? [];
    list.push(row);
    byCommitment.set(row.commitmentId, list);
  }
  for (const list of byCommitment.values()) {
    list.sort((a, b) => a.recordedAt - b.recordedAt || a.id.localeCompare(b.id));
    for (let i = 1; i < list.length; i++) {
      const previous = list[i - 1];
      const closure = reversed.get(previous.id);
      if (!closure || closure.recordedAt > list[i].recordedAt || previous.recordedAt === list[i].recordedAt)
        throw new Error("Overlapping credit awards for commitment");
    }
  }
  let historicalGranted = 0, historicalReversed = 0, periodNet = 0, activeFaceValue = 0, current = 0;
  const contributions = [];
  for (const row of awards.values()) {
    historicalGranted = safeAdd(historicalGranted, row.points);
    const closure = reversed.get(row.id);
    if (row.recordedAt >= input.periodStart) periodNet = safeAdd(periodNet, row.points);
    if (closure) {
      historicalReversed = safeAdd(historicalReversed, row.points);
      if (closure.recordedAt >= input.periodStart) periodNet = safeAdd(periodNet, -row.points);
    }
    const ageDays = (input.asOf - row.deliveredAt) / 86_400_000;
    const value = closure ? 0 : row.points * 2 ** (-ageDays / rule.halfLifeDays);
    if (!closure) activeFaceValue = safeAdd(activeFaceValue, row.points);
    current += value;
    contributions.push({
      entryId: row.id, commitmentId: row.commitmentId, faceValue: row.points,
      deliveredAt: row.deliveredAt, recordedAt: row.recordedAt,
      settlementRuleVersion: row.settlementRuleVersion,
      reversalId: closure?.id ?? null, ageDays, value,
    });
  }
  if (!Number.isFinite(current)) throw new Error("Invalid credit projection");
  return {
    studentId: input.studentId, asOf: input.asOf, periodStart: input.periodStart,
    projectionRuleVersion: rule.version, halfLifeDays: rule.halfLifeDays,
    current, historicalGranted, historicalReversed, activeFaceValue, periodNet,
    contributions,
  };
}
