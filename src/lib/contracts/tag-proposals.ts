import { z } from "zod";
import { dimensions } from "./question-network";

const id = z.string().trim().min(1).max(200);
const dimension = z.enum(Object.keys(dimensions) as [string, ...string[]]);
export const guideOp = z.strictObject({
  operation: z.literal("get_annotation_guide"),
});
export const batchOp = z.strictObject({
  operation: z.literal("read_annotation_batch"),
  questionIds: z.array(id).min(1).max(20),
});
export const proposeOp = z.strictObject({
  operation: z.literal("submit_annotation_candidates"),
  items: z
    .array(
      z.strictObject({
        questionId: id,
        versionId: id,
        dimension,
        tag: id,
        targetPart: id.nullish(),
        evidence: z.string().trim().min(1).max(800),
      }),
    )
    .min(1)
    .max(200),
});
export const decisions = z
  .array(
    z.discriminatedUnion("decision", [
      z.strictObject({ id, decision: z.literal("accept"), tag: id }),
      z.strictObject({ id, decision: z.literal("reject") }),
    ]),
  )
  .min(1)
  .max(200);
