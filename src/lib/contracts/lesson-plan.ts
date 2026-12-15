import { z } from "zod";
import { PrepareLessonSchema } from "./lesson-preparation";
const id = z.string().trim().min(1).max(200);
const minutes = z.int().positive().max(240);
const lock = z.enum(["none", "question", "module"]);
const edit = z
  .object({
    number: z.int().min(1).max(30),
    lock: lock.optional(),
    replacement: z
      .object({ questionId: id, versionId: id })
      .strict()
      .optional(),
    role: id.optional(),
    instruction: z.string().trim().min(1).max(1200).optional(),
    minutes: minutes.optional(),
    remove: z.boolean().optional(),
  })
  .strict();
export const LessonPlanSchema = z
  .object({
    operation: z.literal("plan_lesson"),
    action: z.enum(["read", "preview", "save"]),
    targetSessionId: id,
    revision: z.int().nonnegative().optional(),
    requestKey: id.optional(),
    previewHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    brief: PrepareLessonSchema.omit({
      operation: true,
      targetSessionId: true,
    }).optional(),
    title: id.optional(),
    edits: z.array(edit).max(30).optional(),
    add: z
      .array(
        z
          .object({
            questionId: id,
            versionId: id,
            role: id,
            instruction: z.string().trim().min(1).max(1200),
            minutes: minutes,
          })
          .strict(),
      )
      .max(30)
      .optional(),
    minutes: minutes.optional(),
    walkMinutes: z.int().nonnegative().max(240).optional(),
    carryMinutes: z.int().nonnegative().max(240).optional(),
  })
  .strict();
export type PlanInput = z.infer<typeof LessonPlanSchema>;
