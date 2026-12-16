import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { z } from "zod";
import {
  AnnotationSourceSchema,
  AssistLevelSchema,
  OutcomeSchema,
  PromptEntrySchema,
  QuestionAnalysisStatusSchema,
  QuestionChangeKindSchema,
  QuestionCreatedBySchema,
  RegionRectSchema,
  ResponseClassificationSchema,
  SourceKindSchema,
  SubmissionStatusSchema,
  type AnnotationSource,
  type AssistLevel,
  type Outcome,
  type PromptEntry,
  type QuestionAnalysisStatus,
  type QuestionAnnotationDto,
  type QuestionAssetDto,
  type QuestionSourceAppearanceDto,
  type QuestionVersionDto,
  type RegionRect,
  type ResponseClassification,
  type SubmissionStatus,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import { deriveResponseClassification, normalizeAssistLevel } from "@/lib/question-bank/classification";
import {
  evaluatePrerequisiteVerification,
  projectQuestionForAgent,
  type AgentDetailTier,
  type ContentGapCode,
  type PrerequisiteVerificationReason,
  type PrerequisiteVerificationTier,
  type SemanticAssetInfo,
  type VerificationBasis,
} from "@/lib/question-bank/semantic-ir";
import { storeQuestionAsset, toQuestionAssetDto } from "@/services/question-asset-storage";
import { ServiceError } from "@/services/service-error";

const nonEmptyString = z.string().trim().min(1).max(200);

const recordItemSchema = z.object({
  idempotencyKey: nonEmptyString,
  questionId: nonEmptyString,
  questionVersionId: nonEmptyString.nullable().optional(),
  sourceAppearanceId: nonEmptyString.nullable().optional(),
  studentId: nonEmptyString,
  semesterId: nonEmptyString.nullable().optional(),
  classId: nonEmptyString.nullable().optional(),
  sessionId: nonEmptyString.nullable().optional(),
  occurredAt: z.string().trim().min(1).max(64),
  submissionStatus: SubmissionStatusSchema,
  assistLevel: AssistLevelSchema.default("unknown"),
  outcome: OutcomeSchema.default("ungraded"),
  initialAnswerText: z.string().max(10_000).nullable().optional(),
  initialImageAssetId: nonEmptyString.nullable().optional(),
  initialImageBuffer: z.custom<Uint8Array>((val) => val instanceof Uint8Array, "Expected binary buffer").optional(),
  initialImageMimeType: z.string().trim().min(1).max(120).optional(),
  initialLocator: z.unknown().optional(),
  prompts: z.array(PromptEntrySchema).default([]),
  revisedAnswerText: z.string().max(10_000).nullable().optional(),
  revisedImageAssetId: nonEmptyString.nullable().optional(),
  revisedImageBuffer: z.custom<Uint8Array>((val) => val instanceof Uint8Array, "Expected binary buffer").optional(),
  revisedImageMimeType: z.string().trim().min(1).max(120).optional(),
  score: z.number().finite().nullable().optional(),
  maxScore: z.number().finite().nonnegative().nullable().optional(),
  aiDiagnosis: z.unknown().optional(),
  teacherComment: z.string().max(10_000).nullable().optional(),
});

export type RecordQuestionResponseInput = z.input<typeof recordItemSchema>;

export interface RecordQuestionResponseReceipt {
  idempotencyKey: string;
  status: "created" | "deduplicated" | "conflict" | "error";
  responseId?: string;
  classification?: ResponseClassification;
  questionVersionId?: string;
  error?: string;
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
    outcome: Outcome;
  };
  aiDiagnosisLayer: unknown;
  teacherLayer: {
    teacherComment: string | null;
  };
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function serializeOptionalJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      return JSON.stringify({ rawText: trimmed });
    }
  }
  return JSON.stringify(value);
}

function safeErrorMessage(error: unknown): string {
  if (error instanceof ServiceError) return error.message;
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
  }

  return "作答记录写入失败";
}

export function projectResponseLayers(row: {
  initialAnswerText: string | null;
  initialImageAssetId: string | null;
  initialLocatorJson: string | null;
  promptsJson: string;
  revisedAnswerText: string | null;
  revisedImageAssetId: string | null;
  score: number | null;
  maxScore: number | null;
  outcome: string;
  aiDiagnosisJson: string | null;
  teacherComment: string | null;
}): ResponseLayersView {
  return {
    originalLayer: {
      initialAnswerText: row.initialAnswerText,
      initialImageAssetId: row.initialImageAssetId,
      initialLocator: safeParseJson<unknown>(row.initialLocatorJson, null),
      prompts: safeParseJson<PromptEntry[]>(row.promptsJson, []),
      revisedAnswerText: row.revisedAnswerText,
      revisedImageAssetId: row.revisedImageAssetId,
    },
    gradingLayer: {
      score: row.score,
      maxScore: row.maxScore,
      outcome: OutcomeSchema.parse(row.outcome),
    },
    aiDiagnosisLayer: safeParseJson<unknown>(row.aiDiagnosisJson, null),
    teacherLayer: {
      teacherComment: row.teacherComment,
    },
  };
}

async function resolveResponseImageAssetId(
  explicitAssetId: string | null | undefined,
  buffer: Uint8Array | undefined,
  mimeType: string | undefined,
): Promise<string | null> {
  if (explicitAssetId) {
    const found = await prisma.questionAsset.findUnique({
      where: { id: explicitAssetId },
      select: { id: true },
    });
    if (!found) {
      throw new ServiceError(`作答图片资产不存在: ${explicitAssetId}`, 404);
    }
    return found.id;
  }
  if (buffer && buffer.byteLength > 0) {
    const asset = await storeQuestionAsset(
      Buffer.from(buffer),
      "response_crop",
      mimeType ?? "image/png",
    );
    return asset.id;
  }
  return null;
}

type ParsedResponse = z.output<typeof recordItemSchema>;

function canonical(value: unknown): unknown {
  if (value instanceof Uint8Array) return { sha256: createHash("sha256").update(value).digest("hex") };
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function responseHash(item: ParsedResponse) {
  const fields = Object.fromEntries(Object.entries(item).filter(([, value]) => value != null));
  fields.assistLevel = normalizeAssistLevel(item.assistLevel, item.prompts);
  return createHash("sha256").update(JSON.stringify(canonical(fields))).digest("hex");
}

async function replay(idempotencyKey: string, hash: string): Promise<RecordQuestionResponseReceipt | null> {
  const row = await prisma.studentQuestionResponse.findUnique({
    where: { idempotencyKey }, select: { id: true, requestHash: true, classification: true, questionVersionId: true },
  });
  if (!row) return null;
  if (!row.requestHash || row.requestHash !== hash) {
    return { idempotencyKey, status: "conflict", error: row.requestHash ? "幂等键已用于不同作答" : "历史请求内容无法核验，请先核对原记录" };
  }
  return { idempotencyKey, status: "deduplicated", responseId: row.id,
    questionVersionId: row.questionVersionId, classification: ResponseClassificationSchema.parse(row.classification) };
}

async function responseScope(tx: Prisma.TransactionClient, item: ParsedResponse) {
  const { studentId, sessionId } = item;
  const session = sessionId ? await tx.classSession.findUnique({
    where: { id: sessionId }, select: { classId: true, semesterId: true, semester: { select: { deletedAt: true } } },
  }) : null;
  if (sessionId && (!session || session.semester.deletedAt)) throw new ServiceError("课次不存在或已回收", 404);
  if (session && item.classId && item.classId !== session.classId) throw new ServiceError("课次和班级不一致", 409);
  const classId = session?.classId ?? item.classId ?? null;
  const classroom = classId ? await tx.class.findFirst({
    where: { id: classId, deletedAt: null, semester: { deletedAt: null } }, select: { semesterId: true },
  }) : null;
  if (classId && !classroom) throw new ServiceError("班级或学期不存在或已回收", 404);
  const semesterId = session?.semesterId ?? classroom?.semesterId ?? item.semesterId;
  if (!semesterId) return null; // Standalone practice has no class attribution.
  if ((item.semesterId && item.semesterId !== semesterId) || (classroom && classroom.semesterId !== semesterId)) {
    throw new ServiceError("学期与班级或课次不一致", 409);
  }
  const enrollment = await tx.studentClassEnrollment.findFirst({
    where: { studentId, semesterId, classId: classId ?? undefined, semester: { deletedAt: null },
      class: { semesterId, deletedAt: null } },
  });
  // Transferred students may still have an authoritative record in the earlier session.
  if (!enrollment && !(sessionId && classId && (
    await tx.attendance.count({ where: { studentId, sessionId, present: true } }) ||
    await tx.sessionMetric.count({ where: { studentId, sessionId } })
  ))) throw new ServiceError("学生不属于指定学期和班级，且无该课次历史记录", 409);
  return classId ?? (session ? null : enrollment?.classId ?? null);
}

export async function recordQuestionResponses(
  items: RecordQuestionResponseInput[],
): Promise<RecordQuestionResponseReceipt[]> {
  const receipts: RecordQuestionResponseReceipt[] = [];

  for (const rawItem of items) {
    const fallbackKey = typeof rawItem?.idempotencyKey === "string"
      ? rawItem.idempotencyKey.trim()
      : "";

    let hash = "";
    try {
      const parsed = recordItemSchema.parse(rawItem);
      hash = responseHash(parsed);
      const prior = await replay(parsed.idempotencyKey, hash);
      if (prior) { receipts.push(prior); continue; }
      if (parsed.submissionStatus !== "submitted" && (parsed.outcome !== "ungraded" || parsed.score != null ||
        parsed.initialAnswerText || parsed.revisedAnswerText || parsed.initialImageAssetId || parsed.initialImageBuffer ||
        parsed.revisedImageAssetId || parsed.revisedImageBuffer || parsed.prompts.length || parsed.assistLevel !== "unknown")) {
        throw new ServiceError("未交或未布置的记录不能包含作答、提示或成绩", 400);
      }
      const question = await prisma.question.findUnique({
        where: { id: parsed.questionId },
        select: { id: true, currentVersionId: true },
      });
      if (!question) {
        throw new ServiceError(`题目不存在: ${parsed.questionId}`, 404);
      }

      const targetVersionId = parsed.questionVersionId ?? question.currentVersionId;
      if (!targetVersionId) {
        throw new ServiceError("题目缺少当前版本，无法记录作答", 409);
      }
      const version = await prisma.questionVersion.findUnique({
        where: { id: targetVersionId },
        select: { id: true, questionId: true },
      });
      if (!version || version.questionId !== question.id) {
        throw new ServiceError("目标题目版本不存在或不属于该题目", 400);
      }

      const student = await prisma.student.findUnique({
        where: { id: parsed.studentId },
        select: { id: true },
      });
      if (!student) {
        throw new ServiceError(`学生不存在: ${parsed.studentId}`, 404);
      }

      if (parsed.sourceAppearanceId) {
        const appearance = await prisma.questionSourceAppearance.findUnique({
          where: { id: parsed.sourceAppearanceId },
          select: { id: true, questionId: true },
        });
        if (!appearance || appearance.questionId !== question.id) {
          throw new ServiceError("出处定位不存在或不属于该题目", 400);
        }
      }

      const initialImageAssetId = await resolveResponseImageAssetId(
        parsed.initialImageAssetId,
        parsed.initialImageBuffer,
        parsed.initialImageMimeType,
      );
      const revisedImageAssetId = await resolveResponseImageAssetId(
        parsed.revisedImageAssetId,
        parsed.revisedImageBuffer,
        parsed.revisedImageMimeType,
      );

      const effectiveAssistLevel = normalizeAssistLevel(parsed.assistLevel, parsed.prompts);
      const classification = deriveResponseClassification({
        submissionStatus: parsed.submissionStatus,
        assistLevel: effectiveAssistLevel,
        outcome: parsed.outcome,
      });

      const created = await prisma.$transaction(async tx => {
        const resolvedClassId = await responseScope(tx, parsed);
        return tx.studentQuestionResponse.create({
          data: {
            requestHash: hash,
            idempotencyKey: parsed.idempotencyKey,
            questionId: question.id,
            questionVersionId: version.id,
            sourceAppearanceId: parsed.sourceAppearanceId ?? null,
            studentId: student.id,
            classId: resolvedClassId,
            sessionId: parsed.sessionId ?? null,
            occurredAt: parsed.occurredAt,
            submissionStatus: parsed.submissionStatus,
            assistLevel: effectiveAssistLevel,
            outcome: parsed.outcome,
            classification,
            initialAnswerText: parsed.initialAnswerText ?? null,
            initialImageAssetId,
            initialLocatorJson: serializeOptionalJson(parsed.initialLocator),
            promptsJson: JSON.stringify(parsed.prompts),
            revisedAnswerText: parsed.revisedAnswerText ?? null,
            revisedImageAssetId,
            score: parsed.score ?? null,
            maxScore: parsed.maxScore ?? null,
            aiDiagnosisJson: serializeOptionalJson(parsed.aiDiagnosis),
            teacherComment: parsed.teacherComment ?? null,
          },
          select: { id: true, classification: true, questionVersionId: true },
        });
      });

      receipts.push({
        idempotencyKey: parsed.idempotencyKey,
        status: "created",
        responseId: created.id,
        classification: ResponseClassificationSchema.parse(created.classification),
        questionVersionId: created.questionVersionId,
      });
    } catch (error) {
      if (
        fallbackKey
        && typeof error === "object"
        && error !== null
        && "code" in error
        && (error as { code?: string }).code === "P2002"
      ) {
        const prior = await replay(fallbackKey, hash);
        if (prior) { receipts.push(prior); continue; }
      }
      receipts.push({
        idempotencyKey: fallbackKey,
        status: "error",
        error: safeErrorMessage(error),
      });
    }
  }

  return receipts;
}

export function mapVersionDto(row: {
  id: string;
  questionId: string;
  versionNumber: number;
  changeKind: string;
  sharedStemText: string | null;
  stemText: string;
  optionsJson: string;
  answerText: string | null;
  analysisText: string | null;
  analysisStatus: string;
  originalImageAssetId: string | null;
  diagramAssetIdsJson: string;
  createdBy: string;
  changeNote: string | null;
  createdAt: Date;
}): QuestionVersionDto {
  return {
    id: row.id,
    questionId: row.questionId,
    versionNumber: row.versionNumber,
    changeKind: QuestionChangeKindSchema.parse(row.changeKind),
    sharedStemText: row.sharedStemText,
    stemText: row.stemText,
    options: safeParseJson<string[]>(row.optionsJson, []),
    answerText: row.answerText,
    analysisText: row.analysisText,
    analysisStatus: QuestionAnalysisStatusSchema.parse(row.analysisStatus),
    originalImageAssetId: row.originalImageAssetId,
    diagramAssetIds: safeParseJson<string[]>(row.diagramAssetIdsJson, []),
    createdBy: QuestionCreatedBySchema.parse(row.createdBy),
    changeNote: row.changeNote,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAppearanceDto(row: {
  id: string;
  materialId: string;
  questionId: string;
  locatorFingerprint: string;
  questionNo: string;
  sectionTitle: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  hasCrossPage: boolean;
  hasSharedStem: boolean;
  regionsJson: string;
  maxScore: number | null;
  createdAt: Date;
  material: { title: string; pageCount: number | null; sourceKind: string; usageScope: string };
}): QuestionSourceAppearanceDto {
  const rawRegions = safeParseJson<unknown[]>(row.regionsJson, []);
  const regions: RegionRect[] = rawRegions.flatMap((entry) => {
    const res = RegionRectSchema.safeParse(entry);
    return res.success ? [res.data] : [];
  });
  return {
    id: row.id,
    materialId: row.materialId,
    materialTitle: row.material.title,
    materialPageCount: row.material.pageCount,
    sourceKind: SourceKindSchema.parse(row.material.sourceKind),
    usageScope: row.material.usageScope,
    questionId: row.questionId,
    locatorFingerprint: row.locatorFingerprint,
    questionNo: row.questionNo,
    sectionTitle: row.sectionTitle,
    pageStart: row.pageStart,
    pageEnd: row.pageEnd,
    hasCrossPage: row.hasCrossPage,
    hasSharedStem: row.hasSharedStem,
    regions,
    maxScore: row.maxScore,
    createdAt: row.createdAt.toISOString(),
  };
}

export function mapAnnotationDto(row: {
  id: string;
  questionId: string;
  questionVersionId?: string | null;
  dimension: string;
  tag: string;
  description: string | null;
  evidence: string | null;
  targetPart: string | null;
  source: string;
  supersedesId: string | null;
  isActive: boolean;
  createdAt: Date;
}): QuestionAnnotationDto {
  return {
    id: row.id,
    questionId: row.questionId,
    questionVersionId: row.questionVersionId ?? null,
    dimension: row.dimension,
    tag: row.tag,
    description: row.description,
    evidence: row.evidence,
    targetPart: row.targetPart,
    source: AnnotationSourceSchema.parse(row.source),
    supersedesId: row.supersedesId,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
  };
}

export type PrerequisiteVerificationMode = "any_active" | "teacher_only";

export interface QueryQuestionsFilters {
  questionId?: string;
  classId?: string;
  classIds?: string[];
  studentId?: string;
  studentIds?: string[];
  sessionId?: string;
  sessionIds?: string[];
  classification?: ResponseClassification;
  classifications?: ResponseClassification[];
  hasPromptedCorrect?: boolean;
  dateFrom?: string;
  dateTo?: string;
  subject?: string;
  level?: string;
  searchText?: string;
  excludeUsedForStudentIds?: string[];
  excludeSessionIds?: string[];
  materialIds?: string[];
  requiredTags?: string[];
  excludedKnowledgeTags?: string[];
  requireVerifiedPrerequisites?: boolean;
  verificationMode?: PrerequisiteVerificationMode;
  targetCount?: number;
  limit?: number;
  offset?: number;
  detailLevel?: AgentDetailTier;
  includeResponses?: boolean;
  includeAnswerAnalysis?: boolean;
  includeVersionHistory?: boolean;
}

export interface UnverifiedQuestionItem {
  questionId: string;
  subject: string;
  level: string;
  currentVersionId: string | null;
  stemText: string | null;
  appearances: QuestionSourceAppearanceDto[];
  annotations: QuestionAnnotationDto[];
  reason: PrerequisiteVerificationReason;
  missingDimensions: string[];
  contentGaps: ContentGapCode[];
}

export interface QueryQuestionsShortfall {
  requested: number;
  matched: number;
  gap: number;
  reason: string;
}

export interface QueryQuestionsExcludedSummary {
  byUsage: number;
  byKnowledgeExclusion: number;
  outsideMaterials: number;
  unverified: number;
}

export interface ResponseEvidenceLocator {
  sourceAppearance: {
    appearanceId: string;
    materialId: string;
    materialTitle: string;
    questionNo: string;
    pageStart: number | null;
    pageEnd: number | null;
    regions: RegionRect[];
  } | null;
  initialImageAssetId: string | null;
  initialLocator: unknown;
  revisedImageAssetId: string | null;
}

export interface QuestionResponseView extends ResponseLayersView {
  responseId: string;
  idempotencyKey: string;
  studentId: string;
  studentName: string;
  classId: string | null;
  className: string | null;
  sessionId: string | null;
  occurredAt: string;
  questionVersionId: string;
  questionVersionNumber: number;
  isOutdatedVersion: boolean;
  submissionStatus: SubmissionStatus;
  assistLevel: AssistLevel;
  outcome: Outcome;
  classification: ResponseClassification;
  evidenceLocators: ResponseEvidenceLocator;
}

export interface QuestionQueryItem {
  questionId: string;
  subject: string;
  level: string;
  analysisStatus: QuestionAnalysisStatus;
  currentVersionId: string | null;
  currentVersion: QuestionVersionDto | null;
  appearances: QuestionSourceAppearanceDto[];
  annotations: QuestionAnnotationDto[];
  matchedResponses: QuestionResponseView[];
  responses: QuestionResponseView[];
  comparisonSummary: {
    totalResponses: number;
    classificationCounts: Record<ResponseClassification | "not_assigned" | "ungraded", number>;
    summaryText: string;
    items: Array<{
      responseId: string;
      studentId: string;
      studentName: string;
      classification: ResponseClassification;
      questionVersionId: string;
      questionVersionNumber: number;
      initialAnswerText: string | null;
      prompts: PromptEntry[];
      revisedAnswerText: string | null;
      teacherComment: string | null;
      evidenceLocators: ResponseEvidenceLocator;
    }>;
  };
  evidenceLocators: {
    appearances: Array<{
      appearanceId: string;
      materialId: string;
      materialTitle: string;
      questionNo: string;
      pageStart: number | null;
      pageEnd: number | null;
      hasCrossPage: boolean;
      hasSharedStem: boolean;
      regions: RegionRect[];
    }>;
    responses: Array<{
      responseId: string;
      studentId: string;
      studentName: string;
      classification: ResponseClassification;
      initialImageAssetId: string | null;
      initialLocator: unknown;
      revisedImageAssetId: string | null;
    }>;
  };
  selectionEvidence: {
    matchedTags: string[];
    verifiedPrerequisites: Array<{
      tag: string;
      dimension: string;
      source: AnnotationSource;
      evidence: string | null;
    }>;
    verificationTier?: PrerequisiteVerificationTier;
    verificationBasis?: VerificationBasis | null;
    materialAppearances: Array<{
      materialId: string;
      materialTitle: string;
      questionNo: string;
      pageStart: number | null;
      pageEnd: number | null;
    }>;
    usageCount: number;
    usedByExcludedStudents: boolean;
  };
}

function mergeIdList(single?: string, many?: string[]): string[] | undefined {
  const combined = [
    ...(single ? [single] : []),
    ...(many ?? []),
  ].map((s) => s.trim()).filter(Boolean);
  return combined.length > 0 ? Array.from(new Set(combined)) : undefined;
}

function buildResponseView(
  row: {
    id: string;
    idempotencyKey: string;
    studentId: string;
    classId: string | null;
    sessionId: string | null;
    occurredAt: string;
    questionVersionId: string;
    submissionStatus: string;
    assistLevel: string;
    outcome: string;
    classification: string;
    initialAnswerText: string | null;
    initialImageAssetId: string | null;
    initialLocatorJson: string | null;
    promptsJson: string;
    revisedAnswerText: string | null;
    revisedImageAssetId: string | null;
    score: number | null;
    maxScore: number | null;
    aiDiagnosisJson: string | null;
    teacherComment: string | null;
    student: { name: string };
    class: { name: string | null; code: string } | null;
    questionVersion: { versionNumber: number };
    sourceAppearance: {
      id: string;
      materialId: string;
      questionNo: string;
      pageStart: number | null;
      pageEnd: number | null;
      regionsJson: string;
      material: { title: string };
    } | null;
  },
  currentVersionId: string | null,
): QuestionResponseView {
  const layers = projectResponseLayers(row);
  const regions: RegionRect[] = row.sourceAppearance
    ? safeParseJson<unknown[]>(row.sourceAppearance.regionsJson, []).flatMap((entry) => {
      const parsed = RegionRectSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    })
    : [];

  return {
    responseId: row.id,
    idempotencyKey: row.idempotencyKey,
    studentId: row.studentId,
    studentName: row.student.name,
    classId: row.classId,
    className: row.class ? (row.class.name ?? row.class.code) : null,
    sessionId: row.sessionId,
    occurredAt: row.occurredAt,
    questionVersionId: row.questionVersionId,
    questionVersionNumber: row.questionVersion.versionNumber,
    isOutdatedVersion: currentVersionId !== null && row.questionVersionId !== currentVersionId,
    submissionStatus: SubmissionStatusSchema.parse(row.submissionStatus),
    assistLevel: AssistLevelSchema.parse(row.assistLevel),
    outcome: OutcomeSchema.parse(row.outcome),
    classification: ResponseClassificationSchema.parse(row.classification),
    ...layers,
    evidenceLocators: {
      sourceAppearance: row.sourceAppearance
        ? {
          appearanceId: row.sourceAppearance.id,
          materialId: row.sourceAppearance.materialId,
          materialTitle: row.sourceAppearance.material.title,
          questionNo: row.sourceAppearance.questionNo,
          pageStart: row.sourceAppearance.pageStart,
          pageEnd: row.sourceAppearance.pageEnd,
          regions,
        }
        : null,
      initialImageAssetId: row.initialImageAssetId,
      initialLocator: layers.originalLayer.initialLocator,
      revisedImageAssetId: row.revisedImageAssetId,
    },
  };
}

function buildComparisonSummary(responses: QuestionResponseView[]): QuestionQueryItem["comparisonSummary"] {
  const state = (r: QuestionResponseView) => r.submissionStatus === "not_assigned" ? "not_assigned"
    : r.submissionStatus === "submitted" && r.outcome === "ungraded" ? "ungraded" : r.classification;
  const counts: QuestionQueryItem["comparisonSummary"]["classificationCounts"] = {
    ungraded: 0, not_assigned: 0,
    independent_correct: 0,
    prompted_correct: 0,
    prompted_wrong: 0,
    independent_wrong: 0,
    missing: 0,
    unknown: 0,
  };
  for (const r of responses) {
    counts[state(r)] += 1;
  }

  const parts = responses.map((r) => {
    const first = r.originalLayer.initialAnswerText ?? (r.originalLayer.initialImageAssetId ? "[图片作答]" : "[无原答]");
    const promptCount = r.originalLayer.prompts.length;
    const revised = r.originalLayer.revisedAnswerText;
    if (promptCount > 0 || revised) {
      const promptDesc = r.originalLayer.prompts.map((p) => p.promptText).join(" / ") || "有提示";
      return `${r.studentName}(${state(r)}): 首答=${first}; 提示=${promptDesc}; 修订=${revised ?? "无"}`;
    }
    return `${r.studentName}(${state(r)}): 首答=${first}`;
  });

  return {
    totalResponses: responses.length,
    classificationCounts: counts,
    summaryText: parts.join(" | "),
    items: responses.map((r) => ({
      responseId: r.responseId,
      studentId: r.studentId,
      studentName: r.studentName,
      classification: r.classification,
      questionVersionId: r.questionVersionId,
      questionVersionNumber: r.questionVersionNumber,
      initialAnswerText: r.originalLayer.initialAnswerText,
      prompts: r.originalLayer.prompts,
      revisedAnswerText: r.originalLayer.revisedAnswerText,
      teacherComment: r.teacherLayer.teacherComment,
      evidenceLocators: r.evidenceLocators,
    })),
  };
}

const liveSession = {
  semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }],
};

const visibleResponses: Prisma.StudentQuestionResponseWhereInput = {
  AND: [
    { OR: [{ classId: null }, { class: { deletedAt: null, semester: { deletedAt: null } } }] },
    { OR: [{ sessionId: null }, { session: liveSession }] },
  ],
};

const PREREQUISITE_DIMENSIONS = new Set([
  "prerequisite_knowledge",
  "prerequisite",
  "knowledge",
  "knowledge_point",
  "前置知识",
  "前置知识点",
  "知识点",
]);

function normalizeTagText(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

function normalizeFilterStrings(values?: string[]): string[] | undefined {
  const cleaned = (values ?? []).map((v) => v.trim()).filter(Boolean);
  return cleaned.length > 0 ? Array.from(new Set(cleaned)) : undefined;
}

function isPrerequisiteDimension(dimension: string): boolean {
  return PREREQUISITE_DIMENSIONS.has(normalizeTagText(dimension));
}

function tagMatches(candidateTag: string, targetTag: string): boolean {
  const normCandidate = normalizeTagText(candidateTag);
  const normTarget = normalizeTagText(targetTag);
  return Boolean(normTarget) && (normCandidate === normTarget || normCandidate.includes(normTarget));
}

function currentVersionTextPool(version: {
  sharedStemText: string | null;
  stemText: string;
  optionsJson: string;
  analysisText: string | null;
} | null): string[] {
  if (!version) return [];
  const options = safeParseJson<string[]>(version.optionsJson, []);
  return [
    version.sharedStemText ?? "",
    version.stemText,
    ...options,
    version.analysisText ?? "",
  ];
}

function hasExcludedKnowledge(
  activeAnnotations: Array<{ tag: string }>,
  currentVersion: {
    sharedStemText: string | null;
    stemText: string;
    optionsJson: string;
    analysisText: string | null;
  } | null,
  excludedKnowledgeTags?: string[],
): boolean {
  if (!excludedKnowledgeTags || excludedKnowledgeTags.length === 0) return false;
  const textPool = currentVersionTextPool(currentVersion).map(normalizeTagText);
  return excludedKnowledgeTags.some((excl) => {
    const normExcl = normalizeTagText(excl);
    if (!normExcl) return false;
    if (activeAnnotations.some((ann) => tagMatches(ann.tag, excl))) return true;
    return textPool.some((text) => text.includes(normExcl));
  });
}

function questionTextOrTagsOverlap(
  activeAnnotations: Array<{ tag: string }>,
  currentVersion: {
    sharedStemText: string | null;
    stemText: string;
    optionsJson: string;
    analysisText: string | null;
  } | null,
  requiredTags?: string[],
): boolean {
  if (!requiredTags || requiredTags.length === 0) return true;
  const textPool = currentVersionTextPool(currentVersion).map(normalizeTagText);
  return requiredTags.some((req) => {
    const normReq = normalizeTagText(req);
    if (!normReq) return false;
    if (activeAnnotations.some((ann) => tagMatches(ann.tag, req))) return true;
    return textPool.some((text) => text.includes(normReq));
  });
}

function buildShortfallReason(
  summary: QueryQuestionsExcludedSummary,
  matched: number,
  requested: number,
): string {
  const parts: string[] = [];
  if (summary.byUsage > 0) parts.push(`已做题排除 ${summary.byUsage} 道`);
  if (summary.byKnowledgeExclusion > 0) parts.push(`知识点硬排除 ${summary.byKnowledgeExclusion} 道`);
  if (summary.unverified > 0) parts.push(`缺少前置知识校验 ${summary.unverified} 道`);
  if (summary.outsideMaterials > 0) parts.push(`指定材料范围外 ${summary.outsideMaterials} 道`);
  const detail = parts.length > 0 ? `；${parts.join("、")}` : "";
  return `符合硬排除与校验条件的题目共 ${matched} 道，低于目标 ${requested} 道（缺口 ${requested - matched} 道）${detail}`;
}

export interface QueryQuestionsFullResult {
  total: number;
  detailLevel?: "L3";
  items: QuestionQueryItem[];
  questions: QuestionQueryItem[];
  unverifiedQuestions: UnverifiedQuestionItem[];
  shortfall: QueryQuestionsShortfall | null;
  excludedSummary: QueryQuestionsExcludedSummary;
}

export interface CompactUnverifiedQuestionItem {
  questionId: string;
  currentVersionId: string | null;
  reason: PrerequisiteVerificationReason;
  contentGaps: ContentGapCode[];
  missingDimensions: string[];
  stemPreview: string | null;
}

export interface QueryQuestionsCompactResult {
  total: number;
  detailLevel: "L0" | "L1" | "L2";
  items: Array<Record<string, unknown>>;
  unverifiedQuestions: CompactUnverifiedQuestionItem[];
  unverifiedTotal: number;
  unverifiedTruncated: boolean;
  shortfall: QueryQuestionsShortfall | null;
  excludedSummary: QueryQuestionsExcludedSummary;
}

export async function queryQuestions(
  filters?: Omit<QueryQuestionsFilters, "detailLevel"> & { detailLevel?: "L3" },
): Promise<QueryQuestionsFullResult>;
export async function queryQuestions(
  filters: QueryQuestionsFilters & { detailLevel: "L0" | "L1" | "L2" },
): Promise<QueryQuestionsCompactResult>;
export async function queryQuestions(
  filters?: QueryQuestionsFilters,
): Promise<QueryQuestionsFullResult | QueryQuestionsCompactResult>;
export async function queryQuestions(
  filters: QueryQuestionsFilters = {},
): Promise<QueryQuestionsFullResult | QueryQuestionsCompactResult> {
  const classIds = mergeIdList(filters.classId, filters.classIds);
  const studentIds = mergeIdList(filters.studentId, filters.studentIds);
  const sessionIds = mergeIdList(filters.sessionId, filters.sessionIds);
  const targetClassifications = (() => {
    const set = new Set<ResponseClassification>();
    if (filters.classification) set.add(filters.classification);
    for (const c of filters.classifications ?? []) set.add(c);
    if (filters.hasPromptedCorrect) set.add("prompted_correct");
    return set.size > 0 ? Array.from(set) : undefined;
  })();

  const excludeUsedForStudentIds = mergeIdList(undefined, filters.excludeUsedForStudentIds);
  const excludeSessionIds = mergeIdList(undefined, filters.excludeSessionIds);
  const materialIds = normalizeFilterStrings(filters.materialIds);
  const requiredTags = normalizeFilterStrings(filters.requiredTags);
  const excludedKnowledgeTags = normalizeFilterStrings(filters.excludedKnowledgeTags);
  if (excludedKnowledgeTags && excludedKnowledgeTags.length > 0 && filters.requireVerifiedPrerequisites === false) {
    throw new ServiceError("指定排除前置知识标签时不能关闭完整性核验 (requireVerifiedPrerequisites=false)", 400);
  }
  if (filters.verificationMode === "teacher_only" && filters.requireVerifiedPrerequisites === false) {
    throw new ServiceError("teacher_only 模式不能关闭完整性核验 (requireVerifiedPrerequisites=false)", 400);
  }
  const requireVerifiedPrerequisites = Boolean(
    filters.requireVerifiedPrerequisites
    || (excludedKnowledgeTags && excludedKnowledgeTags.length > 0)
    || filters.verificationMode === "teacher_only",
  );
  const verificationMode: PrerequisiteVerificationMode = filters.verificationMode ?? "any_active";
  const searchNeedle = filters.searchText?.trim().normalize("NFKC").toLowerCase() ?? "";

  const excludedQuestionIds = new Set<string>();
  if (excludeSessionIds) {
    const [respUsed, usageUsed] = await Promise.all([
      prisma.studentQuestionResponse.findMany({
        where: { ...visibleResponses, submissionStatus: "submitted", sessionId: { in: excludeSessionIds } },
        select: { questionId: true },
      }),
      prisma.questionUsageRecord.findMany({
        where: { session: liveSession, sessionId: { in: excludeSessionIds } },
        select: { questionId: true },
      }),
    ]);
    for (const row of respUsed) excludedQuestionIds.add(row.questionId);
    for (const row of usageUsed) excludedQuestionIds.add(row.questionId);
  }

  if (excludeUsedForStudentIds) {
    const [respUsed, enrollments, attendances, metrics] = await Promise.all([
      prisma.studentQuestionResponse.findMany({
        where: { ...visibleResponses, submissionStatus: "submitted", studentId: { in: excludeUsedForStudentIds } },
        select: { questionId: true },
      }),
      prisma.studentClassEnrollment.findMany({
        where: { studentId: { in: excludeUsedForStudentIds }, rosterStatus: "ACTIVE" },
        select: { classId: true, semesterId: true },
      }),
      prisma.attendance.findMany({
        where: { studentId: { in: excludeUsedForStudentIds } },
        select: { sessionId: true },
      }),
      prisma.sessionMetric.findMany({
        where: { studentId: { in: excludeUsedForStudentIds }, sessionId: { not: null } },
        select: { sessionId: true },
      }),
    ]);
    for (const row of respUsed) excludedQuestionIds.add(row.questionId);

    const touchedSessionIds = new Set<string>([
      ...attendances.map((a) => a.sessionId),
      ...metrics.map((m) => m.sessionId).filter((id): id is string => Boolean(id)),
    ]);
    if (enrollments.length > 0) {
      const classSessions = await prisma.classSession.findMany({
        where: {
          OR: enrollments.map((e) => ({ classId: e.classId, semesterId: e.semesterId })),
        },
        select: { id: true },
      });
      for (const s of classSessions) touchedSessionIds.add(s.id);
    }
    if (touchedSessionIds.size > 0) {
      const usageUsed = await prisma.questionUsageRecord.findMany({
        where: { session: liveSession, sessionId: { in: Array.from(touchedSessionIds) } },
        select: { questionId: true },
      });
      for (const row of usageUsed) excludedQuestionIds.add(row.questionId);
    }
  }

  const hasScopeResponseFilter = Boolean(
    classIds || studentIds || sessionIds || filters.dateFrom || filters.dateTo,
  );
  const hasAnyResponseFilter = hasScopeResponseFilter || Boolean(targetClassifications);

  const responseScopeWhere = {
    ...visibleResponses,
    ...(classIds ? { classId: { in: classIds } } : {}),
    ...(studentIds ? { studentId: { in: studentIds } } : {}),
    ...(sessionIds ? { sessionId: { in: sessionIds } } : {}),
    ...(filters.dateFrom || filters.dateTo
      ? {
        occurredAt: {
          ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
          ...(filters.dateTo ? { lte: filters.dateTo } : {}),
        },
      }
      : {}),
  };

  const questions = await prisma.question.findMany({
    where: {
      ...(filters.questionId ? { id: filters.questionId } : {}),
      ...(filters.subject ? { subject: filters.subject } : {}),
      ...(filters.level ? { level: filters.level } : {}),
      ...(hasAnyResponseFilter
        ? {
          responses: {
            some: {
              ...responseScopeWhere,
              ...(targetClassifications ? {
                classification: { in: targetClassifications },
                OR: [{ submissionStatus: "missing" }, { submissionStatus: "submitted", outcome: { not: "ungraded" } }],
              } : {}),
            },
          },
        }
        : {}),
    },
    include: {
      versions: { orderBy: { versionNumber: "asc" } },
      appearances: { include: { material: true }, orderBy: { createdAt: "asc" } },
      annotations: { where: { isActive: true }, orderBy: { createdAt: "asc" } },
      _count: { select: { usageRecords: true } },
      responses: {
        where: responseScopeWhere,
        include: {
          student: { select: { name: true } },
          class: { select: { name: true, code: true } },
          questionVersion: { select: { versionNumber: true } },
          sourceAppearance: {
            select: {
              id: true,
              materialId: true,
              questionNo: true,
              pageStart: true,
              pageEnd: true,
              regionsJson: true,
              material: { select: { title: true } },
            },
          },
        },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "asc" }],
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const textFilteredQuestions = searchNeedle
    ? questions.filter((q) => {
      const versionTexts = q.versions.flatMap((v) => [
        v.sharedStemText ?? "",
        v.stemText,
        v.answerText ?? "",
        v.analysisText ?? "",
      ]);
      const annotationTexts = q.annotations.flatMap((a) => [a.tag, a.description ?? "", a.evidence ?? ""]);
      const appearanceTexts = q.appearances.flatMap((a) => [
        a.questionNo,
        a.sectionTitle ?? "",
        a.material.title,
      ]);
      return [...versionTexts, ...annotationTexts, ...appearanceTexts]
        .some((text) => text.normalize("NFKC").toLowerCase().includes(searchNeedle));
    })
    : questions;

  const allAssetIds = Array.from(
    new Set(
      textFilteredQuestions.flatMap((q) => {
        const cv = q.currentVersionId
          ? q.versions.find((v) => v.id === q.currentVersionId) ?? null
          : q.versions.at(-1) ?? null;
        if (!cv) return [];
        const ids = safeParseJson<string[]>(cv.diagramAssetIdsJson, []);
        if (cv.originalImageAssetId) ids.push(cv.originalImageAssetId);
        return ids;
      }),
    ),
  );
  const [diagramAssetRows, derivAssetRows] = allAssetIds.length > 0
    ? await Promise.all([
      prisma.questionAsset.findMany({
        where: { id: { in: allAssetIds } },
        select: {
          id: true,
          assetKind: true,
          mimeType: true,
          width: true,
          height: true,
          derivedFromAssetId: true,
        },
      }),
      prisma.questionAsset.findMany({
        where: { derivedFromAssetId: { in: allAssetIds }, assetKind: "display_derivative" },
        select: {
          id: true,
          assetKind: true,
          mimeType: true,
          width: true,
          height: true,
          derivedFromAssetId: true,
        },
      }),
    ])
    : [[], []];
  const derivBySourceId = new Map<string, string>();
  for (const d of derivAssetRows) {
    if (d.derivedFromAssetId) {
      derivBySourceId.set(d.derivedFromAssetId, d.id);
    }
  }
  const semanticAssetById = new Map<string, SemanticAssetInfo>();
  for (const row of diagramAssetRows) {
    const derivId = derivBySourceId.get(row.id) ?? null;
    semanticAssetById.set(row.id, {
      id: row.id,
      assetKind: row.assetKind,
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      derivedFromAssetId: row.derivedFromAssetId,
      displayDerivativeAssetId: derivId,
      displayDerivativeReady: Boolean(derivId),
    });
  }

  const excludedSummary: QueryQuestionsExcludedSummary = {
    byUsage: 0,
    byKnowledgeExclusion: 0,
    outsideMaterials: 0,
    unverified: 0,
  };
  const unverifiedQuestions: UnverifiedQuestionItem[] = [];
  const qualifiedQuestions: Array<{
    row: (typeof textFilteredQuestions)[number];
    matchedTags: string[];
    verifiedPrerequisites: Array<{
      tag: string;
      dimension: string;
      source: AnnotationSource;
      evidence: string | null;
    }>;
    verificationTier: PrerequisiteVerificationTier;
    verificationBasis: VerificationBasis | null;
    verification: ReturnType<typeof evaluatePrerequisiteVerification>;
    questionAssets: SemanticAssetInfo[];
  }> = [];

  for (const q of textFilteredQuestions) {
    const currentRow = q.currentVersionId
      ? q.versions.find((v) => v.id === q.currentVersionId) ?? null
      : q.versions.at(-1) ?? null;
    const currentDto = currentRow ? mapVersionDto(currentRow) : null;
    const activeAnnotations = q.annotations;
    const activeAnnotationDtos = activeAnnotations.map(mapAnnotationDto);
    const matchedTags = requiredTags
      ? requiredTags.filter((req) => activeAnnotations.some((ann) => tagMatches(ann.tag, req)))
      : [];
    const matchesAllRequiredTags = !requiredTags || matchedTags.length === requiredTags.length;

    const inMaterials = !materialIds || q.appearances.some((app) => materialIds.includes(app.materialId));
    if (!inMaterials) {
      if (!requiredTags || matchesAllRequiredTags) {
        excludedSummary.outsideMaterials += 1;
      }
      continue;
    }

    if (excludedQuestionIds.has(q.id)) {
      excludedSummary.byUsage += 1;
      continue;
    }

    if (hasExcludedKnowledge(activeAnnotations, currentRow, excludedKnowledgeTags)) {
      excludedSummary.byKnowledgeExclusion += 1;
      continue;
    }

    const questionAssetIds = Array.from(
      new Set([
        ...(currentDto?.diagramAssetIds ?? []),
        ...(currentDto?.originalImageAssetId ? [currentDto.originalImageAssetId] : []),
      ]),
    );
    const questionAssets = questionAssetIds
      .map((id) => semanticAssetById.get(id))
      .filter((a): a is SemanticAssetInfo => Boolean(a));
    const evalResult = evaluatePrerequisiteVerification({
      currentVersion: currentDto,
      annotations: activeAnnotationDtos,
      assets: questionAssets,
      verificationMode,
    });
    const hasBlockingContentGap = evalResult.contentGaps.some((g) =>
      g === "unresolved_formula"
      || g === "missing_diagram_asset"
      || g === "unverified_critical_diagram"
      || g === "unreadable_diagram"
      || g === "prerequisite_check_conflict",
    );

    if (requireVerifiedPrerequisites && !evalResult.eligible) {
      if (
        matchesAllRequiredTags
        || questionTextOrTagsOverlap(activeAnnotations, currentRow, requiredTags)
        || (Boolean(materialIds) && hasBlockingContentGap)
      ) {
        excludedSummary.unverified += 1;
        unverifiedQuestions.push({
          questionId: q.id,
          subject: q.subject,
          level: q.level,
          currentVersionId: q.currentVersionId,
          stemText: currentRow?.stemText ?? null,
          appearances: q.appearances.map(mapAppearanceDto),
          annotations: activeAnnotationDtos,
          reason: evalResult.reason ?? "missing_prerequisite_check",
          missingDimensions: evalResult.missingDimensions,
          contentGaps: evalResult.contentGaps,
        });
      }
      continue;
    }

    if (!matchesAllRequiredTags) {
      continue;
    }

    const fallbackPrerequisites = evalResult.verifiedPrerequisites.length > 0
      ? evalResult.verifiedPrerequisites
      : (verificationMode === "teacher_only"
        ? activeAnnotations.filter((a) => a.source === "teacher")
        : activeAnnotations)
        .filter((a) => isPrerequisiteDimension(a.dimension))
        .map((a) => ({
          tag: a.tag,
          dimension: a.dimension,
          source: AnnotationSourceSchema.parse(a.source),
          evidence: a.evidence,
        }));

    qualifiedQuestions.push({
      row: q,
      matchedTags,
      verifiedPrerequisites: fallbackPrerequisites,
      verificationTier: evalResult.tier,
      verificationBasis: evalResult.verificationBasis,
      verification: evalResult,
      questionAssets,
    });
  }

  const offset = Math.max(0, filters.offset ?? 0);
  const limit = filters.targetCount !== undefined
    ? Math.min(200, Math.max(1, filters.targetCount))
    : Math.min(200, Math.max(1, filters.limit ?? 50));
  const paged = qualifiedQuestions.slice(offset, offset + limit);

  const shortfall: QueryQuestionsShortfall | null = filters.targetCount !== undefined
    && qualifiedQuestions.length < filters.targetCount
    ? {
      requested: filters.targetCount,
      matched: qualifiedQuestions.length,
      gap: filters.targetCount - qualifiedQuestions.length,
      reason: buildShortfallReason(excludedSummary, qualifiedQuestions.length, filters.targetCount),
    }
    : null;

  if (filters.detailLevel === "L0" || filters.detailLevel === "L1" || filters.detailLevel === "L2") {
    const compactItems = paged.map(({ row: q, matchedTags, verifiedPrerequisites, verification, questionAssets }) => {
      const currentRow = q.currentVersionId
        ? q.versions.find((v) => v.id === q.currentVersionId) ?? null
        : q.versions.at(-1) ?? null;
      const scopeResponses = filters.includeResponses
        ? q.responses.map((r) => buildResponseView(r, q.currentVersionId))
        : undefined;
      return projectQuestionForAgent({
        tier: filters.detailLevel!,
        questionId: q.id,
        subject: q.subject,
        level: q.level,
        currentVersion: currentRow ? mapVersionDto(currentRow) : null,
        versions: filters.includeVersionHistory ? q.versions.map(mapVersionDto) : undefined,
        appearances: q.appearances.map(mapAppearanceDto),
        annotations: q.annotations.map(mapAnnotationDto),
        assets: questionAssets,
        responses: scopeResponses,
        verification,
        verifiedPrerequisites,
        matchedTags,
        usageCount: q._count.usageRecords,
        includeAnswerAnalysis: filters.includeAnswerAnalysis,
        includeResponses: filters.includeResponses,
        includeVersionHistory: filters.includeVersionHistory,
      });
    });

    const unverifiedCap = Math.min(50, Math.max(1, filters.limit ?? 20));
    const compactUnverified: CompactUnverifiedQuestionItem[] = unverifiedQuestions
      .slice(0, unverifiedCap)
      .map((u) => {
        const rawStem = u.stemText?.replace(/\s+/g, " ").trim() ?? null;
        const stemPreview = rawStem
          ? (rawStem.length <= 120 ? rawStem : `${rawStem.slice(0, 117)}...`)
          : null;
        return {
          questionId: u.questionId,
          currentVersionId: u.currentVersionId,
          reason: u.reason,
          contentGaps: u.contentGaps,
          missingDimensions: u.missingDimensions,
          stemPreview,
        };
      });

    return {
      total: qualifiedQuestions.length,
      detailLevel: filters.detailLevel,
      items: compactItems,
      unverifiedQuestions: compactUnverified,
      unverifiedTotal: unverifiedQuestions.length,
      unverifiedTruncated: unverifiedQuestions.length > compactUnverified.length,
      shortfall,
      excludedSummary,
    };
  }

  const items: QuestionQueryItem[] = paged.map(({
    row: q,
    matchedTags,
    verifiedPrerequisites,
    verificationTier,
    verificationBasis,
  }) => {
    const currentRow = q.currentVersionId
      ? q.versions.find((v) => v.id === q.currentVersionId) ?? null
      : q.versions.at(-1) ?? null;
    const appearances = q.appearances.map(mapAppearanceDto);
    const scopeResponses = q.responses.map((r) => buildResponseView(r, q.currentVersionId));
    const matchedResponses = targetClassifications
      ? scopeResponses.filter((r) => targetClassifications.includes(r.classification) &&
        (r.submissionStatus === "missing" || (r.submissionStatus === "submitted" && r.outcome !== "ungraded")))
      : scopeResponses;

    return {
      questionId: q.id,
      subject: q.subject,
      level: q.level,
      analysisStatus: QuestionAnalysisStatusSchema.parse(q.analysisStatus),
      currentVersionId: q.currentVersionId,
      currentVersion: currentRow ? mapVersionDto(currentRow) : null,
      appearances,
      annotations: q.annotations.map(mapAnnotationDto),
      matchedResponses,
      responses: scopeResponses,
      comparisonSummary: buildComparisonSummary(scopeResponses),
      evidenceLocators: {
        appearances: appearances.map((a) => ({
          appearanceId: a.id,
          materialId: a.materialId,
          materialTitle: a.materialTitle,
          questionNo: a.questionNo,
          pageStart: a.pageStart,
          pageEnd: a.pageEnd,
          hasCrossPage: a.hasCrossPage,
          hasSharedStem: a.hasSharedStem,
          regions: a.regions,
        })),
        responses: scopeResponses.map((r) => ({
          responseId: r.responseId,
          studentId: r.studentId,
          studentName: r.studentName,
          classification: r.classification,
          initialImageAssetId: r.originalLayer.initialImageAssetId,
          initialLocator: r.originalLayer.initialLocator,
          revisedImageAssetId: r.originalLayer.revisedImageAssetId,
        })),
      },
      selectionEvidence: {
        matchedTags,
        verifiedPrerequisites,
        verificationTier,
        verificationBasis,
        materialAppearances: appearances.map((a) => ({
          materialId: a.materialId,
          materialTitle: a.materialTitle,
          questionNo: a.questionNo,
          pageStart: a.pageStart,
          pageEnd: a.pageEnd,
        })),
        usageCount: q._count.usageRecords,
        usedByExcludedStudents: excludedQuestionIds.has(q.id),
      },
    };
  });

  return {
    total: qualifiedQuestions.length,
    ...(filters.detailLevel === "L3" ? { detailLevel: "L3" as const } : {}),
    items,
    questions: items,
    unverifiedQuestions,
    shortfall,
    excludedSummary,
  };
}

export interface QuestionDetailResponseItem extends QuestionResponseView {
  versionComparison: {
    responseVersionId: string;
    responseVersionNumber: number;
    currentVersionId: string | null;
    currentVersionNumber: number | null;
    isOutdated: boolean;
    notice: string | null;
  };
}

export interface QuestionDetailView {
  id: string;
  subject: string;
  level: string;
  currentVersionId: string | null;
  parentQuestionId: string | null;
  analysisStatus: QuestionAnalysisStatus;
  currentVersion: QuestionVersionDto | null;
  versions: QuestionVersionDto[];
  appearances: QuestionSourceAppearanceDto[];
  annotations: QuestionAnnotationDto[];
  annotationsBySource: {
    ai: QuestionAnnotationDto[];
    teacher: QuestionAnnotationDto[];
    classroom: QuestionAnnotationDto[];
  };
  responses: QuestionDetailResponseItem[];
  assets: QuestionAssetDto[];
  assetIds: string[];
  actualUsageCount: number;
  activeShortlistCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GetQuestionDetailOptions {
  detailLevel?: AgentDetailTier;
  includeResponses?: boolean;
  includeAnswerAnalysis?: boolean;
  includeVersionHistory?: boolean;
}

export interface CompactQuestionDetailView {
  detailLevel: "L0" | "L1" | "L2";
  projection: Record<string, unknown>;
}

export async function getQuestionDetail(
  questionId: string,
  options?: Omit<GetQuestionDetailOptions, "detailLevel"> & { detailLevel?: "L3" },
): Promise<QuestionDetailView>;
export async function getQuestionDetail(
  questionId: string,
  options: GetQuestionDetailOptions & { detailLevel: "L0" | "L1" | "L2" },
): Promise<CompactQuestionDetailView>;
export async function getQuestionDetail(
  questionId: string,
  options?: GetQuestionDetailOptions,
): Promise<QuestionDetailView | CompactQuestionDetailView>;
export async function getQuestionDetail(
  questionId: string,
  options: GetQuestionDetailOptions = {},
): Promise<QuestionDetailView | CompactQuestionDetailView> {
  const question = await prisma.question.findUnique({
    where: { id: questionId },
    include: {
      versions: { orderBy: { versionNumber: "asc" } },
      appearances: { include: { material: true }, orderBy: { createdAt: "asc" } },
      annotations: { orderBy: { createdAt: "asc" } },
      responses: {
        where: visibleResponses,
        include: {
          student: { select: { name: true } },
          class: { select: { name: true, code: true } },
          questionVersion: { select: { versionNumber: true } },
          sourceAppearance: {
            select: {
              id: true,
              materialId: true,
              questionNo: true,
              pageStart: true,
              pageEnd: true,
              regionsJson: true,
              material: { select: { title: true } },
            },
          },
        },
        orderBy: [{ occurredAt: "desc" }, { createdAt: "asc" }],
      },
      _count: {
        select: {
          usageRecords: true,
          shortlistItems: { where: { status: "shortlisted" } },
        },
      },
    },
  });

  if (!question) {
    throw new ServiceError(`题目不存在: ${questionId}`, 404);
  }

  const versions = question.versions.map(mapVersionDto);
  const currentVersion = question.currentVersionId
    ? versions.find((v) => v.id === question.currentVersionId) ?? null
    : versions.at(-1) ?? null;
  const currentVersionNumber = currentVersion?.versionNumber ?? null;

  const annotations = question.annotations.map(mapAnnotationDto);
  const assetIdSet = new Set<string>();
  for (const v of versions) {
    if (v.originalImageAssetId) assetIdSet.add(v.originalImageAssetId);
    for (const id of v.diagramAssetIds) assetIdSet.add(id);
  }
  for (const r of question.responses) {
    if (r.initialImageAssetId) assetIdSet.add(r.initialImageAssetId);
    if (r.revisedImageAssetId) assetIdSet.add(r.revisedImageAssetId);
  }

  const assetIds = Array.from(assetIdSet);
  const rawAssets = assetIds.length > 0
    ? await prisma.questionAsset.findMany({
      where: {
        OR: [
          { id: { in: assetIds } },
          { derivedFromAssetId: { in: assetIds }, assetKind: "display_derivative" },
        ],
      },
      select: {
        id: true,
        assetKind: true,
        mimeType: true,
        sizeBytes: true,
        width: true,
        height: true,
        sha256: true,
        derivedFromAssetId: true,
        derivationMetaJson: true,
        createdAt: true,
      },
    })
    : [];

  const appearances = question.appearances.map(mapAppearanceDto);
  const assetDtos = rawAssets.map(toQuestionAssetDto);

  if (options.detailLevel === "L0" || options.detailLevel === "L1" || options.detailLevel === "L2") {
    const compactResponses = options.includeResponses
      ? question.responses.map((row) => buildResponseView(row, question.currentVersionId))
      : undefined;
    const projection = projectQuestionForAgent({
      tier: options.detailLevel,
      questionId: question.id,
      subject: question.subject,
      level: question.level,
      currentVersion,
      versions: options.includeVersionHistory ? versions : undefined,
      appearances,
      annotations,
      assets: assetDtos,
      responses: compactResponses,
      usageCount: question._count.usageRecords,
      includeAnswerAnalysis: options.includeAnswerAnalysis,
      includeResponses: options.includeResponses,
      includeVersionHistory: options.includeVersionHistory,
    });
    return {
      detailLevel: options.detailLevel,
      projection,
    };
  }

  const responses: QuestionDetailResponseItem[] = question.responses.map((row) => {
    const view = buildResponseView(row, question.currentVersionId);
    const isOutdated = question.currentVersionId !== null
      && row.questionVersionId !== question.currentVersionId;
    return {
      ...view,
      versionComparison: {
        responseVersionId: row.questionVersionId,
        responseVersionNumber: view.questionVersionNumber,
        currentVersionId: question.currentVersionId,
        currentVersionNumber,
        isOutdated,
        notice: isOutdated && currentVersionNumber !== null
          ? `作答对应 v${view.questionVersionNumber}，当前题面为 v${currentVersionNumber}`
          : null,
      },
    };
  });

  return {
    id: question.id,
    subject: question.subject,
    level: question.level,
    currentVersionId: question.currentVersionId,
    parentQuestionId: question.parentQuestionId,
    analysisStatus: QuestionAnalysisStatusSchema.parse(question.analysisStatus),
    currentVersion,
    versions,
    appearances,
    annotations,
    annotationsBySource: {
      ai: annotations.filter((a) => a.source === "ai"),
      teacher: annotations.filter((a) => a.source === "teacher"),
      classroom: annotations.filter((a) => a.source === "classroom"),
    },
    responses,
    assets: assetDtos,
    assetIds,
    actualUsageCount: question._count.usageRecords,
    activeShortlistCount: question._count.shortlistItems,
    createdAt: question.createdAt.toISOString(),
    updatedAt: question.updatedAt.toISOString(),
  };
}

export interface StudentQuestionSeenEntry {
  studentId: string;
  studentName: string;
  seenStatus: "seen" | "no_record";
  source: "response" | "usage_record" | null;
  lastClassification: ResponseClassification | null;
  occurredAt: string | null;
  sessionId: string | null;
  displayLabel: string;
}

export interface ShortlistItemDto {
  id: string;
  targetSessionId: string;
  questionId: string;
  pinnedVersionId: string | null;
  status: "shortlisted" | "removed";
  sortOrder: number;
  selectionReason: string | null;
  selectionSourceRef: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapShortlistItemDto(row: {
  id: string;
  targetSessionId: string;
  questionId: string;
  pinnedVersionId: string | null;
  status: string;
  sortOrder: number;
  selectionReason: string | null;
  selectionSourceRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ShortlistItemDto {
  return {
    id: row.id,
    targetSessionId: row.targetSessionId,
    questionId: row.questionId,
    pinnedVersionId: row.pinnedVersionId,
    status: row.status as "shortlisted" | "removed",
    sortOrder: row.sortOrder,
    selectionReason: row.selectionReason,
    selectionSourceRef: row.selectionSourceRef,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function computeQuestionSeenSummary(
  questionId: string,
  targetSession: { id: string; semesterId: string; classId: string | null },
  explicitStudentIds?: string[],
): Promise<StudentQuestionSeenEntry[]> {
  const targetStudents: Array<{ id: string; name: string }> = [];

  if (explicitStudentIds && explicitStudentIds.length > 0) {
    const rows = await prisma.student.findMany({
      where: { id: { in: explicitStudentIds } },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    targetStudents.push(...rows);
  } else {
    const enrollments = await prisma.studentClassEnrollment.findMany({
      where: {
        semesterId: targetSession.semesterId,
        ...(targetSession.classId ? { classId: targetSession.classId } : {}),
        rosterStatus: "ACTIVE",
      },
      include: { student: { select: { id: true, name: true } } },
    });
    const seenIds = new Set<string>();
    for (const e of enrollments) {
      if (!seenIds.has(e.student.id)) {
        seenIds.add(e.student.id);
        targetStudents.push(e.student);
      }
    }
    targetStudents.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  if (targetStudents.length === 0) {
    return [];
  }

  const studentIds = targetStudents.map((s) => s.id);
  const [responses, usageRecords] = await Promise.all([
    prisma.studentQuestionResponse.findMany({
      where: { ...visibleResponses, questionId, studentId: { in: studentIds }, submissionStatus: "submitted" },
      select: { studentId: true, classification: true, occurredAt: true, sessionId: true },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    }),
    prisma.questionUsageRecord.findMany({
      where: { questionId, session: liveSession },
      include: {
        session: {
          select: {
            id: true,
            classId: true,
            semesterId: true,
            attendances: {
              where: { studentId: { in: studentIds } },
              select: { studentId: true },
            },
            sessionMetrics: {
              where: { studentId: { in: studentIds } },
              select: { studentId: true },
            },
          },
        },
      },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    }),
  ]);

  const latestResponseByStudent = new Map<string, (typeof responses)[number]>();
  for (const r of responses) {
    if (!latestResponseByStudent.has(r.studentId)) {
      latestResponseByStudent.set(r.studentId, r);
    }
  }

  const latestUsageByStudent = new Map<string, { occurredAt: string; sessionId: string | null }>();
  for (const usage of usageRecords) {
    if (!usage.session) continue;
    const touchedIds = new Set<string>([
      ...usage.session.attendances.map((a) => a.studentId),
      ...usage.session.sessionMetrics.map((m) => m.studentId),
    ]);
    for (const sid of touchedIds) {
      if (!latestUsageByStudent.has(sid)) {
        latestUsageByStudent.set(sid, { occurredAt: usage.occurredAt, sessionId: usage.sessionId });
      }
    }
  }

  return targetStudents.map((student) => {
    const resp = latestResponseByStudent.get(student.id);
    if (resp) {
      return {
        studentId: student.id,
        studentName: student.name,
        seenStatus: "seen" as const,
        source: "response" as const,
        lastClassification: ResponseClassificationSchema.parse(resp.classification),
        occurredAt: resp.occurredAt,
        sessionId: resp.sessionId,
        displayLabel: "已查到作答记录",
      };
    }

    const usage = latestUsageByStudent.get(student.id);
    if (usage) {
      return {
        studentId: student.id,
        studentName: student.name,
        seenStatus: "seen" as const,
        source: "usage_record" as const,
        lastClassification: null,
        occurredAt: usage.occurredAt,
        sessionId: usage.sessionId,
        displayLabel: "已查到课堂使用记录",
      };
    }

    return {
      studentId: student.id,
      studentName: student.name,
      seenStatus: "no_record" as const,
      source: null,
      lastClassification: null,
      occurredAt: null,
      sessionId: null,
      displayLabel: "未查到记录",
    };
  });
}

export async function shortlistQuestionForSession(input: {
  targetSessionId: string;
  questionId: string;
  pinnedVersionId?: string | null;
  selectionReason?: string | null;
  selectionSourceRef?: string | null;
  studentIds?: string[];
}): Promise<{
  item: ShortlistItemDto;
  seenSummary: StudentQuestionSeenEntry[];
  actualUsageCount: number;
}> {
  if (input.selectionSourceRef) {
    // A selection can justify a new practice question that was not in the report.
    const { resolveReportSelectionSnapshot } = await import("./question-matrix-service");
    await resolveReportSelectionSnapshot(input.selectionSourceRef);
  }
  const [session, question] = await Promise.all([
    prisma.classSession.findUnique({
      where: { id: input.targetSessionId, ...liveSession },
      select: { id: true, semesterId: true, classId: true },
    }),
    prisma.question.findUnique({
      where: { id: input.questionId },
      select: { id: true, currentVersionId: true },
    }),
  ]);

  if (!session) {
    throw new ServiceError(`目标课次不存在: ${input.targetSessionId}`, 404);
  }
  if (!question) {
    throw new ServiceError(`题目不存在: ${input.questionId}`, 404);
  }

  const pinnedVersionId = input.pinnedVersionId ?? question.currentVersionId ?? null;
  if (pinnedVersionId) {
    const version = await prisma.questionVersion.findUnique({
      where: { id: pinnedVersionId },
      select: { id: true, questionId: true },
    });
    if (!version || version.questionId !== question.id) {
      throw new ServiceError("指定版本不存在或不属于该题目", 400);
    }
  }

  const upserted = await prisma.$transaction(async (tx) => {
    const existing = await tx.lessonQuestionShortlistItem.findUnique({
      where: {
        targetSessionId_questionId: {
          targetSessionId: session.id,
          questionId: question.id,
        },
      },
      select: { id: true, status: true, sortOrder: true },
    });

    let nextSortOrder: number;
    if (existing && existing.status === "shortlisted" && existing.sortOrder > 0) {
      nextSortOrder = existing.sortOrder;
    } else {
      const agg = await tx.lessonQuestionShortlistItem.aggregate({
        where: { targetSessionId: session.id, status: "shortlisted" },
        _max: { sortOrder: true },
      });
      nextSortOrder = (agg._max.sortOrder ?? 0) + 1;
    }

    return tx.lessonQuestionShortlistItem.upsert({
      where: {
        targetSessionId_questionId: {
          targetSessionId: session.id,
          questionId: question.id,
        },
      },
      create: {
        targetSessionId: session.id,
        questionId: question.id,
        pinnedVersionId,
        status: "shortlisted",
        sortOrder: nextSortOrder,
        selectionReason: input.selectionReason ?? null,
        selectionSourceRef: input.selectionSourceRef ?? null,
      },
      update: {
        pinnedVersionId,
        status: "shortlisted",
        sortOrder: nextSortOrder,
        selectionReason: input.selectionReason ?? null,
        selectionSourceRef: input.selectionSourceRef ?? null,
      },
    });
  });

  const [seenSummary, actualUsageCount] = await Promise.all([
    computeQuestionSeenSummary(question.id, session, input.studentIds),
    prisma.questionUsageRecord.count({ where: { questionId: question.id } }),
  ]);

  return {
    item: mapShortlistItemDto(upserted),
    seenSummary,
    actualUsageCount,
  };
}

export interface SessionQuestionShortlistEntry {
  item: ShortlistItemDto;
  question: {
    id: string;
    subject: string;
    level: string;
    currentVersionId: string | null;
    stemText: string | null;
    appearances: QuestionSourceAppearanceDto[];
  };
  seenSummary: StudentQuestionSeenEntry[];
  actualUsageCount: number;
}

export interface SessionQuestionShortlistView {
  targetSessionId: string;
  items: SessionQuestionShortlistEntry[];
}

export async function getSessionQuestionShortlist(targetSessionId: string): Promise<SessionQuestionShortlistView> {
  const session = await prisma.classSession.findUnique({
    where: { id: targetSessionId, ...liveSession },
    select: { id: true, semesterId: true, classId: true },
  });
  if (!session) {
    throw new ServiceError(`目标课次不存在: ${targetSessionId}`, 404);
  }

  const rows = await prisma.lessonQuestionShortlistItem.findMany({
    where: { targetSessionId, status: "shortlisted" },
    include: {
      question: {
        include: {
          versions: { orderBy: { versionNumber: "asc" } },
          appearances: { include: { material: true }, orderBy: { createdAt: "asc" } },
          _count: { select: { usageRecords: true } },
        },
      },
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });

  const items = await Promise.all(
    rows.map(async (row) => {
      const targetVersion = (row.pinnedVersionId
        ? row.question.versions.find((v) => v.id === row.pinnedVersionId)
        : null)
        ?? (row.question.currentVersionId
          ? row.question.versions.find((v) => v.id === row.question.currentVersionId)
          : null)
        ?? row.question.versions.at(-1)
        ?? null;

      const seenSummary = await computeQuestionSeenSummary(row.questionId, session);
      return {
        item: mapShortlistItemDto(row),
        question: {
          id: row.question.id,
          subject: row.question.subject,
          level: row.question.level,
          currentVersionId: row.question.currentVersionId,
          stemText: targetVersion?.stemText ?? null,
          appearances: row.question.appearances.map(mapAppearanceDto),
        },
        seenSummary,
        actualUsageCount: row.question._count.usageRecords,
      };
    }),
  );

  return { targetSessionId, items };
}

export async function removeShortlistedQuestion(input: {
  targetSessionId: string;
  questionId: string;
}): Promise<ShortlistItemDto> {
  const existing = await prisma.lessonQuestionShortlistItem.findUnique({
    where: {
      targetSessionId_questionId: {
        targetSessionId: input.targetSessionId,
        questionId: input.questionId,
      },
    },
  });
  if (!existing) {
    throw new ServiceError("备选清单中未找到该题目", 404);
  }

  const updated = await prisma.lessonQuestionShortlistItem.update({
    where: { id: existing.id },
    data: { status: "removed" },
  });

  return mapShortlistItemDto(updated);
}

export async function reorderSessionShortlist(input: {
  targetSessionId: string;
  orderedQuestionIds: string[];
}): Promise<SessionQuestionShortlistView> {
  const session = await prisma.classSession.findUnique({
    where: { id: input.targetSessionId, ...liveSession },
    select: { id: true },
  });
  if (!session) {
    throw new ServiceError(`目标课次不存在: ${input.targetSessionId}`, 404);
  }

  const orderedIds = input.orderedQuestionIds.map((qId) => qId.trim()).filter(Boolean);
  if (orderedIds.length !== input.orderedQuestionIds.length || new Set(orderedIds).size !== orderedIds.length) {
    throw new ServiceError("排序题目列表包含空值或重复题目 ID", 400);
  }

  await prisma.$transaction(async (tx) => {
    const activeItems = await tx.lessonQuestionShortlistItem.findMany({
      where: { targetSessionId: session.id, status: "shortlisted" },
      select: { id: true, questionId: true },
    });
    const activeByQuestionId = new Map(activeItems.map((item) => [item.questionId, item.id]));
    if (
      activeByQuestionId.size !== orderedIds.length
      || orderedIds.some((qId) => !activeByQuestionId.has(qId))
    ) {
      throw new ServiceError("排序题目列表与当前备选清单有效题目不一致，请刷新后重试", 409);
    }

    for (let idx = 0; idx < orderedIds.length; idx += 1) {
      const itemId = activeByQuestionId.get(orderedIds[idx]!)!;
      await tx.lessonQuestionShortlistItem.update({
        where: { id: itemId },
        data: { sortOrder: idx + 1 },
      });
    }
  });

  return getSessionQuestionShortlist(session.id);
}

export async function replaceShortlistedQuestion(input: {
  targetSessionId: string;
  removeQuestionId: string;
  newQuestionId: string;
  pinnedVersionId?: string | null;
  selectionReason?: string | null;
  selectionSourceRef?: string | null;
}): Promise<SessionQuestionShortlistView & {
  replaced: {
    removeQuestionId: string;
    newQuestionId: string;
    sortOrder: number;
  };
}> {
  if (input.removeQuestionId === input.newQuestionId) {
    throw new ServiceError("替换后的题目不能与原题目相同", 400);
  }
  if (input.selectionSourceRef) {
    const { resolveReportSelectionSnapshot } = await import("./question-matrix-service");
    await resolveReportSelectionSnapshot(input.selectionSourceRef);
  }

  const [session, newQuestion] = await Promise.all([
    prisma.classSession.findUnique({
      where: { id: input.targetSessionId, ...liveSession },
      select: { id: true },
    }),
    prisma.question.findUnique({
      where: { id: input.newQuestionId },
      select: { id: true, currentVersionId: true },
    }),
  ]);
  if (!session) {
    throw new ServiceError(`目标课次不存在: ${input.targetSessionId}`, 404);
  }
  if (!newQuestion) {
    throw new ServiceError(`题目不存在: ${input.newQuestionId}`, 404);
  }

  const pinnedVersionId = input.pinnedVersionId ?? newQuestion.currentVersionId ?? null;
  if (pinnedVersionId) {
    const version = await prisma.questionVersion.findUnique({
      where: { id: pinnedVersionId },
      select: { id: true, questionId: true },
    });
    if (!version || version.questionId !== newQuestion.id) {
      throw new ServiceError("指定版本不存在或不属于该题目", 400);
    }
  }

  const assignedSortOrder = await prisma.$transaction(async (tx) => {
    const removeItem = await tx.lessonQuestionShortlistItem.findUnique({
      where: {
        targetSessionId_questionId: {
          targetSessionId: session.id,
          questionId: input.removeQuestionId,
        },
      },
    });
    if (!removeItem || removeItem.status !== "shortlisted") {
      throw new ServiceError("备选清单中未找到待替换的有效题目", 404);
    }

    const existingNew = await tx.lessonQuestionShortlistItem.findUnique({
      where: {
        targetSessionId_questionId: {
          targetSessionId: session.id,
          questionId: newQuestion.id,
        },
      },
      select: { id: true, status: true },
    });
    if (existingNew && existingNew.status === "shortlisted") {
      throw new ServiceError("目标替换题目已在当前备选清单中", 409);
    }

    let targetSortOrder = removeItem.sortOrder;
    if (targetSortOrder <= 0) {
      const orderedActive = await tx.lessonQuestionShortlistItem.findMany({
        where: { targetSessionId: session.id, status: "shortlisted" },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      });
      const idx = orderedActive.findIndex((item) => item.id === removeItem.id);
      targetSortOrder = idx >= 0 ? idx + 1 : 1;
    }

    const removed = await tx.lessonQuestionShortlistItem.updateMany({
      where: { id: removeItem.id, status: "shortlisted" },
      data: { status: "removed" },
    });
    if (removed.count !== 1) {
      throw new ServiceError("原备选题目状态已变化，请刷新后重试", 409);
    }

    await tx.lessonQuestionShortlistItem.upsert({
      where: {
        targetSessionId_questionId: {
          targetSessionId: session.id,
          questionId: newQuestion.id,
        },
      },
      create: {
        targetSessionId: session.id,
        questionId: newQuestion.id,
        pinnedVersionId,
        status: "shortlisted",
        sortOrder: targetSortOrder,
        selectionReason: input.selectionReason ?? null,
        selectionSourceRef: input.selectionSourceRef ?? null,
      },
      update: {
        pinnedVersionId,
        status: "shortlisted",
        sortOrder: targetSortOrder,
        selectionReason: input.selectionReason ?? null,
        selectionSourceRef: input.selectionSourceRef ?? null,
      },
    });

    return targetSortOrder;
  });

  const updated = await getSessionQuestionShortlist(session.id);
  return {
    ...updated,
    replaced: {
      removeQuestionId: input.removeQuestionId,
      newQuestionId: newQuestion.id,
      sortOrder: assignedSortOrder,
    },
  };
}
