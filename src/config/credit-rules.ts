import { z } from "zod";

export const creditRuleSchema = z.strictObject({
  version: z.string().trim().min(1),
  halfLifeDays: z.number().finite().positive(),
});

// Experimental projection parameters, not an active settlement rule.
export const experimentalCreditRule = creditRuleSchema.parse({
  version: "example-credit-1",
  halfLifeDays: 90,
});

export const creditDeliverableKinds = [
  "simple_material_qa",
  "personalized_feedback",
  "targeted_practice",
  "full_exam_analysis",
  "staged_intervention",
] as const;

export type CreditDeliverableKind = (typeof creditDeliverableKinds)[number];

export const creditFaceValueSchema = z.strictObject({
  version: z.string().trim().min(1),
  values: z.strictObject({
    simple_material_qa: z.int().positive(),
    personalized_feedback: z.int().positive(),
    targeted_practice: z.int().positive(),
    full_exam_analysis: z.int().positive(),
    staged_intervention: z.int().positive(),
  }),
});

export const experimentalCreditFaceValues = creditFaceValueSchema.parse({
  version: "example-credit-face-1",
  values: {
    simple_material_qa: 1,
    personalized_feedback: 3,
    targeted_practice: 5,
    full_exam_analysis: 8,
    staged_intervention: 13,
  },
});
