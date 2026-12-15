import { z } from "zod";
import { PrepareLessonSchema } from "./lesson-preparation";

export const LessonContextSchema = PrepareLessonSchema.omit({ operation: true })
  .partial()
  .extend({
    operation: z.literal("get_lesson_context"),
    targetSessionId: PrepareLessonSchema.shape.targetSessionId,
    responseId: z.string().trim().min(1).max(200).optional(),
    selectionSnapshotId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type LessonContextInput = z.input<typeof LessonContextSchema>;
