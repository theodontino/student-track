import type { listConfirmedSchoolFacts } from "@/services/evaluation/confirmed-evidence";
import type { queryStudentElementPointsSummary, StudentCreditSummary } from "@/services/evaluation/formal-ledger-service";
import type { ProfileResearch, ProfileSummary } from "@/services/evaluation/profile-summary";
import type { StudentSemesterSummary } from "@/services/student-semester-summary-service";
import type { MetricDimension, SessionType } from "@/lib/session-semantics";

export interface StudentSessionInfo {
  id?: string;
  date: string;
  code: string;
  semesterNumber: number;
  type?: SessionType;
  lessonNumber?: number | null;
  displayLabel?: string | null;
  disabledMetrics?: string | readonly MetricDimension[];
  metricDescriptors?: string | Partial<Record<MetricDimension, string>>;
}

export interface StudentListItem {
  profile?: ProfileSummary | null;
  id: string;
  name: string;
  class: string;
  classCode: string;
  classId?: string | null;
  studentId: string;
  gender: string;
  rosterStatus: "ACTIVE" | "INACTIVE" | null;
  statusEffectiveAt: string | null;
  labels: { id: string; name: string }[];
  scores?: { scoreA: number | null; scoreB: number | null; scoreC: number | null; scoreD: number | null } | null;
  semesterSummary?: StudentSemesterSummary | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentFormState {
  name: string;
  classCode: string;
  studentId: string;
  gender: string;
  labelNames: string[];
}

export interface StudentImportResult {
  success?: boolean;
  mode?: "analyze" | "preview" | "committed";
  semesterId?: string;
  fingerprint?: string;
  previewStateFingerprint?: string;
  previewRowsFingerprint?: string;
  selectionKey?: string;
  blocked?: boolean;
  changes?: Array<Record<string, unknown>>;
  rowCount?: number;
  total?: number;
  studentsCreated?: number;
  enrollmentsUpdated?: number;
  classesTouched?: number;
  profilesUpdated?: number;
  duplicate?: boolean;
  successCount?: number;
  errorCount?: number;
  errors?: string[];
  error?: string;
  detectedColumns?: Record<string, string>;
  subjects?: string[];
  teachers?: string[];
  classes?: StudentImportClassGroup[];
  defaultSelectedClassCodes?: string[];
}

export interface StudentImportClassGroup {
  classCode: string;
  className: string;
  subject: string;
  teacher: string;
  rowCount: number;
  searchText: string;
}

export interface StudentEvent {
  id: string;
  session: StudentSessionInfo;
  type: string;
  description: string;
  rawText: string;
}

export interface StudentCommunication {
  id: string;
  session: Pick<StudentSessionInfo, "id" | "date" | "code"> & Partial<Pick<StudentSessionInfo, "type" | "lessonNumber" | "displayLabel">>;
  target: string;
  summary: string;
}

export interface StudentAttendance {
  id: string;
  present: boolean;
  session: StudentSessionInfo;
}

export interface StudentSessionMetric {
  id: string;
  date: string;
  scoreA: number | null;
  scoreB: number | null;
  scoreC: number | null;
  scoreD: number | null;
  rawScore?: number | null;
  maxScore?: number | null;
  assessmentStatus?: "RECORDED" | "NOT_COLLECTED" | "ABSENT" | null;
  conversionRuleVersion?: string | null;
  session?: StudentSessionInfo;
}

export type StudentResearch = {
  profile: ProfileResearch | null;
  school: Awaited<ReturnType<typeof listConfirmedSchoolFacts>> | null;
  element: Awaited<ReturnType<typeof queryStudentElementPointsSummary>> | null;
  credit: StudentCreditSummary | null;
};

export interface StudentDetail extends StudentListItem {
  research?: StudentResearch | null;
  sessionMetrics: StudentSessionMetric[];
  events: StudentEvent[];
  communications: StudentCommunication[];
  attendances: StudentAttendance[];
  semesterSummary: StudentSemesterSummary | null;
  _pagination?: { eventHasMore: boolean; commHasMore: boolean };
}

export type StudentDetailPanel = "events" | "communications" | "attendance";

export function studentDetailPanelTitle(panel: StudentDetailPanel) {
  if (panel === "events") return "关键事件";
  if (panel === "communications") return "家校沟通";
  return "考勤记录";
}

export function studentEventTone(type: string) {
  if (type === "测验成绩") return "success" as const;
  if (type === "心理状态") return "warning" as const;
  if (type === "家校沟通") return "warning" as const;
  return "info" as const;
}
