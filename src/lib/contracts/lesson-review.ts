import { z } from "zod";
import { QuestionUsageKindSchema } from "@/lib/contracts/question-bank";

const id = z.string().trim().min(1).max(200);
const planned = {
  questionId: id,
  note: z.string().trim().max(1000).optional(),
};
const actual = {
  ...planned,
  versionId: id,
  usageKind: QuestionUsageKindSchema,
  prompt: z.enum(["none", "prompted", "unknown"]),
};
const item = z.discriminatedUnion("status", [
  z.object({ ...planned, status: z.literal("skipped") }).strict(),
  z.object({ ...actual, status: z.literal("used") }).strict(),
  z
    .object({ ...actual, status: z.literal("replaced"), actualQuestionId: id })
    .strict(),
]);

export const ReviewLessonSchema = z
  .object({
    operation: z.literal("review_lesson"),
    targetSessionId: id,
    revision: z.number().int().positive(),
    action: z.enum(["get", "confirm"]),
    requestKey: id.optional(),
    teacherConfirmed: z.literal(true).optional(),
    items: z.array(item).min(1).max(100).optional(),
  })
  .strict()
  .refine(
    (x) =>
      x.action === "confirm"
        ? Boolean(x.teacherConfirmed && x.items && x.requestKey)
        : !x.teacherConfirmed && !x.items && !x.requestKey,
    "读取时不传确认字段，写入时必须提供教师确认、请求键和逐题使用情况",
  );
export type ReviewLessonInput = z.infer<typeof ReviewLessonSchema>;
