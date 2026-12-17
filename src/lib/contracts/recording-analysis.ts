import { z } from "zod";
import { TRANSCRIPT_QUOTE_MAX_CHARS } from "@/lib/classroom-transcript";

const item = {
  text: z.string().trim().min(1).max(2000),
  quote: z.string().trim().min(1).max(TRANSCRIPT_QUOTE_MAX_CHARS),
};
export const ModelResultSchema = z.strictObject({
  lessonFacts: z
    .array(
      z.strictObject({
        ...item,
        kind: z.enum(["content", "progress", "homework"]),
      }),
    )
    .max(100),
  studentEvents: z
    .array(
      z.strictObject({
        ...item,
        kind: z.enum(["observation", "intervention"]),
        studentName: z.string().trim().max(100),
      }),
    )
    .max(100),
});
const recordingId = z.string().trim().min(1).max(200);
export const readChunk = z.strictObject({
  operation: z.literal("read_recording_chunk"),
  recordingId,
  index: z.int().nonnegative().default(0),
});
export const submitAnalysis = z.strictObject({
  operation: z.literal("submit_recording_analysis"),
  recordingId,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  chunks: z
    .array(ModelResultSchema.extend({ index: z.int().nonnegative() }))
    .min(1)
    .max(32),
});
