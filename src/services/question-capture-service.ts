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
import { ServiceError } from "./service-error";
import { readQuestionAsset, cropRegion, stitchVertical, storeQuestionAsset } from "@/services/question-asset-storage";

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
    pageCount: number | null;
    usageScope: string;
    originNote: string | null;
    createdAt: string;
  };
  parsed: Omit<ParsedSourceMaterial, "pageCount" | "generatedPageImages"> & { pageCount: number | null };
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
      integrity: "incomplete";
      draftId: string;
      materialId: string;
      questionNo: string;
      reason: string;
      pages: ParsedPageInfo[];
    }
  | {
      status: "captured";
      integrity: "complete";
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
    if (assets.length !== uniqueAssetIds.length) throw new ServiceError("引用的题图不存在", 400);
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
  pageStart: number | null;
  pageEnd: number | null;
  hasCrossPage: boolean;
  hasSharedStem: boolean;
  regionsJson: string;
  maxScore: number | null;
  createdAt: Date;
  material: { title: string; pageCount: number | null; sourceKind: string; usageScope: string };
}): QuestionSourceAppearanceDto {
  return {
    id: row.id,
    materialId: row.materialId,
    materialTitle: row.material.title,
    materialPageCount: row.material.pageCount,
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
  const kind = inferSourceKindFromMime(input.mimeType);
  if (input.sourceKind && input.sourceKind !== kind) throw new ServiceError("材料类型与原件格式不符", 400);
  const sha256 = sha256Hex(input.buffer);
  const existing = await prisma.sourceMaterial.findUnique({ where: { sha256 } });
  if (existing && existing.mimeType !== input.mimeType) throw new ServiceError("补录材料类型不一致", 409);
  if (existing && !input.pageImages?.length && kind === "pdf" &&
      typeof existing.pageCount === "number" && existing.pageCount > 0 &&
      parseStoredMaterialMeta(existing.pagesJson).pageRasterAssetIds.length >= existing.pageCount) {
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

  const inferredKind = kind;
  const fileAsset = await storeQuestionAsset(input.buffer, "source_material", input.mimeType);
  const parsed = await parseSourceMaterial({
    buffer: input.buffer,
    mimeType: input.mimeType,
    title: input.title,
    pageImages: input.pageImages,
  });
  const pageImages = input.pageImages?.length ? input.pageImages : parsed.generatedPageImages;

  const pageRasterAssetIds: string[] = [];
  if (pageImages && pageImages.length > 0) {
    for (const pageBuf of pageImages) {
      const rasterAsset = await storeQuestionAsset(pageBuf, "page_raster", detectImageMime(pageBuf));
      pageRasterAssetIds.push(rasterAsset.id);
    }
  } else if (inferredKind === "image") {
    pageRasterAssetIds.push(fileAsset.id);
  }

  if (existing) {
    const prior = parseStoredMaterialMeta(existing.pagesJson).pageRasterAssetIds;
    if (prior.some((id, index) => id && id !== pageRasterAssetIds[index])) {
      throw new ServiceError("补录须按页序提供完整页图，不能替换或丢弃已有页面", 409);
    }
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

  if (existing) {
    const updated = await prisma.sourceMaterial.updateMany({
      where: { id: existing.id, pagesJson: existing.pagesJson },
      data: { pagesJson: JSON.stringify(pagesMeta), pageCount: Math.max(1, parsed.pageCount) },
    });
    if (!updated.count) throw new ServiceError("材料已更新，请重新读取", 409);
  }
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

  const { generatedPageImages: _generatedPageImages, ...publicParsed } = parsed;
  void _generatedPageImages;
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
    parsed: publicParsed,
    pageRasterAssetIds,
    embeddedImageAssetMap,
    deduplicated: Boolean(existing),
  };
}

export async function reparsePdfSourceMaterial(materialId: string): Promise<{ questionCount: number }> {
  const material = await prisma.sourceMaterial.findUnique({ where: { id: materialId } });
  if (!material) throw new ServiceError("来源材料不存在", 404);
  if (material.sourceKind !== "pdf") throw new ServiceError("目前只支持重新识别 PDF 来源材料", 400);
  const prior = parseStoredMaterialMeta(material.pagesJson);
  if (!material.pageCount || prior.pageRasterAssetIds.length !== material.pageCount) {
    throw new ServiceError("原页图片不完整，请先补齐页图", 409);
  }
  const [{ buffer }, ...pageAssets] = await Promise.all([
    readQuestionAsset(material.fileAssetId),
    ...prior.pageRasterAssetIds.map((id) => readQuestionAsset(id)),
  ]);
  const parsed = await parseSourceMaterial({
    buffer, mimeType: material.mimeType, title: material.title,
    pageImages: pageAssets.map((item) => item.buffer),
  });
  const updated = await prisma.sourceMaterial.updateMany({
    where: { id: material.id, pagesJson: material.pagesJson },
    data: { pageCount: parsed.pageCount, pagesJson: JSON.stringify({
      ...prior,
      needsManualRegion: parsed.needsManualRegion,
      manualRegionReason: parsed.manualRegionReason,
      pages: parsed.pages,
      questions: parsed.questions,
    } satisfies StoredMaterialPagesMeta) },
  });
  if (!updated.count) throw new ServiceError("材料已更新，请重新读取", 409);
  return { questionCount: parsed.questions.length };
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
    if (!rasterId) throw new ServiceError("缺少题目页图", 409);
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

async function verifyQuestionImage(id: string) {
  const { asset, buffer } = await readQuestionAsset(id);
  if (!asset.mimeType.startsWith("image/") || !asset.width || !asset.height || sha256Hex(buffer) !== asset.sha256) {
    throw new ServiceError("题图无效或文件已损坏", 409);
  }
}

async function executeCapture(
  input: CaptureQuestionFromMaterialInput,
  material: { id: string; sourceKind: string; pagesJson: string },
  meta: StoredMaterialPagesMeta,
  candidate: ParsedQuestionCandidate | null,
  finalRegions: RegionRect[],
  normalizedNo: string,
  draftId?: string,
): Promise<CaptureQuestionResult> {
  async function incomplete(reason: string): Promise<CaptureQuestionResult> {
    const { studentAnswerLeakCheck: _check, ...saved } = input;
    void _check;
    const data = { reason, candidateJson: JSON.stringify(saved), questionNo: normalizedNo || "unknown" };
    const draft = draftId
      ? await prisma.questionCaptureDraft.update({ where: { id: draftId, status: "needs_manual_region" }, data })
      : await prisma.questionCaptureDraft.create({ data: { ...data, materialId: material.id, status: "needs_manual_region" } });
    return { status: "needs_manual_region", integrity: "incomplete", draftId: draft.id, materialId: material.id,
      questionNo: draft.questionNo, reason, pages: meta.pages };
  }
  const validRegions = finalRegions.map((r) => RegionRectSchema.parse(r));
  const pageNums = validRegions.map((r) => r.page ?? candidate?.pageStart ?? 1);
  const pageStart = Math.min(candidate?.pageStart ?? pageNums[0] ?? 1, ...pageNums);
  const pageEnd = Math.max(candidate?.pageEnd ?? pageNums[0] ?? 1, ...pageNums);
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
    const version = question.currentVersion;
    if (candidate?.hasSharedStem && !version.sharedStemText?.trim()) return incomplete("已有题目缺少共用题干，请修订补齐");
    if (candidate?.diagramRefs.length && !hasExplicitRegions && !version.diagramAssetIds.length) {
      return incomplete("已有题目缺少图表，请修订补齐");
    }
    if ((material.sourceKind === "pdf" || material.sourceKind === "image") && !version.originalImageAssetId) {
      return incomplete("已有题面缺少原图，请补录页图后修订旧版本");
    }
    try {
      for (const id of [version.originalImageAssetId, ...version.diagramAssetIds]) if (id) await verifyQuestionImage(id);
    } catch { return incomplete("已有题图文件缺失，请补录"); }
    return {
      status: "captured", integrity: "complete",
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
  const requiresRaster = material.sourceKind !== "docx" || hasExplicitRegions;
  if (candidate?.requiresManualCrop && !hasExplicitRegions) {
    return incomplete("答案与题面处于同一行，需要人工圈定不含答案的题面范围");
  }
  if (candidate?.reviewRequired && input.createdBy !== "teacher") {
    return incomplete("混合讲义题目需要教师对照原页确认后才能入库");
  }
  if (candidate?.hasSharedStem && !sharedStemText?.trim()) return incomplete("缺少共用题干");
  if (!stemText || (!requiresRaster && !candidate && !input.stemOverride)) return incomplete("缺少题干");
  const unresolved = (candidate?.diagramRefs ?? []).filter(ref => !meta.embeddedImageAssetMap[ref]);
  if (unresolved.length > new Set(input.diagramAssetIds ?? []).size && !hasExplicitRegions) {
    return incomplete("图表未定位，请补充配图或圈选含完整图表的区域");
  }
  if (requiresRaster) {
    if (!validRegions.length) return incomplete("缺少题面区域，请圈选题目");
    for (let page = pageStart; page <= pageEnd; page++) {
      if (!pageNums.includes(page) || !meta.pageRasterAssetIds[page - 1]) return incomplete(`第 ${page} 页缺少页图或裁剪区域`);
    }
  }
  let originalImageAssetId: string | null = null;
  try {
    if (requiresRaster) originalImageAssetId = await cropAndStitchRegions(validRegions, meta.pageRasterAssetIds, pageStart);
    for (const id of diagramAssetIds) await verifyQuestionImage(id);
  } catch { return incomplete("题图读取、裁剪或拼接失败，请检查页图及区域"); }
  if (requiresRaster && !originalImageAssetId) return incomplete("未获得完整题面图");


  await assertCleanQuestionContent({
    sharedStemText,
    stemText,
    answerText,
    analysisText,
    assetIds: [originalImageAssetId ?? "", ...diagramAssetIds],
    customCheck: input.studentAnswerLeakCheck,
  });

  const createdBy = QuestionCreatedBySchema.parse(input.createdBy ?? "agent");
  const hasCrossPage = pageEnd > pageStart;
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
  return { status: "captured", integrity: "complete", deduplicated: false, question, version: question.currentVersion, appearance };
}

export async function captureQuestionFromMaterial(
  input: CaptureQuestionFromMaterialInput,
): Promise<CaptureQuestionResult> {
  const material = await prisma.sourceMaterial.findUnique({ where: { id: input.materialId } });
  if (!material) throw new Error(`SourceMaterial not found: ${input.materialId}`);
  const meta = parseStoredMaterialMeta(material.pagesJson);
  const explicitRegions = input.regions ?? (input.region ? [input.region] : []);
  const normalizedNo = input.questionNo ? normalizeQuestionNo(input.questionNo) : "";
  const candidate = findCandidate(meta.questions, input.questionNo);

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
      status: "needs_manual_region", integrity: "incomplete",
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
): Promise<CaptureQuestionResult & { draftId: string }> {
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
    draft.id,
  );
  if (result.status !== "captured") {
    return result;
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
  expectedVersionId: string;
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
  if (changeKind === "initial_capture") throw new ServiceError("修订不能标为初次收题", 400);
  const createdBy = QuestionCreatedBySchema.parse(input.createdBy ?? "teacher");

  for (const id of [input.originalImageAssetId, ...(input.diagramAssetIds ?? [])]) {
    if (id) await verifyQuestionImage(id);
  }
  const versionId = await prisma.$transaction(async (tx) => {
    const question = await tx.question.findUnique({
      where: { id: input.questionId },
      include: { versions: { orderBy: { versionNumber: "desc" } } },
    });
    if (!question) throw new Error(`Question not found: ${input.questionId}`);
    if (!input.expectedVersionId || question.currentVersionId !== input.expectedVersionId) {
      throw new ServiceError("题目版本已变化，请读取当前版本后重新修订", 409);
    }
    const latest = question.versions.find(v => v.id === input.expectedVersionId);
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
    const changed = await tx.question.updateMany({
      where: { id: question.id, currentVersionId: input.expectedVersionId },
      data: { currentVersionId: created.id, analysisStatus: nextStatus },
    });
    if (changed.count !== 1) throw new ServiceError("题目版本冲突", 409);
    return created.id;
  }).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && ["P2002", "P2034"].includes(String(error.code))) {
      throw new ServiceError("题目版本冲突", 409);
    }
    throw error;
  });

  const detail = await getQuestionDetail(input.questionId);
  if (!detail) throw new Error("Failed to reload revised question");
  const version = detail.versions.find((v) => v.id === versionId);
  if (!version) throw new Error("Failed to find revised version");
  return { question: detail, version };
}

const VERSION_BOUND_ANNOTATION_DIMENSIONS = new Set([
  "exam_pattern","solution_method","response_format","integration","difficulty",
  "prerequisite_check",
  "image_semantics",
  "prerequisite_knowledge",
]);

export interface AddQuestionAnnotationInput {
  questionId: string;
  questionVersionId?: string | null;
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
  const dimension = input.dimension.trim();
  const tag = input.tag.trim();
  if (!dimension || !tag) {
    throw new ServiceError("标注维度和标签不能为空", 400);
  }
  const created = await prisma.$transaction(async (tx) => {
    const question = await tx.question.findUnique({
      where: { id: input.questionId },
      select: { id: true, currentVersionId: true },
    });
    if (!question) throw new ServiceError(`题目不存在: ${input.questionId}`, 404);

    let resolvedVersionId: string | null;
    if (input.questionVersionId !== undefined) {
      if (input.questionVersionId) {
        const version = await tx.questionVersion.findFirst({
          where: { id: input.questionVersionId, questionId: input.questionId },
          select: { id: true },
        });
        if (!version) {
          throw new ServiceError("目标题目版本不存在或不属于该题目", 400);
        }
        resolvedVersionId = version.id;
      } else {
        resolvedVersionId = null;
      }
    } else {
      resolvedVersionId = VERSION_BOUND_ANNOTATION_DIMENSIONS.has(dimension)
        ? (question.currentVersionId ?? null)
        : null;
    }

    if (input.supersedesId) {
      const target = await tx.questionAnnotation.findUnique({ where: { id: input.supersedesId } });
      if (!target || target.questionId !== input.questionId) {
        throw new ServiceError(`要替代的标注不存在: ${input.supersedesId}`, 404);
      }
      if (target.source === "teacher" && source !== "teacher") {
        throw new ServiceError("非教师来源不得替代或停用教师已确认标注", 403);
      }
      await tx.questionAnnotation.update({ where: { id: input.supersedesId }, data: { isActive: false } });
    }
    return tx.questionAnnotation.create({
      data: {
        questionId: input.questionId,
        questionVersionId: resolvedVersionId,
        dimension,
        tag,
        description: input.description?.trim() || null,
        evidence: input.evidence?.trim() || null,
        targetPart: input.targetPart?.trim() || null,
        source,
        supersedesId: input.supersedesId ?? null,
        isActive: true,
      },
    });
  });
  return toQuestionAnnotationDto(created);
}

export interface BatchAnnotateQuestionItemInput {
  questionId: string;
  questionVersionId?: string | null;
  dimension: string;
  tag: string;
  description?: string | null;
  evidence?: string | null;
  targetPart?: string | null;
  source?: "ai";
}

export interface BatchAnnotateQuestionReceipt {
  questionId: string;
  status: "created" | "skipped_existing" | "skipped_teacher_locked";
  annotationId?: string;
}

export interface BatchAnnotateQuestionsResult {
  receipts: BatchAnnotateQuestionReceipt[];
  summary: {
    total: number;
    createdCount: number;
    skippedExistingCount: number;
    skippedTeacherLockedCount: number;
  };
}

function normalizeAnnotationKey(value: string): string {
  return value.trim().normalize("NFKC");
}

export async function batchAnnotateQuestions(
  items: BatchAnnotateQuestionItemInput[],
): Promise<BatchAnnotateQuestionsResult> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ServiceError("批量标注列表不能为空", 400);
  }
  for (const item of items) {
    if (item.source !== undefined && item.source !== "ai") {
      throw new ServiceError("批量候选标注仅支持 source: ai", 400);
    }
    if (!item.dimension?.trim() || !item.tag?.trim()) {
      throw new ServiceError("标注维度和标签不能为空", 400);
    }
  }

  const receipts = await prisma.$transaction(async (tx) => {
    const uniqueQuestionIds = Array.from(new Set(items.map((item) => item.questionId)));
    const foundQuestions = await tx.question.findMany({
      where: { id: { in: uniqueQuestionIds } },
      select: { id: true, currentVersionId: true },
    });
    const currentVersionByQuestion = new Map(foundQuestions.map((q) => [q.id, q.currentVersionId ?? null]));
    for (const qid of uniqueQuestionIds) {
      if (!currentVersionByQuestion.has(qid)) {
        throw new ServiceError(`题目不存在: ${qid}`, 404);
      }
    }

    const explicitVersionIds = Array.from(
      new Set(
        items
          .map((item) => item.questionVersionId)
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0),
      ),
    );
    const versionOwnerById = new Map<string, string>();
    if (explicitVersionIds.length > 0) {
      const versionRows = await tx.questionVersion.findMany({
        where: { id: { in: explicitVersionIds } },
        select: { id: true, questionId: true },
      });
      for (const vr of versionRows) {
        versionOwnerById.set(vr.id, vr.questionId);
      }
      for (const item of items) {
        if (item.questionVersionId && versionOwnerById.get(item.questionVersionId) !== item.questionId) {
          throw new ServiceError("目标题目版本不存在或不属于该题目", 400);
        }
      }
    }

    const activeRows = await tx.questionAnnotation.findMany({
      where: { questionId: { in: uniqueQuestionIds }, isActive: true },
      orderBy: { createdAt: "asc" },
    });
    const byQuestion = new Map<string, typeof activeRows>();
    for (const row of activeRows) {
      const list = byQuestion.get(row.questionId) ?? [];
      list.push(row);
      byQuestion.set(row.questionId, list);
    }

    const results: BatchAnnotateQuestionReceipt[] = [];
    for (const item of items) {
      const dim = item.dimension.trim();
      const tag = item.tag.trim();
      const normDim = normalizeAnnotationKey(dim);
      const normTag = normalizeAnnotationKey(tag);
      const normEvidence = item.evidence != null && item.evidence.trim() !== "" ? item.evidence.trim() : null;
      const normDescription = item.description != null && item.description.trim() !== "" ? item.description.trim() : null;
      const normTargetPart = item.targetPart != null && item.targetPart.trim() !== "" ? item.targetPart.trim() : null;
      const resolvedVersionId = item.questionVersionId !== undefined
        ? (item.questionVersionId || null)
        : (VERSION_BOUND_ANNOTATION_DIMENSIONS.has(dim)
          ? (currentVersionByQuestion.get(item.questionId) ?? null)
          : null);

      const currentActive = byQuestion.get(item.questionId) ?? [];
      const teacherLocked = currentActive.find(
        (row) =>
          row.source === "teacher"
          && normalizeAnnotationKey(row.dimension) === normDim
          && normalizeAnnotationKey(row.tag) === normTag
          && (resolvedVersionId === null || row.questionVersionId === null || row.questionVersionId === resolvedVersionId)
          && (dim !== "image_semantics" || (row.targetPart ?? null) === normTargetPart),
      );
      if (teacherLocked) {
        results.push({
          questionId: item.questionId,
          status: "skipped_teacher_locked",
          annotationId: teacherLocked.id,
        });
        continue;
      }

      const existingAi = currentActive.find(
        (row) =>
          row.source === "ai"
          && normalizeAnnotationKey(row.dimension) === normDim
          && normalizeAnnotationKey(row.tag) === normTag
          && (row.questionVersionId ?? null) === resolvedVersionId
          && (dim !== "image_semantics" || (row.targetPart ?? null) === normTargetPart)
          && (row.evidence != null && row.evidence.trim() !== "" ? row.evidence.trim() : null) === normEvidence,
      );
      if (existingAi) {
        results.push({
          questionId: item.questionId,
          status: "skipped_existing",
          annotationId: existingAi.id,
        });
        continue;
      }

      const created = await tx.questionAnnotation.create({
        data: {
          questionId: item.questionId,
          questionVersionId: resolvedVersionId,
          dimension: dim,
          tag,
          description: normDescription,
          evidence: normEvidence,
          targetPart: normTargetPart,
          source: "ai",
          supersedesId: null,
          isActive: true,
        },
      });
      currentActive.push(created);
      byQuestion.set(item.questionId, currentActive);
      results.push({
        questionId: item.questionId,
        status: "created",
        annotationId: created.id,
      });
    }
    return results;
  });

  return {
    receipts,
    summary: {
      total: receipts.length,
      createdCount: receipts.filter((r) => r.status === "created").length,
      skippedExistingCount: receipts.filter((r) => r.status === "skipped_existing").length,
      skippedTeacherLockedCount: receipts.filter((r) => r.status === "skipped_teacher_locked").length,
    },
  };
}

export interface ConfirmQuestionAnnotationInput {
  annotationId: string;
  teacherTag?: string;
  teacherDescription?: string | null;
  teacherEvidence?: string | null;
  teacherTargetPart?: string | null;
}

export async function confirmQuestionAnnotation(input: ConfirmQuestionAnnotationInput): Promise<{
  annotation: QuestionAnnotationDto;
  superseded: QuestionAnnotationDto;
}> {
  return prisma.$transaction(async (tx) => {
    const old = await tx.questionAnnotation.findUnique({ where: { id: input.annotationId } });
    if (!old) {
      throw new ServiceError(`标注不存在: ${input.annotationId}`, 404);
    }
    const supersededChild = await tx.questionAnnotation.findFirst({
      where: { supersedesId: old.id },
      select: { id: true },
    });
    if (!old.isActive || supersededChild) {
      throw new ServiceError("该标注已被替代或已失效，请刷新后操作", 409);
    }

    const nextTag = input.teacherTag !== undefined ? input.teacherTag.trim() : old.tag;
    if (!nextTag) {
      throw new ServiceError("确认后的标签不能为空", 400);
    }
    const nextDescription = input.teacherDescription !== undefined
      ? (input.teacherDescription?.trim() || null)
      : old.description;
    const nextEvidence = input.teacherEvidence !== undefined
      ? (input.teacherEvidence?.trim() || null)
      : old.evidence;
    const nextTargetPart = input.teacherTargetPart !== undefined
      ? (input.teacherTargetPart?.trim() || null)
      : old.targetPart;

    if (
      old.source === "teacher"
      && nextTag === old.tag
      && nextDescription === old.description
      && nextEvidence === old.evidence
      && nextTargetPart === old.targetPart
    ) {
      throw new ServiceError("该标注已是教师确认版本且内容未变化", 409);
    }

    const updated = await tx.questionAnnotation.updateMany({
      where: { id: old.id, isActive: true },
      data: { isActive: false },
    });
    if (updated.count !== 1) {
      throw new ServiceError("标注状态已变化，请重新读取", 409);
    }

    let resolvedVersionId = old.questionVersionId ?? null;
    if (!resolvedVersionId && VERSION_BOUND_ANNOTATION_DIMENSIONS.has(old.dimension)) {
      const question = await tx.question.findUnique({
        where: { id: old.questionId },
        select: { currentVersionId: true },
      });
      resolvedVersionId = question?.currentVersionId ?? null;
    }

    const created = await tx.questionAnnotation.create({
      data: {
        questionId: old.questionId,
        questionVersionId: resolvedVersionId,
        dimension: old.dimension,
        tag: nextTag,
        description: nextDescription,
        evidence: nextEvidence,
        targetPart: nextTargetPart,
        source: "teacher",
        supersedesId: old.id,
        isActive: true,
      },
    });

    return {
      annotation: toQuestionAnnotationDto(created),
      superseded: toQuestionAnnotationDto({ ...old, isActive: false }),
    };
  });
}

export interface ListQuestionAnnotationsInput {
  questionId: string;
  dimension?: string;
  source?: AnnotationSource;
  activeOnly?: boolean;
}

export async function listQuestionAnnotations(input: ListQuestionAnnotationsInput): Promise<{
  questionId: string;
  annotations: QuestionAnnotationDto[];
}> {
  const source = input.source !== undefined ? AnnotationSourceSchema.parse(input.source) : undefined;
  const question = await prisma.question.findUnique({
    where: { id: input.questionId },
    select: { id: true },
  });
  if (!question) {
    throw new ServiceError(`题目不存在: ${input.questionId}`, 404);
  }
  const rows = await prisma.questionAnnotation.findMany({
    where: {
      questionId: input.questionId,
      ...(input.dimension?.trim() ? { dimension: input.dimension.trim() } : {}),
      ...(source ? { source } : {}),
      ...(input.activeOnly !== false ? { isActive: true } : {}),
    },
    orderBy: { createdAt: "asc" },
  });
  return {
    questionId: input.questionId,
    annotations: rows.map(toQuestionAnnotationDto),
  };
}
