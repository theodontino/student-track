import { createHash } from "node:crypto";
import {
  AnnotationSourceSchema,
  QuestionAnalysisStatusSchema,
  QuestionChangeKindSchema,
  QuestionCreatedBySchema,
  QuestionDetailDtoSchema,
  RegionRectSchema,
  type AnnotationSource,
  type QuestionAnalysisStatus,
  type QuestionAnnotationDto,
  type QuestionChangeKind,
  type QuestionCreatedBy,
  type QuestionDetailDto,
  type QuestionSourceAppearanceDto,
  type QuestionVersionDto,
  type RegionRect,
  type SourceKind,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import {
  detectStudentAnswerLeakMarkers,
  inferSourceKindFromMime,
  normalizeQuestionNo,
  parseSourceMaterial,
  type ParsedPageInfo,
  type ParsedQuestionCandidate,
  type ParsedSourceMaterial,
} from "@/lib/question-bank/paper-parser";
import { cropRegion, stitchVertical, storeQuestionAsset } from "@/services/question-asset-storage";

export class StudentAnswerLeakError extends Error {
  readonly markers: string[];

  constructor(message: string, markers: string[] = []) {
    super(message);
    this.name = "StudentAnswerLeakError";
    this.markers = markers;
  }
}

export interface StoredMaterialPagesMeta {
  version: number;
  needsManualRegion: boolean;
  manualRegionReason: string | null;
  pageRasterAssetIds: string[];
  embeddedImageAssetMap: Record<string, string>;
  pages: ParsedPageInfo[];
  questions: ParsedQuestionCandidate[];
}

export interface IngestSourceMaterialInput {
  title: string;
  sourceKind?: SourceKind;
  mimeType: string;
  buffer: Buffer;
  pageImages?: Buffer[];
  originNote?: string;
  usageScope?: string;
}

export interface IngestSourceMaterialResult {
  material: {
    id: string;
    sha256: string;
    title: string;
    sourceKind: SourceKind;
    fileAssetId: string;
    mimeType: string;
    pageCount: number;
    usageScope: string;
    originNote: string | null;
    createdAt: string;
  };
  parsed: ParsedSourceMaterial;
  pageRasterAssetIds: string[];
  embeddedImageAssetMap: Record<string, string>;
  deduplicated: boolean;
}

export type StudentAnswerLeakCheckFn = (payload: {
  sharedStemText: string | null;
  stemText: string;
  answerText: string | null;
  analysisText: string | null;
}) => void;

export interface CaptureQuestionFromMaterialInput {
  materialId: string;
  questionNo?: string;
  region?: RegionRect;
  regions?: RegionRect[];
  forceManualRegion?: boolean;
  targetQuestionId?: string;
  subject?: string;
  level?: string;
  sectionTitle?: string;
  maxScore?: number;
  sharedStemOverride?: string | null;
  stemOverride?: string;
  optionsOverride?: string[];
  answerOverride?: string | null;
  analysisOverride?: string | null;
  diagramAssetIds?: string[];
  createdBy?: QuestionCreatedBy;
  studentAnswerLeakCheck?: StudentAnswerLeakCheckFn;
}

export type CaptureQuestionResult =
  | {
      status: "needs_manual_region";
      draftId: string;
      materialId: string;
      questionNo: string;
      reason: string;
      pages: ParsedPageInfo[];
    }
  | {
      status: "captured";
      deduplicated: boolean;
      question: QuestionDetailDto;
      version: QuestionVersionDto;
      appearance: QuestionSourceAppearanceDto;
    };

function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function detectImageMime(buffer: Buffer): string {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buffer.toString("utf8", 0, 256).includes("<svg")) return "image/svg+xml";
  return "image/png";
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

export function parseStoredMaterialMeta(pagesJson: string): StoredMaterialPagesMeta {
  try {
    const parsed = JSON.parse(pagesJson) as Partial<StoredMaterialPagesMeta>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        version: parsed.version ?? 1,
        needsManualRegion: Boolean(parsed.needsManualRegion),
        manualRegionReason: parsed.manualRegionReason ?? null,
        pageRasterAssetIds: Array.isArray(parsed.pageRasterAssetIds) ? parsed.pageRasterAssetIds : [],
        embeddedImageAssetMap: parsed.embeddedImageAssetMap && typeof parsed.embeddedImageAssetMap === "object" ? parsed.embeddedImageAssetMap : {},
        pages: Array.isArray(parsed.pages) ? parsed.pages : [],
        questions: Array.isArray(parsed.questions) ? parsed.questions : [],
      };
    }
  } catch {
    // ignore malformed json
  }
  return { version: 1, needsManualRegion: false, manualRegionReason: null, pageRasterAssetIds: [], embeddedImageAssetMap: {}, pages: [], questions: [] };
}

export async function assertCleanQuestionContent(payload: {
  sharedStemText: string | null;
  stemText: string;
  answerText: string | null;
  analysisText: string | null;
  assetIds?: string[];
  customCheck?: StudentAnswerLeakCheckFn;
  assetClient?: Pick<typeof prisma, "questionAsset">;
}): Promise<void> {
  const markers = [
    ...detectStudentAnswerLeakMarkers(payload.sharedStemText ?? ""),
    ...detectStudentAnswerLeakMarkers(payload.stemText),
  ];
  if (markers.length > 0) {
    throw new StudentAnswerLeakError("题干或共用题干包含疑似学生作答标记，禁止混入干净题面", markers);
  }
  if (payload.customCheck) {
    payload.customCheck({
      sharedStemText: payload.sharedStemText,
      stemText: payload.stemText,
      answerText: payload.answerText,
      analysisText: payload.analysisText,
    });
  }
  const uniqueAssetIds = [...new Set((payload.assetIds ?? []).filter(Boolean))];
  if (uniqueAssetIds.length > 0) {
    const db = payload.assetClient ?? prisma;
    const assets = await db.questionAsset.findMany({
      where: { id: { in: uniqueAssetIds } },
      select: { id: true, assetKind: true },
    });
    const leaked = assets.filter((a) => a.assetKind === "response_crop");
    if (leaked.length > 0) {
      throw new StudentAnswerLeakError("禁止将学生作答截图 (response_crop) 绑定为题目原图", leaked.map((a) => a.id));
    }
  }
}

export function toQuestionVersionDto(row: {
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
    options: parseJsonArray<string>(row.optionsJson),
    answerText: row.answerText,
    analysisText: row.analysisText,
    analysisStatus: QuestionAnalysisStatusSchema.parse(row.analysisStatus),
    originalImageAssetId: row.originalImageAssetId,
    diagramAssetIds: parseJsonArray<string>(row.diagramAssetIdsJson),
    createdBy: QuestionCreatedBySchema.parse(row.createdBy),
    changeNote: row.changeNote,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toQuestionAppearanceDto(row: {
  id: string;
  materialId: string;
  questionId: string;
  locatorFingerprint: string;
  questionNo: string;
  sectionTitle: string | null;
  pageStart: number;
  pageEnd: number;
  hasCrossPage: boolean;
  hasSharedStem: boolean;
  regionsJson: string;
  maxScore: number | null;
  createdAt: Date;
  material: { title: string; sourceKind: string; usageScope: string };
}): QuestionSourceAppearanceDto {
  return {
    id: row.id,
    materialId: row.materialId,
    materialTitle: row.material.title,
    sourceKind: row.material.sourceKind as SourceKind,
    usageScope: row.material.usageScope,
    questionId: row.questionId,
    locatorFingerprint: row.locatorFingerprint,
    questionNo: row.questionNo,
    sectionTitle: row.sectionTitle,
    pageStart: row.pageStart,
    pageEnd: row.pageEnd,
    hasCrossPage: row.hasCrossPage,
    hasSharedStem: row.hasSharedStem,
    regions: parseJsonArray<RegionRect>(row.regionsJson),
    maxScore: row.maxScore,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toQuestionAnnotationDto(row: {
  id: string;
  questionId: string;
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

export async function getQuestionDetail(questionId: string): Promise<QuestionDetailDto | null> {
  const row = await prisma.question.findUnique({
    where: { id: questionId },
    include: {
      versions: { orderBy: { versionNumber: "asc" } },
      appearances: { include: { material: true }, orderBy: { createdAt: "asc" } },
      annotations: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!row) return null;
  const versions = row.versions.map(toQuestionVersionDto);
  const currentVersion = versions.find((v) => v.id === row.currentVersionId) ?? versions[versions.length - 1] ?? null;
  return QuestionDetailDtoSchema.parse({
    id: row.id,
    subject: row.subject,
    level: row.level,
    currentVersionId: row.currentVersionId,
    parentQuestionId: row.parentQuestionId,
    analysisStatus: QuestionAnalysisStatusSchema.parse(row.analysisStatus),
    currentVersion,
    versions,
    appearances: row.appearances.map(toQuestionAppearanceDto),
    annotations: row.annotations.map(toQuestionAnnotationDto),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export async function ingestSourceMaterial(
  input: IngestSourceMaterialInput,
): Promise<IngestSourceMaterialResult> {
  const sha256 = sha256Hex(input.buffer);
  const existing = await prisma.sourceMaterial.findUnique({ where: { sha256 } });
  if (existing) {
    const meta = parseStoredMaterialMeta(existing.pagesJson);
    return {
      material: {
        id: existing.id,
        sha256: existing.sha256,
        title: existing.title,
        sourceKind: existing.sourceKind as SourceKind,
        fileAssetId: existing.fileAssetId,
        mimeType: existing.mimeType,
        pageCount: existing.pageCount,
        usageScope: existing.usageScope,
        originNote: existing.originNote,
        createdAt: existing.createdAt.toISOString(),
      },
      parsed: {
        title: existing.title,
        sourceKind: existing.sourceKind as SourceKind,
        pageCount: existing.pageCount,
        needsManualRegion: meta.needsManualRegion,
        manualRegionReason: meta.manualRegionReason,
        pages: meta.pages,
        questions: meta.questions,
        embeddedImages: [],
        leakedMarkersFound: [],
      },
      pageRasterAssetIds: meta.pageRasterAssetIds,
      embeddedImageAssetMap: meta.embeddedImageAssetMap,
      deduplicated: true,
    };
  }

  const inferredKind = input.sourceKind ?? inferSourceKindFromMime(input.mimeType);
  const fileAsset = await storeQuestionAsset(input.buffer, "source_material", input.mimeType);
  const parsed = await parseSourceMaterial({
    buffer: input.buffer,
    mimeType: input.mimeType,
    title: input.title,
    pageImages: input.pageImages,
  });

  const pageRasterAssetIds: string[] = [];
  if (input.pageImages && input.pageImages.length > 0) {
    for (const pageBuf of input.pageImages) {
      const rasterAsset = await storeQuestionAsset(pageBuf, "page_raster", detectImageMime(pageBuf));
      pageRasterAssetIds.push(rasterAsset.id);
    }
  } else if (inferredKind === "image") {
    pageRasterAssetIds.push(fileAsset.id);
  }

  const embeddedImageAssetMap: Record<string, string> = {};
  for (const img of parsed.embeddedImages) {
    const asset = await storeQuestionAsset(img.buffer, "diagram_crop", img.mimeType);
    embeddedImageAssetMap[img.key] = asset.id;
  }

  const pagesMeta: StoredMaterialPagesMeta = {
    version: 1,
    needsManualRegion: parsed.needsManualRegion,
    manualRegionReason: parsed.manualRegionReason,
    pageRasterAssetIds,
    embeddedImageAssetMap,
    pages: parsed.pages,
    questions: parsed.questions,
  };

  const created = await prisma.sourceMaterial.upsert({
    where: { sha256 },
    create: {
      sha256,
      title: input.title,
      sourceKind: inferredKind,
      fileAssetId: fileAsset.id,
      mimeType: input.mimeType,
      pageCount: Math.max(1, parsed.pageCount),
      usageScope: input.usageScope ?? "private_teaching",
      originNote: input.originNote ?? null,
      pagesJson: JSON.stringify(pagesMeta),
    },
    update: {},
  });

  return {
    material: {
      id: created.id,
      sha256: created.sha256,
      title: created.title,
      sourceKind: created.sourceKind as SourceKind,
      fileAssetId: created.fileAssetId,
      mimeType: created.mimeType,
      pageCount: created.pageCount,
      usageScope: created.usageScope,
      originNote: created.originNote,
      createdAt: created.createdAt.toISOString(),
    },
    parsed,
    pageRasterAssetIds,
    embeddedImageAssetMap,
    deduplicated: false,
  };
}

function canonicalRegionsKey(regions: RegionRect[]): string {
  return regions
    .map((r) => `${r.page ?? 1}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`)
    .join("|");
}

async function cropAndStitchRegions(
  regions: RegionRect[],
  pageRasterAssetIds: string[],
  defaultPage: number,
): Promise<string | null> {
  if (regions.length === 0 || pageRasterAssetIds.length === 0) return null;
  const croppedIds: string[] = [];
  for (const rect of regions) {
    const pageNum = rect.page ?? defaultPage;
    const rasterId = pageRasterAssetIds[pageNum - 1];
    if (!rasterId) continue;
    const cropped = await cropRegion(rasterId, rect, "question_crop");
    croppedIds.push(cropped.id);
  }
  if (croppedIds.length === 0) return null;
  if (croppedIds.length === 1) return croppedIds[0];
  const stitched = await stitchVertical(croppedIds, "question_crop");
  return stitched.id;
}

function findCandidate(questions: ParsedQuestionCandidate[], rawQuestionNo?: string): ParsedQuestionCandidate | null {
  if (!rawQuestionNo) return null;
  const target = normalizeQuestionNo(rawQuestionNo);
  return questions.find((q) => normalizeQuestionNo(q.questionNo) === target || q.questionNo === rawQuestionNo.trim()) ?? null;
}

async function executeCapture(
  input: CaptureQuestionFromMaterialInput,
  material: { id: string; sourceKind: string; pagesJson: string },
  meta: StoredMaterialPagesMeta,
  candidate: ParsedQuestionCandidate | null,
  finalRegions: RegionRect[],
  normalizedNo: string,
): Promise<CaptureQuestionResult> {
  const validRegions = finalRegions.map((r) => RegionRectSchema.parse(r));
  const pageNums = validRegions.map((r) => r.page ?? candidate?.pageStart ?? 1);
  const pageStart = candidate ? candidate.pageStart : (pageNums.length > 0 ? Math.min(...pageNums) : 1);
  const pageEnd = candidate ? candidate.pageEnd : (pageNums.length > 0 ? Math.max(...pageNums) : 1);
  const hasExplicitRegions = Boolean(input.regions?.length || input.region);

  const locatorFingerprint = candidate && !hasExplicitRegions
    ? `q:${candidate.questionNo}:s${candidate.sectionIdx}:p${candidate.pageStart}-${candidate.pageEnd}`
    : normalizedNo && validRegions.length > 0
      ? `q:${normalizedNo}:r:${canonicalRegionsKey(validRegions)}`
      : normalizedNo
        ? `q:${normalizedNo}`
        : `r:${canonicalRegionsKey(validRegions)}`;

  const existingAppearance = await prisma.questionSourceAppearance.findUnique({
    where: { materialId_locatorFingerprint: { materialId: material.id, locatorFingerprint } },
    include: { material: true },
  });
  if (existingAppearance) {
    const question = await getQuestionDetail(existingAppearance.questionId);
    if (!question || !question.currentVersion) {
      throw new Error(`Existing appearance points to missing question: ${existingAppearance.questionId}`);
    }
    return {
      status: "captured",
      deduplicated: true,
      question,
      version: question.currentVersion,
      appearance: toQuestionAppearanceDto(existingAppearance),
    };
  }

  const sharedStemText = input.sharedStemOverride !== undefined
    ? input.sharedStemOverride
    : (candidate?.sharedStemText ?? null);
  const stemText = (input.stemOverride ?? candidate?.stemText ?? "").trim()
    || (validRegions.length > 0 ? `[图像题目 ${normalizedNo || locatorFingerprint}]` : "");
  const options = input.optionsOverride ?? candidate?.options ?? [];
  const answerText = input.answerOverride !== undefined ? input.answerOverride : (candidate?.answerText ?? null);
  const analysisText = input.analysisOverride !== undefined ? input.analysisOverride : (candidate?.analysisText ?? null);
  const analysisStatus: QuestionAnalysisStatus = analysisText && analysisText.trim() ? "complete" : "pending_supplement";

  const mappedDiagrams = (candidate?.diagramRefs ?? [])
    .map((ref) => meta.embeddedImageAssetMap[ref])
    .filter((id): id is string => Boolean(id));
  const diagramAssetIds = [...new Set([...(input.diagramAssetIds ?? []), ...mappedDiagrams])];
  const originalImageAssetId = await cropAndStitchRegions(validRegions, meta.pageRasterAssetIds, pageStart);

  await assertCleanQuestionContent({
    sharedStemText,
    stemText,
    answerText,
    analysisText,
    assetIds: [originalImageAssetId ?? "", ...diagramAssetIds],
    customCheck: input.studentAnswerLeakCheck,
  });

  const createdBy = QuestionCreatedBySchema.parse(input.createdBy ?? "agent");
  const hasCrossPage = candidate ? candidate.hasCrossPage : (pageEnd > pageStart || validRegions.length > 1);
  const hasSharedStem = Boolean(sharedStemText && sharedStemText.trim());
  const questionNoLabel = normalizedNo || candidate?.questionNo || `p${pageStart}`;

  const createdIds = await prisma.$transaction(async (tx) => {
    let targetQuestionId = input.targetQuestionId;
    if (targetQuestionId) {
      const existingQ = await tx.question.findUnique({ where: { id: targetQuestionId } });
      if (!existingQ) throw new Error(`Target question not found: ${targetQuestionId}`);
    } else {
      const createdQ = await tx.question.create({
        data: {
          subject: input.subject ?? "chemistry",
          level: input.level ?? "L0",
          analysisStatus,
        },
      });
      const createdV = await tx.questionVersion.create({
        data: {
          questionId: createdQ.id,
          versionNumber: 1,
          changeKind: "initial_capture",
          sharedStemText,
          stemText,
          optionsJson: JSON.stringify(options),
          answerText,
          analysisText,
          analysisStatus,
          originalImageAssetId,
          diagramAssetIdsJson: JSON.stringify(diagramAssetIds),
          createdBy,
          changeNote: null,
        },
      });
      await tx.question.update({ where: { id: createdQ.id }, data: { currentVersionId: createdV.id } });
      targetQuestionId = createdQ.id;
    }

    const appearance = await tx.questionSourceAppearance.create({
      data: {
        materialId: material.id,
        questionId: targetQuestionId,
        locatorFingerprint,
        questionNo: questionNoLabel,
        sectionTitle: input.sectionTitle ?? candidate?.sectionTitle ?? null,
        pageStart,
        pageEnd,
        hasCrossPage,
        hasSharedStem,
        regionsJson: JSON.stringify(validRegions),
        maxScore: input.maxScore ?? null,
      },
    });
    return { questionId: targetQuestionId, appearanceId: appearance.id };
  });

  const question = await getQuestionDetail(createdIds.questionId);
  if (!question || !question.currentVersion) throw new Error("Failed to load created question");
  const appearance = question.appearances.find((a) => a.id === createdIds.appearanceId);
  if (!appearance) throw new Error("Failed to load created appearance");
  return { status: "captured", deduplicated: false, question, version: question.currentVersion, appearance };
}

export async function captureQuestionFromMaterial(
  input: CaptureQuestionFromMaterialInput,
): Promise<CaptureQuestionResult> {
  const material = await prisma.sourceMaterial.findUnique({ where: { id: input.materialId } });
  if (!material) throw new Error(`SourceMaterial not found: ${input.materialId}`);
  const meta = parseStoredMaterialMeta(material.pagesJson);
  const explicitRegions = input.regions ?? (input.region ? [input.region] : []);
  const normalizedNo = input.questionNo ? normalizeQuestionNo(input.questionNo) : "";
  const candidate = input.forceManualRegion ? null : findCandidate(meta.questions, input.questionNo);

  const needsManual = explicitRegions.length === 0 && (
    Boolean(input.forceManualRegion)
    || meta.needsManualRegion
    || (!candidate && !input.stemOverride)
  );
  if (needsManual) {
    const reason = input.forceManualRegion
      ? "教师或调用方要求人工圈选区域"
      : (meta.manualRegionReason ?? `未自动定位到题号 ${normalizedNo || "(未指定)"}，请一次圈选题目区域`);
    const draft = await prisma.questionCaptureDraft.create({
      data: {
        materialId: material.id,
        questionNo: normalizedNo || "unknown",
        status: "needs_manual_region",
        reason,
        candidateJson: JSON.stringify({
          questionNo: normalizedNo,
          targetQuestionId: input.targetQuestionId ?? null,
          subject: input.subject,
          level: input.level,
          sectionTitle: input.sectionTitle,
          maxScore: input.maxScore,
          sharedStemOverride: input.sharedStemOverride,
          stemOverride: input.stemOverride,
          optionsOverride: input.optionsOverride,
          answerOverride: input.answerOverride,
          analysisOverride: input.analysisOverride,
          diagramAssetIds: input.diagramAssetIds,
          createdBy: input.createdBy ?? "agent",
        }),
      },
    });
    return {
      status: "needs_manual_region",
      draftId: draft.id,
      materialId: material.id,
      questionNo: normalizedNo || "unknown",
      reason,
      pages: meta.pages,
    };
  }

  const finalRegions = explicitRegions.length > 0 ? explicitRegions : (candidate?.regions ?? []);
  return executeCapture(input, material, meta, candidate, finalRegions, normalizedNo);
}
export interface ConfirmQuestionCaptureRegionsInput {
  draftId: string;
  regions: RegionRect[];
  questionNo?: string;
  overrides?: {
    targetQuestionId?: string;
    subject?: string;
    level?: string;
    sectionTitle?: string;
    maxScore?: number;
    sharedStemText?: string | null;
    stemText?: string;
    options?: string[];
    answerText?: string | null;
    analysisText?: string | null;
    diagramAssetIds?: string[];
  };
  createdBy?: QuestionCreatedBy;
  studentAnswerLeakCheck?: StudentAnswerLeakCheckFn;
}

export async function confirmQuestionCaptureRegions(
  input: ConfirmQuestionCaptureRegionsInput,
): Promise<Extract<CaptureQuestionResult, { status: "captured" }> & { draftId: string }> {
  if (!input.regions || input.regions.length === 0) {
    throw new Error("confirmQuestionCaptureRegions requires at least one region");
  }
  const draft = await prisma.questionCaptureDraft.findUnique({ where: { id: input.draftId } });
  if (!draft) throw new Error(`QuestionCaptureDraft not found: ${input.draftId}`);
  if (draft.status !== "needs_manual_region") {
    throw new Error(`Draft ${input.draftId} is in status ${draft.status}, cannot confirm`);
  }
  const material = await prisma.sourceMaterial.findUnique({ where: { id: draft.materialId } });
  if (!material) throw new Error(`SourceMaterial not found: ${draft.materialId}`);

  const saved = JSON.parse(draft.candidateJson || "{}") as Record<string, unknown>;
  const resolvedNo = normalizeQuestionNo(input.questionNo ?? (typeof saved.questionNo === "string" ? saved.questionNo : draft.questionNo));
  const captureInput: CaptureQuestionFromMaterialInput = {
    materialId: material.id,
    questionNo: resolvedNo === "unknown" ? undefined : resolvedNo,
    regions: input.regions.map((r) => RegionRectSchema.parse(r)),
    targetQuestionId: input.overrides?.targetQuestionId ?? (typeof saved.targetQuestionId === "string" ? saved.targetQuestionId : undefined),
    subject: input.overrides?.subject ?? (typeof saved.subject === "string" ? saved.subject : undefined),
    level: input.overrides?.level ?? (typeof saved.level === "string" ? saved.level : undefined),
    sectionTitle: input.overrides?.sectionTitle ?? (typeof saved.sectionTitle === "string" ? saved.sectionTitle : undefined),
    maxScore: input.overrides?.maxScore ?? (typeof saved.maxScore === "number" ? saved.maxScore : undefined),
    sharedStemOverride: input.overrides?.sharedStemText !== undefined ? input.overrides.sharedStemText : (saved.sharedStemOverride as string | null | undefined),
    stemOverride: input.overrides?.stemText ?? (typeof saved.stemOverride === "string" ? saved.stemOverride : undefined),
    optionsOverride: input.overrides?.options ?? (Array.isArray(saved.optionsOverride) ? saved.optionsOverride as string[] : undefined),
    answerOverride: input.overrides?.answerText !== undefined ? input.overrides.answerText : (saved.answerOverride as string | null | undefined),
    analysisOverride: input.overrides?.analysisText !== undefined ? input.overrides.analysisText : (saved.analysisOverride as string | null | undefined),
    diagramAssetIds: input.overrides?.diagramAssetIds ?? (Array.isArray(saved.diagramAssetIds) ? saved.diagramAssetIds as string[] : undefined),
    createdBy: input.createdBy ?? (typeof saved.createdBy === "string" ? saved.createdBy as QuestionCreatedBy : "teacher"),
    studentAnswerLeakCheck: input.studentAnswerLeakCheck,
  };

  const meta = parseStoredMaterialMeta(material.pagesJson);
  const candidate = captureInput.questionNo ? findCandidate(meta.questions, captureInput.questionNo) : null;
  const result = await executeCapture(
    captureInput,
    material,
    meta,
    candidate,
    captureInput.regions!,
    resolvedNo === "unknown" ? "" : resolvedNo,
  );
  if (result.status !== "captured") {
    throw new Error("Expected captured result after manual region confirmation");
  }
  await prisma.questionCaptureDraft.update({
    where: { id: draft.id },
    data: {
      status: "confirmed",
      questionNo: resolvedNo || draft.questionNo,
      candidateJson: JSON.stringify({ ...saved, confirmedRegions: captureInput.regions, questionId: result.question.id }),
    },
  });
  return { ...result, draftId: draft.id };
}

export interface ReviseQuestionVersionInput {
  questionId: string;
  changeKind: QuestionChangeKind;
  stemText?: string;
  sharedStemText?: string | null;
  options?: string[];
  answerText?: string | null;
  analysisText?: string | null;
  analysisStatus?: QuestionAnalysisStatus;
  originalImageAssetId?: string | null;
  diagramAssetIds?: string[];
  changeNote?: string | null;
  createdBy?: QuestionCreatedBy;
  studentAnswerLeakCheck?: StudentAnswerLeakCheckFn;
}

export async function reviseQuestionVersion(
  input: ReviseQuestionVersionInput,
): Promise<{ question: QuestionDetailDto; version: QuestionVersionDto }> {
  const changeKind = QuestionChangeKindSchema.parse(input.changeKind);
  const createdBy = QuestionCreatedBySchema.parse(input.createdBy ?? "teacher");

  const versionId = await prisma.$transaction(async (tx) => {
    const question = await tx.question.findUnique({
      where: { id: input.questionId },
      include: { versions: { orderBy: { versionNumber: "desc" } } },
    });
    if (!question) throw new Error(`Question not found: ${input.questionId}`);
    const latest = question.versions[0];
    if (!latest) throw new Error(`Question ${input.questionId} has no versions`);

    const nextStem = input.stemText !== undefined ? input.stemText : latest.stemText;
    const nextShared = input.sharedStemText !== undefined ? input.sharedStemText : latest.sharedStemText;
    const nextOptions = input.options !== undefined ? input.options : parseJsonArray<string>(latest.optionsJson);
    const nextAnswer = input.answerText !== undefined ? input.answerText : latest.answerText;
    const nextAnalysis = input.analysisText !== undefined ? input.analysisText : latest.analysisText;
    const nextOrigImg = input.originalImageAssetId !== undefined ? input.originalImageAssetId : latest.originalImageAssetId;
    const nextDiagrams = input.diagramAssetIds !== undefined ? input.diagramAssetIds : parseJsonArray<string>(latest.diagramAssetIdsJson);
    const nextStatus = input.analysisStatus
      ? QuestionAnalysisStatusSchema.parse(input.analysisStatus)
      : (nextAnalysis && nextAnalysis.trim() ? "complete" : "pending_supplement");

    await assertCleanQuestionContent({
      sharedStemText: nextShared,
      stemText: nextStem,
      answerText: nextAnswer,
      analysisText: nextAnalysis,
      assetIds: [nextOrigImg ?? "", ...nextDiagrams],
      customCheck: input.studentAnswerLeakCheck,
      assetClient: tx,
    });

    const created = await tx.questionVersion.create({
      data: {
        questionId: question.id,
        versionNumber: latest.versionNumber + 1,
        changeKind,
        sharedStemText: nextShared,
        stemText: nextStem,
        optionsJson: JSON.stringify(nextOptions),
        answerText: nextAnswer,
        analysisText: nextAnalysis,
        analysisStatus: nextStatus,
        originalImageAssetId: nextOrigImg,
        diagramAssetIdsJson: JSON.stringify(nextDiagrams),
        createdBy,
        changeNote: input.changeNote ?? null,
      },
    });
    await tx.question.update({
      where: { id: question.id },
      data: { currentVersionId: created.id, analysisStatus: nextStatus },
    });
    return created.id;
  });

  const detail = await getQuestionDetail(input.questionId);
  if (!detail) throw new Error("Failed to reload revised question");
  const version = detail.versions.find((v) => v.id === versionId);
  if (!version) throw new Error("Failed to find revised version");
  return { question: detail, version };
}

export interface AddQuestionAnnotationInput {
  questionId: string;
  dimension: string;
  tag: string;
  description?: string | null;
  evidence?: string | null;
  targetPart?: string | null;
  source: AnnotationSource;
  supersedesId?: string | null;
}

export async function addQuestionAnnotation(input: AddQuestionAnnotationInput): Promise<QuestionAnnotationDto> {
  const source = AnnotationSourceSchema.parse(input.source);
  const created = await prisma.$transaction(async (tx) => {
    const question = await tx.question.findUnique({ where: { id: input.questionId }, select: { id: true } });
    if (!question) throw new Error(`Question not found: ${input.questionId}`);
    if (input.supersedesId) {
      const target = await tx.questionAnnotation.findUnique({ where: { id: input.supersedesId } });
      if (!target || target.questionId !== input.questionId) {
        throw new Error(`Superseded annotation not found on question: ${input.supersedesId}`);
      }
      await tx.questionAnnotation.update({ where: { id: input.supersedesId }, data: { isActive: false } });
    }
    return tx.questionAnnotation.create({
      data: {
        questionId: input.questionId,
        dimension: input.dimension.trim(),
        tag: input.tag.trim(),
        description: input.description ?? null,
        evidence: input.evidence ?? null,
        targetPart: input.targetPart ?? null,
        source,
        supersedesId: input.supersedesId ?? null,
        isActive: true,
      },
    });
  });
  return toQuestionAnnotationDto(created);
}
