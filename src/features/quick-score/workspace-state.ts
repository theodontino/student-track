import type { CardScore } from "@/lib/types";
import { isTeachingContext } from "@/features/teaching-context/url-context";
import type { QuickScoreSessionState } from "./types";

export function isCardScore(value: unknown): value is CardScore {
  if (!value || typeof value !== "object") return false;
  const card = value as Partial<CardScore>;
  return typeof card.studentId === "string"
    && typeof card.studentName === "string"
    && (card.editable === undefined || typeof card.editable === "boolean")
    && (typeof card.scoreA === "number" || card.scoreA === null)
    && (typeof card.scoreB === "number" || card.scoreB === null)
    && (typeof card.scoreC === "number" || card.scoreC === null)
    && (typeof card.present === "boolean" || card.present === null)
    && typeof card.note === "string";
}

export function isQuickScoreSessionState(value: unknown): value is QuickScoreSessionState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<QuickScoreSessionState>;
  return isTeachingContext(state.context)
    && typeof state.date === "string"
    && Array.isArray(state.cards)
    && state.cards.every(isCardScore)
    && (state.originalScores === undefined || (
      state.originalScores !== null && typeof state.originalScores === "object"
      && !Array.isArray(state.originalScores)
      && Object.values(state.originalScores).every((score) => score && typeof score === "object"
        && (typeof score.scoreA === "number" || score.scoreA === null)
        && (typeof score.scoreB === "number" || score.scoreB === null)
        && (typeof score.scoreC === "number" || score.scoreC === null)
        && (typeof score.present === "boolean" || score.present === null))
    ))
    && (state.legacyCards === undefined || (Array.isArray(state.legacyCards) && state.legacyCards.every(isCardScore)));
}
