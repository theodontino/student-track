import { z } from "zod";
const id = z.string().trim().min(1).max(200);
const pin = z.strictObject({ questionId: id, versionId: id });
export const reviewRequest = z.strictObject({
  items: z.array(pin).min(1).max(100),
});
export const planScope = z.strictObject({
  items: z
    .array(
      pin.extend({
        minutes: z.int().positive().max(240),
        practiceMinutes: z.int().nonnegative().max(240).optional(),
        followupMinutes: z.int().nonnegative().max(240).optional(),
        locked: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(100),
  minutes: z.int().positive().max(480),
  reserved: z.int().nonnegative().max(480).default(0),
  covered: z.array(id).max(200).optional(),
});
export const planOperation = planScope.extend({
  operation: z.literal("compare_question_budget"),
});
export const tagDecision = z.strictObject({
  action: z.literal("calibrate"),
  items: z
    .array(pin.extend({ dimension: id, tag: id, original: id, evidence: id }))
    .min(1)
    .max(500),
});
