import { z } from "zod";
import {
  PaperReceiptStatusSchema,
} from "@/lib/contracts/paper-intake";
import {
  AnnotationSourceSchema,
  AssistLevelSchema,
  OutcomeSchema,
  PromptEntrySchema,
  QuestionAnalysisStatusSchema,
  QuestionChangeKindSchema,
  RegionRectSchema,
  MatrixClassificationSchema,
  ResponseClassificationSchema,
  SourceKindSchema,
  SubmissionStatusSchema,
} from "@/lib/contracts/question-bank";
import {
  ProfileCounterExampleSchema,
  ProfileMemoryTierSchema,
  ProfileUnverifiedJudgmentSchema,
} from "@/lib/contracts/student-profile-analytics";
import {
  FixedReportFiltersSchema,
  FixedReportKindSchema,
  ReportDenominatorModeSchema,
  ReportExportFormatSchema,
  SavedReportKindSchema,
  SavedViewModeSchema,
} from "@/lib/contracts/fixed-reports";

const id = z.string().trim().min(1).max(200);
const base64Text = z.string().trim().min(1).max(40_000_000);
const selectionId = z.string().trim().regex(/^sel_[A-Za-z0-9]{6,16}$/);

const captureOverridesSchema = z.object({
  targetQuestionId: id.optional(),
  subject: z.string().trim().min(1).max(80).optional(),
  level: z.string().trim().min(1).max(40).optional(),
  sectionTitle: z.string().trim().max(200).optional(),
  maxScore: z.number().finite().nonnegative().optional(),
  sharedStemText: z.string().max(10000).nullable().optional(),
  stemText: z.string().max(10000).optional(),
  options: z.array(z.string().max(2000)).max(20).optional(),
  answerText: z.string().max(10000).nullable().optional(),
  analysisText: z.string().max(20000).nullable().optional(),
  diagramAssetIds: z.array(id).max(20).optional(),
}).strict();

const responseRecordInputSchema = z.object({
  idempotencyKey: id,
  questionId: id,
  questionVersionId: id.nullable().optional(),
  sourceAppearanceId: id.nullable().optional(),
  studentId: id,
  semesterId: id.nullable().optional(),
  classId: id.nullable().optional(),
  sessionId: id.nullable().optional(),
  occurredAt: z.string().trim().min(1).max(64),
  submissionStatus: SubmissionStatusSchema,
  assistLevel: AssistLevelSchema.optional(),
  outcome: OutcomeSchema.optional(),
  initialAnswerText: z.string().max(10000).nullable().optional(),
  initialImageAssetId: id.nullable().optional(),
  initialImageBase64: base64Text.optional(),
  initialImageMimeType: z.string().trim().min(1).max(120).optional(),
  initialLocator: z.unknown().optional(),
  prompts: z.array(PromptEntrySchema).max(20).optional(),
  revisedAnswerText: z.string().max(10000).nullable().optional(),
  revisedImageAssetId: id.nullable().optional(),
  revisedImageBase64: base64Text.optional(),
  revisedImageMimeType: z.string().trim().min(1).max(120).optional(),
  score: z.number().finite().nullable().optional(),
  maxScore: z.number().finite().nonnegative().nullable().optional(),
  aiDiagnosis: z.unknown().optional(),
  teacherComment: z.string().max(10000).nullable().optional(),
}).strict();

const matrixFiltersSchema = z.object({
  semesterId: id.optional(),
  classIds: z.array(id).max(50).optional(),
  questionIds: z.array(id).max(200).optional(),
  studentIds: z.array(id).max(200).optional(),
  sessionIds: z.array(id).max(50).optional(),
  classifications: z.array(MatrixClassificationSchema).max(10).optional(),
  questionVersionMode: z.enum(["latest", "all"]).optional(),
}).strict();

export const IngestSourceMaterialOpSchema = z.object({
  operation: z.literal("ingest_source_material"),
  title: z.string().trim().min(1).max(300),
  sourceKind: SourceKindSchema.optional(),
  mimeType: z.string().trim().min(1).max(200),
  contentBase64: base64Text,
  pageImagesBase64: z.array(base64Text).max(100).optional(),
  originNote: z.string().trim().max(1000).optional(),
  usageScope: z.string().trim().min(1).max(120).optional(),
});

export const CaptureQuestionOpSchema = z.object({
  operation: z.literal("capture_question"),
  materialId: id,
  questionNo: z.string().trim().min(1).max(80).optional(),
  region: RegionRectSchema.optional(),
  regions: z.array(RegionRectSchema).min(1).max(20).optional(),
  forceManualRegion: z.boolean().optional(),
  targetQuestionId: id.optional(),
  subject: z.string().trim().min(1).max(80).optional(),
  level: z.string().trim().min(1).max(40).optional(),
  sectionTitle: z.string().trim().max(200).optional(),
  maxScore: z.number().finite().nonnegative().optional(),
  sharedStemOverride: z.string().max(10000).nullable().optional(),
  stemOverride: z.string().max(10000).optional(),
  optionsOverride: z.array(z.string().max(2000)).max(20).optional(),
  answerOverride: z.string().max(10000).nullable().optional(),
  analysisOverride: z.string().max(20000).nullable().optional(),
  diagramAssetIds: z.array(id).max(20).optional(),
  createdBy: z.literal("agent").optional(),
});

export const ConfirmCaptureRegionOpSchema = z.object({
  operation: z.literal("confirm_capture_region"),
  draftId: id,
  regions: z.array(RegionRectSchema).min(1).max(20),
  questionNo: z.string().trim().min(1).max(80).optional(),
  overrides: captureOverridesSchema.optional(),
  createdBy: z.literal("agent").optional(),
});

export const ReviseQuestionVersionOpSchema = z.object({
  operation: z.literal("revise_question_version"),
  expectedVersionId: id,
  questionId: id,
  changeKind: QuestionChangeKindSchema.exclude(["initial_capture"]),
  stemText: z.string().min(1).max(10000).optional(),
  sharedStemText: z.string().max(10000).nullable().optional(),
  options: z.array(z.string().max(2000)).max(20).optional(),
  answerText: z.string().max(10000).nullable().optional(),
  analysisText: z.string().max(20000).nullable().optional(),
  analysisStatus: QuestionAnalysisStatusSchema.optional(),
  originalImageAssetId: id.nullable().optional(),
  diagramAssetIds: z.array(id).max(20).optional(),
  changeNote: z.string().max(1000).nullable().optional(),
  createdBy: z.literal("agent").optional(),
});

export const RecordQuestionResponsesOpSchema = z.object({
  operation: z.literal("record_question_responses"),
  items: z.array(responseRecordInputSchema).min(1).max(200),
});

export const QueryQuestionsOpSchema = z.object({
  operation: z.literal("query_questions"),
  questionId: id.optional(),
  classId: id.optional(),
  classIds: z.array(id).max(50).optional(),
  studentId: id.optional(),
  studentIds: z.array(id).max(200).optional(),
  sessionId: id.optional(),
  sessionIds: z.array(id).max(50).optional(),
  classification: ResponseClassificationSchema.optional(),
  classifications: z.array(ResponseClassificationSchema).max(10).optional(),
  hasPromptedCorrect: z.boolean().optional(),
  dateFrom: z.string().trim().min(1).max(64).optional(),
  dateTo: z.string().trim().min(1).max(64).optional(),
  subject: z.string().trim().min(1).max(80).optional(),
  level: z.string().trim().min(1).max(40).optional(),
  searchText: z.string().trim().min(1).max(300).optional(),
  excludeUsedForStudentIds: z.array(id).max(200).optional(),
  excludeSessionIds: z.array(id).max(50).optional(),
  materialIds: z.array(id).max(50).optional(),
  requiredTags: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  excludedKnowledgeTags: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  requireVerifiedPrerequisites: z.boolean().optional(),
  verificationMode: z.enum(["any_active", "teacher_only"]).optional(),
  targetCount: z.number().int().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(10000).optional(),
  detailLevel: z.enum(["L0", "L1", "L2", "L3"]).optional(),
  includeResponses: z.boolean().optional(),
  includeAnswerAnalysis: z.boolean().optional(),
  includeVersionHistory: z.boolean().optional(),
});

export const GetQuestionDetailOpSchema = z.object({
  operation: z.literal("get_question_detail"),
  questionId: id,
  detailLevel: z.enum(["L0", "L1", "L2", "L3"]).optional(),
  includeResponses: z.boolean().optional(),
  includeAnswerAnalysis: z.boolean().optional(),
  includeVersionHistory: z.boolean().optional(),
});

export const ShortlistQuestionOpSchema = z.object({
  operation: z.literal("shortlist_question"),
  targetSessionId: id,
  questionId: id,
  pinnedVersionId: id.nullable().optional(),
  selectionReason: z.string().trim().max(2000).nullable().optional(),
  selectionSourceRef: z.string().trim().max(200).nullable().optional(),
  studentIds: z.array(id).max(200).optional(),
});

export const GetSessionShortlistOpSchema = z.object({
  operation: z.literal("get_session_shortlist"),
  targetSessionId: id,
});

export const RemoveShortlistItemOpSchema = z.object({
  operation: z.literal("remove_shortlist_item"),
  targetSessionId: id,
  questionId: id,
});

export const ReorderShortlistOpSchema = z.object({
  operation: z.literal("reorder_shortlist"),
  targetSessionId: id,
  orderedQuestionIds: z.array(id).max(200),
});

export const ReplaceShortlistItemOpSchema = z.object({
  operation: z.literal("replace_shortlist_item"),
  targetSessionId: id,
  removeQuestionId: id,
  newQuestionId: id,
  pinnedVersionId: id.nullable().optional(),
  selectionReason: z.string().trim().max(2000).nullable().optional(),
  selectionSourceRef: z.string().trim().max(200).nullable().optional(),
});

export const AnnotateQuestionOpSchema = z.object({
  operation: z.literal("annotate_question"),
  questionId: id,
  questionVersionId: id.nullable().optional(),
  dimension: z.string().trim().min(1).max(120),
  tag: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  evidence: z.string().trim().max(2000).nullable().optional(),
  targetPart: z.string().trim().max(200).nullable().optional(),
  source: z.literal("ai").optional(),
  supersedesId: id.nullable().optional(),
});

export const BatchAnnotateQuestionsOpSchema = z.object({
  operation: z.literal("batch_annotate_questions"),
  items: z.array(z.object({
    questionId: id,
    questionVersionId: id.nullable().optional(),
    dimension: z.string().trim().min(1).max(120),
    tag: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    evidence: z.string().trim().max(2000).nullable().optional(),
    targetPart: z.string().trim().max(200).nullable().optional(),
    source: z.literal("ai").optional(),
  }).strict()).min(1).max(200),
});

export const ListQuestionAnnotationsOpSchema = z.object({
  operation: z.literal("list_question_annotations"),
  questionId: id,
  dimension: z.string().trim().min(1).max(120).optional(),
  source: AnnotationSourceSchema.optional(),
  activeOnly: z.boolean().optional(),
});

export const GetQuestionMatrixOpSchema = z.object({
  operation: z.literal("get_question_matrix"),
  semesterId: id.optional(),
  classIds: z.array(id).max(50).optional(),
  questionIds: z.array(id).max(200).optional(),
  studentIds: z.array(id).max(200).optional(),
  sessionIds: z.array(id).max(50).optional(),
  classifications: z.array(MatrixClassificationSchema).max(10).optional(),
  questionVersionMode: z.enum(["latest", "all"]).optional(),
});

export const CreateReportSelectionOpSchema = z.object({
  operation: z.literal("create_report_selection"),
  reportKind: z.string().trim().min(1).max(80).optional(),
  filters: matrixFiltersSchema.optional(),
  selectedStudentIds: z.array(id).max(200).optional(),
  selectedQuestionIds: z.array(id).max(200).optional(),
  denominatorMode: z.enum(["submitted", "assigned"]).optional(),
}).strict();

export const ResolveReportSelectionOpSchema = z.object({
  operation: z.literal("resolve_report_selection"),
  selectionId,
}).strict();

export const FindDuplicateQuestionsOpSchema = z.object({
  operation: z.literal("find_duplicate_questions"),
  questionId: id.optional(),
  materialId: id.optional(),
  minSimilarity: z.number().finite().min(0).max(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const ResolveDuplicateQuestionOpSchema = z.object({
  operation: z.literal("resolve_duplicate_question"),
  keepQuestionId: id,
  mergeQuestionId: id,
  decision: z.enum(["link_as_adaptation", "keep_separate"]),
  teacherConfirmed: z.literal(true),
  note: z.string().trim().max(2000).nullable().optional(),
});

export const CreateAdaptedQuestionOpSchema = z.object({
  operation: z.literal("create_adapted_question"),
  parentQuestionId: id,
  stemText: z.string().trim().min(1).max(10000),
  sharedStemText: z.string().max(10000).nullable().optional(),
  options: z.array(z.string().max(2000)).max(20).optional(),
  answerText: z.string().max(10000).nullable().optional(),
  analysisText: z.string().max(20000).nullable().optional(),
  changeNote: z.string().trim().max(1000).nullable().optional(),
  level: z.string().trim().min(1).max(40).optional(),
});

export const GetQuestionLineageOpSchema = z.object({
  operation: z.literal("get_question_lineage"),
  questionId: id,
});

export const BatchEditAnnotationsOpSchema = z.object({
  operation: z.literal("batch_edit_annotations"),
  questionIds: z.array(id).min(1).max(200),
  questionVersionId: id.nullable().optional(),
  addAnnotations: z.array(z.object({
    dimension: z.string().trim().min(1).max(120),
    tag: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    evidence: z.string().trim().max(2000).nullable().optional(),
    targetPart: z.string().trim().max(200).nullable().optional(),
    questionVersionId: id.nullable().optional(),
  }).strict()).max(50).optional(),
  deactivateTags: z.array(z.object({
    dimension: z.string().trim().min(1).max(120).optional(),
    tag: z.string().trim().max(200).min(1),
  }).strict()).max(50).optional(),
  source: z.literal("ai").optional(),
});

const pageNumber = z.number().int().positive().max(500);

const agentPaperReceiptSchema = z.object({
  studentId: id.nullable().optional(),
  claimedName: z.string().trim().min(1).max(120).nullable().optional(),
  status: PaperReceiptStatusSchema,
  fileBase64: base64Text.optional(),
  fileMimeType: z.string().trim().min(1).max(120).optional(),
  fileAssetId: id.nullable().optional(),
  expectedPages: pageNumber.nullable().optional(),
  receivedPages: z.array(pageNumber).max(500).optional(),
  missingPages: z.array(pageNumber).max(500).optional(),
  issueNote: z.string().trim().max(1000).nullable().optional(),
}).strict();

const agentArchiveResponseItemSchema = z.object({
  questionNo: z.string().trim().min(1).max(60).optional(),
  questionId: id.optional(),
  submissionStatus: SubmissionStatusSchema,
  assistLevel: AssistLevelSchema.optional(),
  outcome: OutcomeSchema.optional(),
  initialAnswerText: z.string().max(10_000).nullable().optional(),
  revisedAnswerText: z.string().max(10_000).nullable().optional(),
  prompts: z.array(PromptEntrySchema).max(20).optional(),
  score: z.number().finite().nullable().optional(),
  maxScore: z.number().finite().nonnegative().nullable().optional(),
  teacherComment: z.string().max(10_000).nullable().optional(),
  initialImageAssetId: id.nullable().optional(),
}).strict();

export const CreatePaperIntakeBatchOpSchema = z.object({
  operation: z.literal("create_paper_intake_batch"),
  idempotencyKey: id,
  title: z.string().trim().min(1).max(200),
  sourceMaterialId: id,
  classId: id.nullable().optional(),
  sessionId: id.nullable().optional(),
  expectedPages: pageNumber.nullable().optional(),
  receipts: z.array(agentPaperReceiptSchema).max(500).optional(),
  createdBy: z.literal("agent").optional(),
});

export const GetPaperIntakeLedgerOpSchema = z.object({
  operation: z.literal("get_paper_intake_ledger"),
  batchId: id,
});

export const SplitPaperIntakeBatchOpSchema = z.object({
  operation: z.literal("split_paper_intake_batch"),
  batchId: id,
  subject: z.string().trim().min(1).max(60).optional(),
  level: z.string().trim().min(1).max(60).optional(),
  createdBy: z.literal("agent").optional(),
  maxScoreByQuestionNo: z.record(z.string(), z.number().finite().nonnegative()).optional(),
});

export const ArchiveBatchResponsesOpSchema = z.object({
  operation: z.literal("archive_batch_responses"),
  batchId: id,
  occurredAt: z.string().trim().min(1).max(64).optional(),
  sessionId: id.nullable().optional(),
  items: z.array(z.object({
    studentId: id,
    receiptId: id.optional(),
    responses: z.array(agentArchiveResponseItemSchema).min(1).max(200),
  }).strict()).min(1).max(200),
});

export const GetStudentProfileAnalyticsOpSchema = z.object({
  operation: z.literal("get_student_profile_analytics"),
  mode: z.enum(["profile", "class_comparison", "comparability"]).optional(),
  studentId: id.optional(),
  semesterId: id.optional(),
  sessionIds: z.array(id).max(200).optional(),
  materialIds: z.array(id).max(100).optional(),
  dateFrom: z.string().trim().min(1).max(64).optional(),
  dateTo: z.string().trim().min(1).max(64).optional(),
  includeComparability: z.boolean().optional(),
  semesterKey: z.string().trim().min(1).max(120).optional(),
  memoryTier: ProfileMemoryTierSchema.optional(),
  classIds: z.array(id).max(200).optional(),
  questionIds: z.array(id).max(500).optional(),
  materialId: id.optional(),
  materialAId: id.optional(),
  materialBId: id.optional(),
  sessionAId: id.optional(),
  sessionBId: id.optional(),
  questionIdsA: z.array(id).max(500).optional(),
  questionIdsB: z.array(id).max(500).optional(),
}).strict();

export const UpsertStudentProfileMemoryOpSchema = z.object({
  operation: z.literal("upsert_student_profile_memory"),
  action: z.literal("upsert_memory").optional(),
  studentId: id,
  semesterKey: z.string().trim().min(1).max(120).optional(),
  semesterId: id.nullable().optional(),
  memoryTier: ProfileMemoryTierSchema.optional(),
  schoolProgress: z.string().trim().max(2000).nullable().optional(),
  currentDifficulties: z.array(z.string().trim().min(1).max(1000)).max(50).optional(),
  counterExamples: z.array(ProfileCounterExampleSchema).max(50).optional(),
  unverifiedJudgments: z.array(ProfileUnverifiedJudgmentSchema).max(50).optional(),
  updatedNote: z.string().trim().max(4000).nullable().optional(),
}).strict();

export const GetFixedReportOpSchema = z.object({
  operation: z.literal("get_fixed_report"),
  reportKind: FixedReportKindSchema,
  format: ReportExportFormatSchema.optional(),
  viewId: id.optional(),
  filters: FixedReportFiltersSchema.optional(),
  semesterId: id.optional(),
  classIds: z.array(id).max(200).optional(),
  studentIds: z.array(id).max(500).optional(),
  questionIds: z.array(id).max(500).optional(),
  sessionIds: z.array(id).max(200).optional(),
  dateFrom: z.string().trim().min(4).max(32).optional(),
  dateTo: z.string().trim().min(4).max(32).optional(),
  denominatorMode: ReportDenominatorModeSchema.optional(),
}).strict();

export const ManageSavedReportViewOpSchema = z.object({
  operation: z.literal("manage_saved_report_view"),
  action: z.enum(["list", "create", "resolve"]),
  reportKind: SavedReportKindSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  viewMode: SavedViewModeSchema.optional(),
  filters: FixedReportFiltersSchema.optional(),
  denominatorMode: ReportDenominatorModeSchema.optional(),
  selectionSnapshotId: id.nullable().optional(),
  viewId: id.optional(),
  createdBy: z.literal("agent").optional(),
}).strict();

export const questionBankAgentOpSchemas = [
  IngestSourceMaterialOpSchema,
  CaptureQuestionOpSchema,
  ConfirmCaptureRegionOpSchema,
  ReviseQuestionVersionOpSchema,
  AnnotateQuestionOpSchema,
  BatchAnnotateQuestionsOpSchema,
  ListQuestionAnnotationsOpSchema,
  RecordQuestionResponsesOpSchema,
  QueryQuestionsOpSchema,
  GetQuestionDetailOpSchema,
  ShortlistQuestionOpSchema,
  GetSessionShortlistOpSchema,
  RemoveShortlistItemOpSchema,
  ReorderShortlistOpSchema,
  ReplaceShortlistItemOpSchema,
  GetQuestionMatrixOpSchema,
  CreateReportSelectionOpSchema,
  ResolveReportSelectionOpSchema,
  FindDuplicateQuestionsOpSchema,
  ResolveDuplicateQuestionOpSchema,
  CreateAdaptedQuestionOpSchema,
  GetQuestionLineageOpSchema,
  BatchEditAnnotationsOpSchema,
  CreatePaperIntakeBatchOpSchema,
  GetPaperIntakeLedgerOpSchema,
  SplitPaperIntakeBatchOpSchema,
  ArchiveBatchResponsesOpSchema,
  GetStudentProfileAnalyticsOpSchema,
  UpsertStudentProfileMemoryOpSchema,
  GetFixedReportOpSchema,
  ManageSavedReportViewOpSchema,
] as const;
