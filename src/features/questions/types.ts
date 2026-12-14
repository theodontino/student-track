export type ResponseClassification =
  | "independent_correct"
  | "prompted_correct"
  | "prompted_wrong"
  | "independent_wrong"
  | "missing"
  | "unknown";

export type SubmissionStatus = "submitted" | "missing" | "not_assigned" | "not_collected";
export type DenominatorMode = "submitted" | "assigned";
export type QuestionVersionMode = "latest" | "all";

export interface PromptEntry {
  step?: number;
  promptText: string;
  hintType?: string;
  recordedAt?: string;
}

export interface RateMetric {
  numerator: number;
  denominator: number;
  ratio: number | null;
  display: string;
}

export interface ResponseLayersView {
  originalLayer: {
    initialAnswerText: string | null;
    initialImageAssetId: string | null;
    initialLocator: unknown;
    prompts: PromptEntry[];
    revisedAnswerText: string | null;
    revisedImageAssetId: string | null;
  };
  gradingLayer: {
    score: number | null;
    maxScore: number | null;
    outcome: "correct" | "wrong" | "partial" | "ungraded";
  };
  aiDiagnosisLayer: unknown;
  teacherLayer: {
    teacherComment: string | null;
  };
}

export interface MatrixCell extends ResponseLayersView {
  responseId: string | null;
  questionId: string;
  questionVersionId: string | null;
  questionVersionNumber: number | null;
  isOutdatedVersion: boolean;
  sessionId: string | null;
  occurredAt: string | null;
  submissionStatus: SubmissionStatus;
  assistLevel: "independent" | "prompted" | "unknown";
  outcome: "correct" | "wrong" | "partial" | "ungraded";
  classification: ResponseClassification;
  evidenceQuality: "has_explanation" | "option_only" | "image_only" | "missing_evidence";
  attemptCount: number;
}

export interface MatrixRow {
  sessionId: string | null;
  sessionCode: string | null;
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string | null;
  cells: Record<string, MatrixCell>;
}

export interface MatrixColumn {
  questionId: string;
  subject: string;
  level: string;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  stemText: string | null;
  appearancesSummary: Array<{
    materialId: string;
    materialTitle: string;
    questionNo: string;
    pageStart: number | null;
    pageEnd: number | null;
  }>;
  questionStats: {
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    independentCorrectRateBySubmitted: RateMetric;
    independentCorrectRateByAssigned: RateMetric;
    classificationCounts: Record<ResponseClassification, number>;
  };
}

export interface MatrixSummary {
  unknownCount: number;
  ungradedCount: number;
  studentCount: number;
  questionCount: number;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  classificationCounts: Record<ResponseClassification, number>;
  submissionStatusCounts: Record<SubmissionStatus, number>;
  evidenceCredibilitySummary: {
    totalSubmitted: number;
    withExplanationCount: number;
    optionOnlyCount: number;
    imageOnlyCount: number;
    missingEvidenceCount: number;
    insufficientEvidenceCount: number;
    promptedCorrectBreakdown: {
      total: number;
      withExplanationCount: number;
      optionOnlyCount: number;
      imageOnlyCount: number;
      missingEvidenceCount: number;
      insufficientEvidenceCount: number;
    };
  };
}

export interface QuestionResponseMatrixResult {
  filters: {
    classIds: string[];
    questionIds: string[];
    studentIds: string[];
    sessionIds: string[];
    classifications: ResponseClassification[];
    questionVersionMode: QuestionVersionMode;
  };
  columns: MatrixColumn[];
  rows: MatrixRow[];
  summary: MatrixSummary;
}

export interface QuestionVersionData {
  id: string;
  questionId: string;
  versionNumber: number;
  changeKind: string;
  sharedStemText: string | null;
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
  analysisStatus: "complete" | "pending_supplement";
  originalImageAssetId: string | null;
  diagramAssetIds: string[];
  createdBy: string;
  changeNote: string | null;
  createdAt: string;
}

export interface QuestionAppearanceData {
  id: string;
  materialId: string;
  materialTitle: string;
  materialPageCount?: number | null;
  sourceKind: string;
  usageScope: string;
  questionNo: string;
  sectionTitle: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  hasCrossPage: boolean;
  hasSharedStem: boolean;
}

export interface QuestionDetailResponseData extends ResponseLayersView {
  responseId: string;
  studentId: string;
  studentName: string;
  className: string | null;
  occurredAt: string;
  questionVersionId: string;
  questionVersionNumber: number;
  isOutdatedVersion: boolean;
  classification: ResponseClassification;
  submissionStatus: SubmissionStatus;
  versionComparison: {
    responseVersionId: string;
    responseVersionNumber: number;
    currentVersionId: string | null;
    currentVersionNumber: number | null;
    isOutdated: boolean;
    notice: string | null;
  };
}

export interface QuestionDetailData {
  id: string;
  subject: string;
  level: string;
  currentVersionId: string | null;
  analysisStatus: "complete" | "pending_supplement";
  currentVersion: QuestionVersionData | null;
  versions: QuestionVersionData[];
  appearances: QuestionAppearanceData[];
  responses: QuestionDetailResponseData[];
  actualUsageCount: number;
  activeShortlistCount: number;
}

export interface SeenSummaryEntry {
  studentId: string;
  studentName: string;
  seenStatus: "seen" | "no_record";
  source: "response" | "usage_record" | null;
  lastClassification: ResponseClassification | null;
  occurredAt: string | null;
  displayLabel: string;
}

export const CLASSIFICATION_META: Record<
  ResponseClassification,
  { label: string; shortLabel: string; tone: "success" | "info" | "warning" | "danger" | "neutral" }
> = {
  independent_correct: { label: "独立答对", shortLabel: "独立对", tone: "success" },
  prompted_correct: { label: "提示后答对", shortLabel: "提示对", tone: "info" },
  prompted_wrong: { label: "提示后仍错", shortLabel: "提示错", tone: "danger" },
  independent_wrong: { label: "独立答错", shortLabel: "独立错", tone: "danger" },
  missing: { label: "未交", shortLabel: "未交", tone: "warning" },
  unknown: { label: "判定未知", shortLabel: "未知", tone: "neutral" },
};

export function formatRatePercent(rate: RateMetric): string {
  if (rate.ratio === null) return "—";
  return `${Math.round(rate.ratio * 100)}%`;
}
