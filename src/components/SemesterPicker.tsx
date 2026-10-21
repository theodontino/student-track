"use client";

import { TeachingContextSelector } from "@/features/teaching-context/TeachingContextSelector";
import type { SessionPurpose } from "@/features/teaching-context/types";

interface Props {
  semesterId: string;
  onSemesterChange: (id: string) => void;
  classId?: string;
  className: string;
  onClassChange: (name: string, id?: string) => void;
  sessionCode: string;
  onSessionChange: (code: string) => void;
  showDefaultOption?: boolean;
  hideSession?: boolean;
  refreshKey?: number;
  disabled?: boolean;
  sessionPurpose?: SessionPurpose;
}

export default function SemesterPicker({ semesterId, onSemesterChange, classId = "", className, onClassChange, sessionCode, onSessionChange, hideSession = false, refreshKey = 0, disabled = false, sessionPurpose = "all" }: Props) {
  return <TeachingContextSelector compact hideSession={hideSession} refreshKey={refreshKey} disabled={disabled} sessionPurpose={sessionPurpose} value={{ semesterId, classId, className, sessionCode }} onChange={(next) => {
    if (next.semesterId !== semesterId) onSemesterChange(next.semesterId);
    if (next.className !== className || (next.classId ?? "") !== classId) onClassChange(next.className, next.classId);
    if (next.sessionCode !== sessionCode) onSessionChange(next.sessionCode);
  }} />;
}
