import type { SessionInfo } from "@/lib/types";
import { requestJson } from "@/lib/api-client";
import type {
  QuickScoreSaveResult,
  QuickScoreClass,
  QuickScoreSemester,
  QuickScoreStudent,
} from "./types";

export interface QuickScoreItem {
  studentId: string;
  studentName: string;
  /** Present for CHECKPOINT rows; false means historical/read-only. */
  editable?: boolean;
  scoreA: number | null;
  scoreB: number | null;
  scoreC: number | null;
  scoreD: number | null;
  present: boolean | null;
  rawScore?: number | null;
  maxScore?: number | null;
  assessmentStatus?: string | null;
  conversionRuleVersion?: string | null;
}

type QuickScoreSession = Omit<SessionInfo, "attendanceCount" | "type" | "lessonNumber" | "displayLabel" | "disabledMetrics" | "metricDescriptors">
  & Partial<Pick<SessionInfo, "type" | "lessonNumber" | "displayLabel" | "disabledMetrics" | "metricDescriptors">>
  & { attendanceCount?: number };

export interface QuickScoreSessionResponse {
  date: string;
  className?: string | null;
  session: QuickScoreSession | null;
  sessions?: QuickScoreSession[];
  scores: QuickScoreItem[];
}

export interface QuickScoreSavePayload {
  scores: Array<{
    studentId: string;
    date: string;
    scoreA?: number | null;
    scoreB?: number | null;
    scoreC?: number | null;
    note?: string;
  }>;
  sessionCode?: string;
  attendances: Array<{ studentId: string; present: boolean }>;
}

export async function loadQuickScoreReferenceData(semesterId?: string) {
  const studentQuery = new URLSearchParams({ scope: "active" });
  if (semesterId) studentQuery.set("semesterId", semesterId);
  const [students, semesters, classes] = await Promise.all([
    requestJson<QuickScoreStudent[]>(`/api/students?${studentQuery}`),
    requestJson<QuickScoreSemester[]>("/api/semesters"),
    semesterId
      ? requestJson<QuickScoreClass[]>(`/api/semesters/${encodeURIComponent(semesterId)}/classes`)
      : Promise.resolve([]),
  ]);
  return { students, semesters, classes };
}

export function loadQuickScoreSession(className: string, sessionCode: string, semesterId?: string, classId?: string) {
  const params = new URLSearchParams();
  if (classId) {
    if (semesterId) params.set("semesterId", semesterId);
    params.set("classId", classId);
  } else {
    params.set("class", className);
    if (semesterId) params.set("semesterId", semesterId);
  }
  params.set("sessionCode", sessionCode);
  return requestJson<QuickScoreSessionResponse>(`/api/quick-score?${params.toString()}`);
}

export function loadQuickScoreSessions(semesterId: string, className: string, classId?: string) {
  const params = new URLSearchParams({ semesterId });
  if (classId) params.set("classId", classId);
  else params.set("className", className);
  return requestJson<SessionInfo[]>(`/api/sessions?${params.toString()}`);
}

export function deleteQuickScoreSession(semesterId: string, sessionCode: string) {
  const params = new URLSearchParams({ code: sessionCode });
  return requestJson<{ deleted: boolean }>(
    `/api/semesters/${encodeURIComponent(semesterId)}/session?${params.toString()}`,
    { method: "DELETE" },
  );
}

export function saveQuickScores(payload: QuickScoreSavePayload) {
  return requestJson<QuickScoreSaveResult>("/api/quick-score", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
