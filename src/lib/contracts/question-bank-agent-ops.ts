import { z } from "zod";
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
});

export const GetQuestionDetailOpSchema = z.object({
  operation: z.literal("get_question_detail"),
  questionId: id,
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
  dimension: z.string().trim().min(1).max(120),
  tag: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  evidence: z.string().trim().max(2000).nullable().optional(),
  targetPart: z.string().trim().max(200).nullable().optional(),
  source: AnnotationSourceSchema,
  supersedesId: id.nullable().optional(),
});

export const BatchAnnotateQuestionsOpSchema = z.object({
  operation: z.literal("batch_annotate_questions"),
  items: z.array(z.object({
    questionId: id,
    dimension: z.string().trim().min(1).max(120),
    tag: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    evidence: z.string().trim().max(2000).nullable().optional(),
    targetPart: z.string().trim().max(200).nullable().optional(),
    source: z.literal("ai").optional(),
  }).strict()).min(1).max(200),
});

export const ConfirmQuestionAnnotationOpSchema = z.object({
  operation: z.literal("confirm_question_annotation"),
  annotationId: id,
  teacherTag: z.string().trim().min(1).max(200).optional(),
  teacherDescription: z.string().trim().max(2000).nullable().optional(),
  teacherEvidence: z.string().trim().max(2000).nullable().optional(),
  teacherTargetPart: z.string().trim().max(200).nullable().optional(),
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
  decision: z.enum(["merge_appearances", "link_as_adaptation", "keep_separate"]),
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
  addAnnotations: z.array(z.object({
    dimension: z.string().trim().min(1).max(120),
    tag: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    evidence: z.string().trim().max(2000).nullable().optional(),
    targetPart: z.string().trim().max(200).nullable().optional(),
  }).strict()).max(50).optional(),
  deactivateTags: z.array(z.object({
    dimension: z.string().trim().min(1).max(120).optional(),
    tag: z.string().trim().max(200).min(1),
  }).strict()).max(50).optional(),
  source: AnnotationSourceSchema.optional(),
});

export const questionBankAgentOpSchemas = [
  IngestSourceMaterialOpSchema,
  CaptureQuestionOpSchema,
  ConfirmCaptureRegionOpSchema,
  ReviseQuestionVersionOpSchema,
  AnnotateQuestionOpSchema,
  BatchAnnotateQuestionsOpSchema,
  ConfirmQuestionAnnotationOpSchema,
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
] as const;
