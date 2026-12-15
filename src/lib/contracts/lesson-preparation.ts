import { z } from "zod";

const id = z.string().trim().min(1).max(200);
const tags = z.array(z.string().trim().min(1).max(120)).max(50);
export const PrepareLessonSchema = z
  .object({
    operation: z.literal("prepare_lesson"),
    targetSessionId: id,
    semesterGoal: z.string().trim().min(1).max(500),
    schoolProgress: z.string().trim().min(1).max(500).optional(),
    semesterKey: id.default("current"),
    coveredPrerequisites: tags.optional(),
    lessonMode: z.enum(["sync", "preview"]).default("sync"),
    avoidMasteredTypes: z.boolean().default(false),
    progressByStudent: z
      .array(z.object({ studentId: id, coveredPrerequisites: tags }).strict())
      .min(1)
      .max(200)
      .optional(),
    focusTags: tags.min(1),
    excludedKnowledgeTags: tags.default([]),
    materialIds: z.array(id).min(1).max(50).optional(),
    studentIds: z.array(id).min(1).max(200).optional(),
    subject: id.default("chemistry"),
    targetCount: z.number().int().min(1).max(30).default(5),
    minutes: z.number().int().min(5).max(240).default(45),
    excludeSeen: z.boolean().default(true),
    verificationMode: z
      .enum(["teacher_only", "any_active"])
      .default("teacher_only"),
    omitQuestionIds: z.array(id).max(200).default([]),
    responseId: id.optional(),
    selectionSnapshotId: id.optional(),
  })
  .strict();
export type LessonInput = z.infer<typeof PrepareLessonSchema>;
