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
