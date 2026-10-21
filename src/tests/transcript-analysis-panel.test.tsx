import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  compareTranscriptCandidates,
  TRANSCRIPT_TEXT_FILE_MAX_BYTES,
  TranscriptAnalysisPanel,
  transcriptTextFileError,
} from "@/features/feedback/TranscriptAnalysisPanel";
import type { TranscriptEdits, TranscriptFactsSnapshot } from "@/lib/classroom-transcript";

const current: TranscriptFactsSnapshot = {
  version: 1,
  draftId: "test-draft-before",
  confirmedAt: "2040-01-02T00:00:00.000Z",
  lessonFacts: [{ id: "test-fact-before", kind: "content", text: "合成旧内容", quote: { text: "合成旧引用", start: 0, end: 4 }, selected: true }],
  studentEvents: [{ id: "test-event-before", kind: "observation", studentName: "张三", studentId: "test-student", text: "合成旧表现", quote: { text: "张三合成引用", start: 5, end: 11 }, selected: true }],
};

const edits: TranscriptEdits = {
  lessonFacts: [{ id: "test-fact-after", kind: "progress", text: "合成新进度", quote: { text: "合成新引用", start: 12, end: 16 }, selected: true }],
  studentEvents: [{ id: "test-event-after", kind: "intervention", studentName: "李四", studentId: null, text: "合成新处理", quote: { text: "李四合成引用", start: 17, end: 23 }, selected: false }],
};

describe("transcript analysis panel", () => {
  it("renders as a closed, session-scoped classroom transcript disclosure", () => {
    const markup = renderToStaticMarkup(<TranscriptAnalysisPanel sessionId="test-session" />);
    expect(markup).toContain('data-testid="transcript-analysis-panel"');
    expect(markup).toContain('aria-label="课堂逐字稿（当前班）"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("逐字稿原文和必要的学生姓名");
  });

  it("accepts only one text file under the explicit byte limit", () => {
    expect(TRANSCRIPT_TEXT_FILE_MAX_BYTES).toBe(1_048_576);
    expect(transcriptTextFileError({ name: "class.txt", size: TRANSCRIPT_TEXT_FILE_MAX_BYTES })).toBeNull();
    expect(transcriptTextFileError({ name: "class.TXT", size: 1 })).toBeNull();
    expect(transcriptTextFileError({ name: "class.docx", size: 1 })).toContain("只支持单个 .txt");
    expect(transcriptTextFileError({ name: "class.txt", size: TRANSCRIPT_TEXT_FILE_MAX_BYTES + 1 })).toContain("1 MiB");
  });

  it("summarizes selected content additions and removals against the current revision", () => {
    expect(compareTranscriptCandidates(current, edits)).toEqual({
      added: ["教学进度与未完成内容：合成新进度"],
      removed: ["实际内容与方法：合成旧内容", "课堂表现（张三）：合成旧表现"],
    });
    expect(compareTranscriptCandidates(null, edits)).toEqual({ added: [], removed: [] });
  });
});
