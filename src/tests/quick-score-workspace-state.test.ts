import { describe, expect, it } from "vitest";
import { isCardScore, isQuickScoreSessionState } from "@/features/quick-score/workspace-state";
import { quickScorePayload, quickScoreChanges, rebaseQuickScoreCards } from "@/features/quick-score/score-changes";

const card = {
  studentId: "student-1",
  studentName: "测试学生",
  scoreA: 3,
  scoreB: 4,
  scoreC: 2,
  present: true,
  note: "",
};

describe("quick-score workspace state", () => {
  it("submits only changed dimensions and separates attendance from scores", () => {
    const original = { ...card, scoreA: 4.2 };
    const originals = new Map([[card.studentId, original]]);
    expect(quickScorePayload([{ ...original, scoreB: 5 }], originals, "2099-01-01", "test-session")).toEqual({
      scores: [{ studentId: card.studentId, date: "2099-01-01", scoreB: 5 }], attendances: [], sessionCode: "test-session",
    });
    expect(quickScorePayload([{ ...original, present: false }], originals, "2099-01-01", "test-session")).toMatchObject({ scores: [], attendances: [{ studentId: card.studentId, present: false }] });
    expect(quickScoreChanges(original, original)).toEqual({});
    expect(quickScoreChanges({ ...original, scoreA: 4 }, original)).toEqual({ scoreA: 4 });
    expect(quickScoreChanges({ ...original, note: " " }, original)).toEqual({});
  });

  it("rebases an unsaved B change on the latest PDF A without restoring stale fields", () => {
    const baseline = { ...card, scoreA: 3 };
    const latest = { ...card, scoreA: 4.2, scoreC: 5 };
    expect(rebaseQuickScoreCards([latest], [{ ...baseline, scoreB: 5 }], { [card.studentId]: baseline })).toEqual([{ ...latest, scoreB: 5 }]);
  });

  it("does not submit or restore manual A over a raw assessment result", () => {
    const latest = { ...card, scoreA: 3.5, assessmentStatus: "RECORDED" };
    expect(quickScoreChanges({ ...latest, scoreA: 5, scoreB: 2 }, latest)).toEqual({ scoreB: 2 });
    expect(rebaseQuickScoreCards([latest], [{ ...card, scoreA: 5, scoreB: 2 }], { [card.studentId]: card })).toEqual([{ ...latest, scoreB: 2 }]);
    expect(quickScoreChanges({ ...latest, assessmentStatus: "ABSENT", scoreA: 0 }, latest)).toEqual({});
  });

  it("accepts the compatible card format", () => {
    expect(isCardScore(card)).toBe(true);
    expect(isCardScore({ ...card, present: "true" })).toBe(false);
    expect(isCardScore({ ...card, scoreA: null, scoreB: null, scoreC: null, present: null })).toBe(true);
  });

  it("requires teaching context, date, and valid cards", () => {
    const state = {
      context: { semesterId: "semester-1", className: "一班", sessionCode: "session-1" },
      date: "2026-07-14",
      cards: [card],
    };
    expect(isQuickScoreSessionState(state)).toBe(true);
    expect(isQuickScoreSessionState({ ...state, originalScores: { [card.studentId]: card }, legacyCards: [card] })).toBe(true);
    expect(isQuickScoreSessionState({ ...state, originalScores: { [card.studentId]: { ...card, scoreA: null } } })).toBe(true);
    expect(isQuickScoreSessionState({ ...state, cards: [{ ...card, scoreA: null }] })).toBe(true);
  });

  it("keeps null as unrecorded, submits an explicit score clear, and preserves zero", () => {
    const blank = { ...card, scoreA: null, scoreB: null, scoreC: null, present: null };
    const originals = new Map([[card.studentId, { ...card, scoreA: 4, present: true }]]);
    expect(quickScorePayload([blank], originals, "2099-01-01", "test-session")).toEqual({
      scores: [{ studentId: card.studentId, date: "2099-01-01", scoreA: null, scoreB: null, scoreC: null }],
      attendances: [],
      sessionCode: "test-session",
    });
    expect(quickScorePayload([{ ...blank, scoreA: 0 }], new Map([[card.studentId, blank]]), "2099-01-01", "test-session").scores).toEqual([
      { studentId: card.studentId, date: "2099-01-01", scoreA: 0 },
    ]);
  });
});
