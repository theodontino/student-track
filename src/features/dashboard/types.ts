import type { summarizeDimensions } from "@/services/evaluation/profile-summary";

export interface ClassOverview {
  profile?: { ruleVersion: string | null; dimensions: ReturnType<typeof summarizeDimensions> } | null;
  classId: string;
  name: string;
  avgA: number;
  avgB: number;
  avgC: number;
  avgD: number;
  studentCount: number;
  lastActivityAt: string;
}

export interface ClassAlert {
  classId: string;
  className: string;
  dimension: string;
  avgScore: number;
  severity: "red" | "yellow";
}

import type { AttentionReason } from "@/lib/attention-labels";

export interface StudentAlert {
  studentId: string;
  studentName: string;
  class: string;
  dimension: string;
  score: number;
  classAvg: number;
  deviation: number;
  severity: "red" | "yellow";
  lastActivityAt: string;
}

export interface StudentRisk {
  studentId: string;
  studentName: string;
  className: string;
  level: "attention" | "warning";
  signals: Array<{
    type: "early-relative-performance" | "sustained-decline" | "persistent-below-average" | "qualitative-feedback";
    label: string;
    evidence: string;
  }>;
  qualitativeReasons: AttentionReason[];
  lastActivityAt: string;
}

export interface AttendanceReminder {
  studentId: string;
  studentName: string;
  className: string;
  absenceCount: number;
  level: "attention" | "warning";
}

export interface DashboardData {
  semester: { id: string; name: string; startDate: string; endDate: string } | null;
  classProfiles?: Pick<ClassOverview, "classId" | "name" | "profile">[];
  classOverview: ClassOverview[];
  classAlerts: ClassAlert[];
  studentAlerts: StudentAlert[];
  studentRisks: StudentRisk[];
  attendanceReminders: AttendanceReminder[];
  totalStudents: number;
  redCount: number;
  yellowCount: number;
  warningCount: number;
  attentionCount: number;
}
