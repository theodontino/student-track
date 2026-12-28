import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardScore, SessionInfo } from "@/lib/types";
import StudentScoreGrid from "@/features/quick-score/StudentScoreGrid";
import { quickScoreChanges, quickScorePayload, rebaseQuickScoreCards } from "@/features/quick-score/score-changes";

const checkpoint: SessionInfo = {
  id: "test-checkpoint",
  code: "TEST-CP",
  semesterNumber: 1,
  type: "CHECKPOINT",
  lessonNumber: null,
  displayLabel: "合成检查点",
  disabledMetrics: '["B","C","D"]',
  metricDescriptors: "{}",
  date: "2099-08-01",
  class: "合成班",
  attendanceCount: 0,
};

const historical: CardScore = {
  studentId: "test-historical",
  studentName: "历史学生",
  editable: false,
  scoreA: 3,
  scoreB: null,
  scoreC: null,
  present: null,
  note: "",
};

const active: CardScore = {
  studentId: "test-active",
  studentName: "当前学生",
  editable: true,
  scoreA: null,
  scoreB: null,
  scoreC: null,
  present: null,
  note: "",
};

describe("quick-score CHECKPOINT read-only boundary", () => {
  it("does not change, rebase, or submit a historical card", () => {
    expect(quickScoreChanges({ ...historical, scoreA: 5, note: "不应发送" })).toEqual({});
    expect(rebaseQuickScoreCards(
      [historical],
      [{ ...historical, scoreA: 5, note: "不应恢复" }],
      { [historical.studentId]: historical },
    )).toEqual([historical]);
    expect(quickScorePayload([
      { ...historical, scoreA: 5, note: "不应发送" },
      { ...active, scoreA: 4 },
    ], new Map(), checkpoint.date, checkpoint.code)).toEqual({
      scores: [{ studentId: active.studentId, date: checkpoint.date, scoreA: 4 }],
      attendances: [],
      sessionCode: checkpoint.code,
    });
  });

  it("shows one historical read-only marker and hides its controls", () => {
    const markup = renderToStaticMarkup(<StudentScoreGrid
      cards={[historical, active]}
      originals={new Map()}
      genders={new Map()}
      session={checkpoint}
      onScore={() => undefined}
      onPresent={() => undefined}
      onNote={() => undefined}
    />);
    expect(markup.match(/历史记录 · 只读/g)).toHaveLength(1);
    expect(markup).toContain("历史学生");
    expect(markup).not.toContain('aria-label="历史学生备注"');
    // Only the editable card gets the six values plus the clear action for A.
    expect(markup.match(/data-score=/g)).toHaveLength(7);
  });
});
