import { z } from "zod";
import {
  AssistLevelSchema,
  OutcomeSchema,
  QuestionUsageKindSchema,
  ResponseClassificationSchema,
  SubmissionStatusSchema,
} from "@/lib/contracts/question-bank";

const nonEmptyId = z.string().trim().min(1).max(200);
const dateString = z.string().trim().min(4).max(32);

export const FixedReportKindSchema = z.enum([
  "student_longitudinal",
  "class_capability_comparison",
  "observation_coverage",
  "question_usage_history",
]);
export type FixedReportKind = z.infer<typeof FixedReportKindSchema>;

export const SavedReportKindSchema = z.enum([
  "question_matrix",
  "student_longitudinal",
  "class_capability_comparison",
  "observation_coverage",
  "question_usage_history",
]);
export type SavedReportKind = z.infer<typeof SavedReportKindSchema>;

export const SavedViewModeSchema = z.enum(["live", "snapshot"]);
export type SavedViewMode = z.infer<typeof SavedViewModeSchema>;

export const ReportDenominatorModeSchema = z.enum(["submitted", "assigned"]);
export type ReportDenominatorMode = z.infer<typeof ReportDenominatorModeSchema>;

export const ReportExportFormatSchema = z.enum(["csv", "markdown", "json"]);
export type ReportExportFormat = z.infer<typeof ReportExportFormatSchema>;

export const FixedReportFiltersSchema = z.object({
  semesterId: nonEmptyId.optional(),
  classIds: z.array(nonEmptyId).max(200).optional(),
  studentIds: z.array(nonEmptyId).max(500).optional(),
  questionIds: z.array(nonEmptyId).max(500).optional(),
  sessionIds: z.array(nonEmptyId).max(200).optional(),
  dateFrom: dateString.optional(),
  dateTo: dateString.optional(),
  denominatorMode: ReportDenominatorModeSchema.optional(),
}).strict();
export type FixedReportFilters = z.infer<typeof FixedReportFiltersSchema>;

export const CreateSavedReportViewInputSchema = z.object({
  name: z.string().trim().min(1, "视图名称不能为空").max(120),
  reportKind: SavedReportKindSchema,
  viewMode: SavedViewModeSchema,
  filters: FixedReportFiltersSchema.optional(),
  denominatorMode: ReportDenominatorModeSchema.optional(),
  selectionSnapshotId: nonEmptyId.nullable().optional(),
  createdBy: z.enum(["teacher", "agent"]).optional(),
}).strict();
export type CreateSavedReportViewInput = z.infer<typeof CreateSavedReportViewInputSchema>;

export const ExportStampedReportInputSchema = z.object({
  reportKind: SavedReportKindSchema,
  format: ReportExportFormatSchema,
  filters: FixedReportFiltersSchema.optional(),
  viewId: nonEmptyId.optional(),
}).strict();
export type ExportStampedReportInput = z.infer<typeof ExportStampedReportInputSchema>;

export const ReportStampDtoSchema = z.object({
  reportKind: SavedReportKindSchema,
  title: z.string(),
  scopeDescription: z.string(),
  timeRange: z.object({
    dateFrom: z.string().nullable(),
    dateTo: z.string().nullable(),
  }),
  sampleSize: z.object({
    students: z.number().int().nonnegative(),
    questions: z.number().int().nonnegative(),
    records: z.number().int().nonnegative(),
  }),
  denominatorMode: ReportDenominatorModeSchema,
  denominatorFormula: z.string(),
  missingSummary: z.object({
    missingCount: z.number().int().nonnegative(),
    ungradedCount: z.number().int().nonnegative(),
    unknownPromptCount: z.number().int().nonnegative(),
    notCollectedCount: z.number().int().nonnegative(),
  }),
  dataFingerprint: z.string(),
  generatedAt: z.string(),
  viewMode: SavedViewModeSchema,
  snapshotTakenAt: z.string().nullable(),
});
export type ReportStampDto = z.infer<typeof ReportStampDtoSchema>;

export interface ReportRateMetric {
  numerator: number;
  denominator: number;
  ratio: number | null;
  display: string;
}

export interface StudentLongitudinalPoint {
  responseId: string;
  occurredAt: string;
  sessionId: string | null;
  sessionCode: string | null;
  classId: string | null;
  className: string | null;
  questionId: string;
  questionNo: string | null;
  classification: z.infer<typeof ResponseClassificationSchema>;
  submissionStatus: z.infer<typeof SubmissionStatusSchema>;
  assistLevel: z.infer<typeof AssistLevelSchema>;
  outcome: z.infer<typeof OutcomeSchema>;
  attemptCount: number;
  originalAnswerPreview: string | null;
}

export interface StudentLongitudinalRow {
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string | null;
  assignedCount: number;
  submittedCount: number;
  notAssignedCount: number;
  independentCorrectCount: number;
  promptedCorrectCount: number;
  promptedWrongCount: number;
  independentWrongCount: number;
  missingCount: number;
  ungradedCount: number;
  unknownAssistCount: number;
  independentCorrectRateBySubmitted: ReportRateMetric;
  independentCorrectRateByAssigned: ReportRateMetric;
  points: StudentLongitudinalPoint[];
}

export interface StudentLongitudinalReport {
  reportKind: "student_longitudinal";
  filters: NormalizedFixedReportFilters;
  students: StudentLongitudinalRow[];
  summary: {
    studentCount: number;
    recordCount: number;
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    independentCorrectRateBySubmitted: ReportRateMetric;
    independentCorrectRateByAssigned: ReportRateMetric;
  };
  dataFingerprint: string;
  stamp: ReportStampDto;
}

export interface CapabilityBucketMetric {
  dimension: string;
  tag: string;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  promptedCorrectCount: number;
  missingCount: number;
  ungradedCount: number;
  unknownAssistCount: number;
  independentCorrectRateBySubmitted: ReportRateMetric;
  independentCorrectRateByAssigned: ReportRateMetric;
}

export interface ClassCapabilityRow {
  classId: string | null;
  classCode: string | null;
  className: string;
  studentCount: number;
  questionCount: number;
  questionIds: string[];
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  promptedCorrectCount: number;
  promptedWrongCount: number;
  independentWrongCount: number;
  missingCount: number;
  ungradedCount: number;
  unknownAssistCount: number;
  independentCorrectRateBySubmitted: ReportRateMetric;
  independentCorrectRateByAssigned: ReportRateMetric;
  dimensionBuckets: CapabilityBucketMetric[];
}

export interface ClassCapabilityComparisonReport {
  reportKind: "class_capability_comparison";
  filters: NormalizedFixedReportFilters;
  classes: ClassCapabilityRow[];
  capabilityDimensions: Array<{
    dimension: string;
    tag: string;
    classBreakdown: Array<CapabilityBucketMetric & { classId: string | null; className: string }>;
  }>;
  sharedQuestionIds: string[];
  allClassesShareExactQuestionSet: boolean;
  comparabilityNotice: string;
  dataFingerprint: string;
  stamp: ReportStampDto;
}

export interface ObservationCoverageStudentRow {
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string | null;
  observationCount: number;
  classroomEventCount: number;
  cardEventCount: number;
  totalTouchCount: number;
  isObserved: boolean;
  lastObservedAt: string | null;
}

export interface ObservationCoverageReport {
  reportKind: "observation_coverage";
  filters: NormalizedFixedReportFilters;
  students: ObservationCoverageStudentRow[];
  observedStudentCount: number;
  unobservedStudentCount: number;
  totalStudents: number;
  coverageRate: ReportRateMetric;
  unobservedStudents: Array<{
    studentId: string;
    studentName: string;
    studentCode: string;
    classId: string | null;
    className: string | null;
  }>;
  dataFingerprint: string;
  stamp: ReportStampDto;
}

export interface QuestionUsageHistoryRow {
  questionId: string;
  subject: string;
  level: string;
  stemText: string | null;
  actualUsageCount: number;
  usageRecords: Array<{
    id: string;
    sessionId: string | null;
    sessionCode: string | null;
    usageKind: z.infer<typeof QuestionUsageKindSchema>;
    occurredAt: string;
    questionVersionId: string | null;
  }>;
  shortlistCount: number;
  shortlistSessions: Array<{
    targetSessionId: string;
    sessionCode: string;
    selectionSourceRef: string | null;
  }>;
  responseStudentCount: number;
  seenStudents: Array<{
    studentId: string;
    studentName: string;
    studentCode: string;
    latestOccurredAt: string;
    latestClassification: z.infer<typeof ResponseClassificationSchema>;
  }>;
  seenSessions: Array<{
    sessionId: string;
    sessionCode: string | null;
    source: "usage_record" | "response";
  }>;
  usageHistoryStatus: "recorded" | "unknown_no_records";
  usageHistoryLabel: "已查到记录" | "未查到记录";
}

export interface QuestionUsageHistoryReport {
  reportKind: "question_usage_history";
  filters: NormalizedFixedReportFilters;
  questions: QuestionUsageHistoryRow[];
  summary: {
    questionCount: number;
    recordedQuestionCount: number;
    unknownNoRecordsCount: number;
    totalActualUsageRecords: number;
    totalShortlistedItems: number;
  };
  dataFingerprint: string;
  stamp: ReportStampDto;
}

export interface NormalizedFixedReportFilters {
  semesterId?: string;
  classIds: string[];
  studentIds: string[];
  questionIds: string[];
  sessionIds: string[];
  dateFrom?: string;
  dateTo?: string;
  denominatorMode: ReportDenominatorMode;
}

export interface SavedReportViewDto {
  id: string;
  name: string;
  reportKind: SavedReportKind;
  viewMode: SavedViewMode;
  filters: NormalizedFixedReportFilters;
  denominatorMode: ReportDenominatorMode;
  selectionSnapshotId: string | null;
  dataFingerprint: string | null;
  snapshotTakenAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
