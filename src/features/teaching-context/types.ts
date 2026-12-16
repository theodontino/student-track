import type { MetricDimension, SessionType } from "@/lib/session-semantics";

export interface TeachingContext { semesterId: string; className: string; classId?: string; sessionCode: string; }
export interface SemesterSummary { id: string; name: string; startDate?: string; endDate?: string; sessionCount?: number; }

export type SessionPurpose = "all" | "classroom";
export interface SessionSummary {
  classId?: string | null;
  id?: string;
  code: string;
  date: string;
  semesterNumber: number;
  type?: SessionType;
  lessonNumber?: number | null;
  displayLabel?: string | null;
  disabledMetrics?: string | readonly MetricDimension[];
  metricDescriptors?: string | Partial<Record<MetricDimension, string>>;
  class?: string | null;
  attendanceCount?: number;
}
export interface StudentSummary { id: string; name: string; class: string; }
export interface ClassSummary {
  id: string;
  code: string;
  name: string | null;
  semesterId: string;
  activeStudentCount?: number;
  inactiveStudentCount?: number;
  sessionCount?: number;
}
