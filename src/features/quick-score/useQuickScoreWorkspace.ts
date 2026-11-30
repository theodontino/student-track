"use client";

import { useMemo, useState } from "react";
import type { CardScore } from "@/lib/types";
import { isQuickScoreCardReadOnly, quickScoreChanges, type OriginalScore } from "./score-changes";

export type { OriginalScore } from "./score-changes";
export function hasQuickScoreCardChanged(card: CardScore, original?: OriginalScore) { return Object.keys(quickScoreChanges(card, original)).length > 0; }

export function useQuickScoreWorkspace() {
  const [cards, setCards] = useState<CardScore[]>([]);
  const [originalScores, setOriginalScores] = useState<Map<string, OriginalScore>>(new Map());
  const changedCards = useMemo(() => cards.filter((card) => hasQuickScoreCardChanged(card, originalScores.get(card.studentId))), [cards, originalScores]);
  function setScore(index: number, dimension: "A" | "B" | "C", value: number | null) { setCards((current) => { if (isQuickScoreCardReadOnly(current[index]) || (dimension === "A" && current[index].assessmentStatus)) return current; const next = [...current]; next[index] = { ...next[index], [`score${dimension}`]: value }; return next; }); }
  function togglePresent(index: number) {
    setCards((current) => {
      if (isQuickScoreCardReadOnly(current[index])) return current;
      const next = [...current];
      const present = next[index].present;
      // Null is the initial "not recorded" state. Once a teacher records
      // attendance, the control only toggles the two persisted states.
      next[index] = { ...next[index], present: present === null ? true : !present };
      return next;
    });
  }
  function setNote(index: number, note: string) { setCards((current) => { if (isQuickScoreCardReadOnly(current[index])) return current; const next = [...current]; next[index] = { ...next[index], note }; return next; }); }
  function bulkSet(dimension: "A" | "B" | "C", value: number | null) { setCards((current) => current.map((card) => isQuickScoreCardReadOnly(card) || (dimension === "A" && card.assessmentStatus) ? card : ({ ...card, [`score${dimension}`]: value }))); }
  return { cards, originalScores, setCards, setOriginalScores, changedCards, changedCount: changedCards.length, absentCount: cards.filter((card) => card.present === false).length, setScore, togglePresent, setNote, bulkSet };
}
