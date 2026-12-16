import { z } from "zod";
export const documentKinds = {
  outline: "教学大纲",
  lecture: "讲稿",
  handout: "教材讲义",
  slides: "课件",
};
export const documentKind = z.enum(["outline", "lecture", "handout", "slides"]);
const id = z.string().trim().min(1).max(200);
export const sectionEdit = z.strictObject({
  sectionId: id,
  revision: z.int().positive(),
  title: id,
  body: z.string().max(80000),
  depth: z.int().min(1).max(6),
  tags: z.array(id).max(40),
  questions: z
    .array(z.strictObject({ questionId: id, versionId: id }))
    .max(100),
  share: z.boolean(),
});
export const outlineOperation = z.strictObject({
  operation: z.literal("get_teaching_outline"),
  search: id.optional(),
  documentId: id.optional(),
  sectionId: id.optional(),
  tag: id.optional(),
  questionId: id.optional(),
  offset: z.int().nonnegative().optional(),
});
