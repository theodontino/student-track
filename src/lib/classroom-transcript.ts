import { z } from "zod";

export const TRANSCRIPT_MAX_CHARS = 200_000;
export const TRANSCRIPT_CHUNK_CHARS = 12_000;
export const TRANSCRIPT_QUOTE_MAX_CHARS = 500;
export const transcriptFactLabels = { content: "实际内容与方法", progress: "教学进度与未完成内容", homework: "作业与订正要求" } as const;
export const transcriptEventLabels = { observation: "课堂表现", intervention: "教师处理" } as const;

const QuoteSchema = z.object({ text: z.string().min(1).max(TRANSCRIPT_QUOTE_MAX_CHARS), start: z.number().int().nonnegative(), end: z.number().int().positive() });
const FactSchema = z.object({
  id: z.string().min(1), kind: z.enum(["content", "progress", "homework"]),
  text: z.string().trim().min(1).max(2000), quote: QuoteSchema, selected: z.boolean(),
});
const EventSchema = z.object({
  id: z.string().min(1), kind: z.enum(["observation", "intervention"]),
  studentName: z.string().trim().max(100), studentId: z.string().min(1).nullable(),
  text: z.string().trim().min(1).max(2000), quote: QuoteSchema, selected: z.boolean(),
});

export const TranscriptEditsSchema = z.object({ lessonFacts: z.array(FactSchema).max(300), studentEvents: z.array(EventSchema).max(500) });
export const TranscriptAnalysisSchema = TranscriptEditsSchema.extend({
  version: z.literal(1), state: z.enum(["analyzing", "ready", "failed"]),
  baseDraftId: z.string().nullable(), error: z.string().nullable(),
});
export const TranscriptFactsSnapshotSchema = z.object({
  version: z.literal(1), draftId: z.string(), confirmedAt: z.string(),
  lessonFacts: z.array(FactSchema), studentEvents: z.array(EventSchema),
});
export type TranscriptEdits = z.infer<typeof TranscriptEditsSchema>;
export type TranscriptAnalysis = z.infer<typeof TranscriptAnalysisSchema>;
export type TranscriptFactsSnapshot = z.infer<typeof TranscriptFactsSnapshotSchema>;
export const TranscriptLessonFactsSchema = TranscriptFactsSnapshotSchema.pick({ draftId: true, lessonFacts: true });
export type TranscriptLessonFacts = z.infer<typeof TranscriptLessonFactsSchema>;
export type TranscriptStudent = { id: string; name: string; studentId: string };
export type TranscriptDraftDetail = {
  id: string; sessionCode: string; status: string; rawText: string;
  analysis: TranscriptAnalysis; createdAt: string;
};
export type TranscriptWorkspace = {
  session: { id: string; code: string; className: string };
  students: TranscriptStudent[];
  current: TranscriptFactsSnapshot | null;
  drafts: Array<{ id: string; status: string; state: TranscriptAnalysis["state"]; createdAt: string }>;
  draft: TranscriptDraftDetail | null;
};

export function readTranscriptFacts(raw: string | null | undefined): TranscriptFactsSnapshot | null {
  if (!raw) return null;
  try { return TranscriptFactsSnapshotSchema.parse(JSON.parse(raw)); } catch { return null; }
}

/** This display text deliberately excludes raw transcript and individual student events. */
export function transcriptLessonText(snapshot: TranscriptFactsSnapshot | null): string {
  return snapshot?.lessonFacts.map((fact) => `${transcriptFactLabels[fact.kind]}：${fact.text}`).join("\n") ?? "";
}

/** Preserve every character and overlap short evidence spans at chunk boundaries. */
export function splitTranscript(rawText: string, size = TRANSCRIPT_CHUNK_CHARS): Array<{ text: string; start: number }> {
  const chunks: Array<{ text: string; start: number }> = [];
  for (let start = 0; start < rawText.length;) {
    let end = Math.min(start + size, rawText.length);
    if (end < rawText.length) {
      const boundary = Math.max(...["\n", "。", "！", "？", ". ", "! ", "? "].map((separator) => rawText.lastIndexOf(separator, end - 1)));
      if (boundary > start + size / 2) end = boundary + 1;
    }
    chunks.push({ text: rawText.slice(start, end), start });
    if (end === rawText.length) break;
    start = end - Math.min(TRANSCRIPT_QUOTE_MAX_CHARS, Math.floor(size / 4));
  }
  return chunks;
}

// Offsets refer to the original transcript, never to corrected text.
export function transcriptEvidence(chunk: {text:string;start:number}) {
  return Array.from(chunk.text.matchAll(/[^\r\n]{1,450}/gu), match=>{
    const start=chunk.start+match.index;
    return {id:"@"+start,start,text:match[0]};
  }).filter(row=>row.text.trim());
}
