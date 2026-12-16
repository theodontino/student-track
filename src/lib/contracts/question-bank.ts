import { z } from "zod";

const nonEmptyId = z.string().trim().min(1).max(200);

export const QuestionAssetKindSchema = z.enum([
  "source_material",
  "page_raster",
  "question_crop",
  "diagram_crop",
  "display_derivative",
  "response_crop",
]);
export type QuestionAssetKind = z.infer<typeof QuestionAssetKindSchema>;

export const SourceKindSchema = z.enum([
  "pdf",
  "docx",
  "image",
  "chem_qb_import",
  "webarchive",
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const QuestionCaptureDraftStatusSchema = z.enum([
  "needs_manual_region",
  "confirmed",
  "cancelled",
]);
export type QuestionCaptureDraftStatus = z.infer<typeof QuestionCaptureDraftStatusSchema>;

export const QuestionChangeKindSchema = z.enum([
  "initial_capture",
  "ocr_correction",
  "content_revision",
  "adaptation",
]);
export type QuestionChangeKind = z.infer<typeof QuestionChangeKindSchema>;

export const QuestionAnalysisStatusSchema = z.enum([
  "complete",
  "pending_supplement",
]);
export type QuestionAnalysisStatus = z.infer<typeof QuestionAnalysisStatusSchema>;

export const QuestionCreatedBySchema = z.enum(["agent", "teacher", "import"]);
export type QuestionCreatedBy = z.infer<typeof QuestionCreatedBySchema>;

export const AnnotationSourceSchema = z.enum(["ai", "teacher", "classroom"]);
export type AnnotationSource = z.infer<typeof AnnotationSourceSchema>;

export const SubmissionStatusSchema = z.enum([
  "submitted",
  "missing",
  "not_assigned",
]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const AssistLevelSchema = z.enum([
  "independent",
  "prompted",
  "unknown",
]);
export type AssistLevel = z.infer<typeof AssistLevelSchema>;

export const OutcomeSchema = z.enum([
  "correct",
  "wrong",
  "partial",
  "ungraded",
]);
export type Outcome = z.infer<typeof OutcomeSchema>;

export const ResponseClassificationSchema = z.enum([
  "independent_correct",
  "prompted_correct",
  "prompted_wrong",
  "independent_wrong",
  "missing",
  "unknown",
]);
export const MatrixClassificationSchema = z.union([ResponseClassificationSchema, z.enum(["not_collected", "not_assigned", "ungraded"])]);
export type MatrixClassification = z.infer<typeof MatrixClassificationSchema>;
export type ResponseClassification = z.infer<typeof ResponseClassificationSchema>;

export const ShortlistStatusSchema = z.enum(["shortlisted", "removed"]);
export type ShortlistStatus = z.infer<typeof ShortlistStatusSchema>;

export const QuestionUsageKindSchema = z.enum(["taught", "assigned", "retested"]);
export type QuestionUsageKind = z.infer<typeof QuestionUsageKindSchema>;

export const RegionRectSchema = z.object({
  page: z.number().int().min(1).optional(),
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  w: z.number().finite().positive(),
  h: z.number().finite().positive(),
}).strict();
export type RegionRect = z.infer<typeof RegionRectSchema>;

export const PromptEntrySchema = z.object({
  step: z.number().int().min(1).optional(),
  promptText: z.string().trim().min(1).max(4000),
  hintType: z.string().trim().min(1).max(120).optional(),
  recordedAt: z.string().trim().min(1).max(64).optional(),
}).strict();
export type PromptEntry = z.infer<typeof PromptEntrySchema>;

// Public DTOs never expose relativeLocator or host filesystem paths.
export const QuestionAssetDtoSchema = z.object({
  id: nonEmptyId,
  assetKind: QuestionAssetKindSchema,
  mimeType: z.string().trim().min(1).max(200),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  derivedFromAssetId: nonEmptyId.nullable().optional(),
  derivationMeta: z.record(z.string(), z.unknown()).nullable().optional(),
  createdAt: z.string(),
}).strict();
export type QuestionAssetDto = z.infer<typeof QuestionAssetDtoSchema>;

export const QuestionVersionDtoSchema = z.object({
  id: nonEmptyId,
  questionId: nonEmptyId,
  versionNumber: z.number().int().min(1),
  changeKind: QuestionChangeKindSchema,
  sharedStemText: z.string().nullable(),
  stemText: z.string(),
  options: z.array(z.string()),
  answerText: z.string().nullable(),
  analysisText: z.string().nullable(),
  analysisStatus: QuestionAnalysisStatusSchema,
  originalImageAssetId: nonEmptyId.nullable(),
  diagramAssetIds: z.array(nonEmptyId),
  createdBy: QuestionCreatedBySchema,
  changeNote: z.string().nullable(),
  createdAt: z.string(),
}).strict();
export type QuestionVersionDto = z.infer<typeof QuestionVersionDtoSchema>;

export const QuestionSourceAppearanceDtoSchema = z.object({
  id: nonEmptyId,
  materialId: nonEmptyId,
  materialTitle: z.string(),
  materialPageCount: z.number().int().positive().nullable().optional(),
  sourceKind: SourceKindSchema,
  usageScope: z.string(),
  questionId: nonEmptyId,
  locatorFingerprint: z.string(),
  questionNo: z.string(),
  sectionTitle: z.string().nullable(),
  pageStart: z.number().int().min(1).nullable(),
  pageEnd: z.number().int().min(1).nullable(),
  hasCrossPage: z.boolean(),
  hasSharedStem: z.boolean(),
  regions: z.array(RegionRectSchema),
  maxScore: z.number().finite().nonnegative().nullable(),
  createdAt: z.string(),
}).strict().refine(({ pageStart, pageEnd }) =>
  pageStart === null ? pageEnd === null : pageEnd !== null && pageStart <= pageEnd,
  { message: "页码必须同时未知或按升序填写" },
);
export type QuestionSourceAppearanceDto = z.infer<typeof QuestionSourceAppearanceDtoSchema>;

export const QuestionAnnotationDtoSchema = z.object({
  id: nonEmptyId,
  questionId: nonEmptyId,
  questionVersionId: nonEmptyId.nullable().optional(),
  dimension: z.string(),
  tag: z.string(),
  description: z.string().nullable(),
  evidence: z.string().nullable(),
  targetPart: z.string().nullable(),
  source: AnnotationSourceSchema,
  supersedesId: nonEmptyId.nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
}).strict();
export type QuestionAnnotationDto = z.infer<typeof QuestionAnnotationDtoSchema>;

export const QuestionDetailDtoSchema = z.object({
  id: nonEmptyId,
  subject: z.string(),
  level: z.string(),
  currentVersionId: nonEmptyId.nullable(),
  parentQuestionId: nonEmptyId.nullable(),
  analysisStatus: QuestionAnalysisStatusSchema,
  currentVersion: QuestionVersionDtoSchema.nullable(),
  versions: z.array(QuestionVersionDtoSchema),
  appearances: z.array(QuestionSourceAppearanceDtoSchema),
  annotations: z.array(QuestionAnnotationDtoSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();
export type QuestionDetailDto = z.infer<typeof QuestionDetailDtoSchema>;
