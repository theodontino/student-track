import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { ServiceError } from "@/services/service-error";
import { studentMediaRoot } from "@/services/student-media-storage";

export const QUESTION_BANK_BUNDLE_FORMAT = "st.question-bank-bundle.v1" as const;

export type BundlePrivacyMode =
  | "shareable_approved"
  | "private_local_backup"
  | "authorized_student_subset";

export const SHAREABLE_USAGE_SCOPES = new Set([
  "shareable",
  "public",
  "open_teaching",
  "team_shared",
]);

const SHAREABLE_ASSET_KINDS = new Set([
  "source_material",
  "question_crop",
  "diagram_crop",
  "display_derivative",
]);

const NON_STUDENT_ASSET_KINDS = new Set([
  "source_material",
  "page_raster",
  "question_crop",
  "diagram_crop",
  "display_derivative",
]);

const STUDENT_ASSET_KINDS = new Set(["response_crop"]);

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const isoDateSchema = z.string().min(1);

const ManifestAssetSchema = z.object({
  assetId: z.string().min(1),
  assetKind: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sha256: sha256Schema,
  relativePath: z.string().min(1),
});

const BundleCountsSchema = z.object({
  assets: z.number().int().nonnegative(),
  sourceMaterials: z.number().int().nonnegative(),
  questions: z.number().int().nonnegative(),
  questionVersions: z.number().int().nonnegative(),
  questionSourceAppearances: z.number().int().nonnegative(),
  questionAnnotations: z.number().int().nonnegative(),
  questionUsageRecords: z.number().int().nonnegative(),
  semesters: z.number().int().nonnegative(),
  classes: z.number().int().nonnegative(),
  students: z.number().int().nonnegative(),
  studentClassEnrollments: z.number().int().nonnegative(),
  classSessions: z.number().int().nonnegative(),
  studentQuestionResponses: z.number().int().nonnegative(),
  lessonQuestionShortlistItems: z.number().int().nonnegative(),
});

export const SHAREABLE_MANUAL_REVIEW_NOTICE =
  "shareable_approved mode performs scope-filtering (not automatic anonymization). Manually review free-text fields (title, description, evidence, stem/analysis) and bundled assets before external sharing.";

const ManifestSchema = z.object({
  format: z.literal(QUESTION_BANK_BUNDLE_FORMAT),
  privacyMode: z.enum(["shareable_approved", "private_local_backup", "authorized_student_subset"]),
  exportedAt: isoDateSchema,
  manualReviewNotice: z.string().nullable().optional(),
  counts: BundleCountsSchema,
  assets: z.array(ManifestAssetSchema),
});

const RecordsSchema = z.object({
  assets: z.array(z.object({
    id: z.string().min(1),
    assetKind: z.string().min(1),
    mimeType: z.string().min(1),
    sizeBytes: z.number().int().nonnegative(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    sha256: sha256Schema,
    relativeLocator: z.string().min(1),
    derivedFromAssetId: z.string().min(1).nullable().optional(),
    derivationMetaJson: z.string().nullable().optional(),
    createdAt: isoDateSchema,
  })),
  sourceMaterials: z.array(z.object({
    id: z.string().min(1),
    sha256: sha256Schema,
    title: z.string(),
    sourceKind: z.string().min(1),
    fileAssetId: z.string().min(1),
    mimeType: z.string().min(1),
    pageCount: z.number().int().nullable(),
    usageScope: z.string(),
    originNote: z.string().nullable(),
    pagesJson: z.string(),
    createdAt: isoDateSchema,
  })),
  questions: z.array(z.object({
    id: z.string().min(1),
    subject: z.string(),
    level: z.string(),
    currentVersionId: z.string().nullable(),
    parentQuestionId: z.string().nullable(),
    analysisStatus: z.string(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })),
  questionVersions: z.array(z.object({
    id: z.string().min(1),
    questionId: z.string().min(1),
    versionNumber: z.number().int().min(1),
    changeKind: z.string(),
    sharedStemText: z.string().nullable(),
    stemText: z.string(),
    optionsJson: z.string(),
    answerText: z.string().nullable(),
    analysisText: z.string().nullable(),
    analysisStatus: z.string(),
    originalImageAssetId: z.string().nullable(),
    diagramAssetIdsJson: z.string(),
    createdBy: z.string(),
    changeNote: z.string().nullable(),
    createdAt: isoDateSchema,
  })),
  questionSourceAppearances: z.array(z.object({
    id: z.string().min(1),
    materialId: z.string().min(1),
    questionId: z.string().min(1),
    locatorFingerprint: z.string(),
    questionNo: z.string(),
    sectionTitle: z.string().nullable(),
    pageStart: z.number().int().nullable(),
    pageEnd: z.number().int().nullable(),
    hasCrossPage: z.boolean(),
    hasSharedStem: z.boolean(),
    regionsJson: z.string(),
    maxScore: z.number().nullable(),
    createdAt: isoDateSchema,
  })),
  questionAnnotations: z.array(z.object({
    id: z.string().min(1),
    questionId: z.string().min(1),
    questionVersionId: z.string().min(1).nullable().optional(),
    dimension: z.string(),
    tag: z.string(),
    description: z.string().nullable(),
    evidence: z.string().nullable(),
    targetPart: z.string().nullable(),
    source: z.string(),
    supersedesId: z.string().nullable(),
    isActive: z.boolean(),
    createdAt: isoDateSchema,
  })),
  questionUsageRecords: z.array(z.object({
    id: z.string().min(1),
    questionId: z.string().min(1),
    questionVersionId: z.string().nullable(),
    sessionId: z.string().nullable(),
    usageKind: z.string(),
    occurredAt: z.string(),
    createdAt: isoDateSchema,
  })),
  semesters: z.array(z.object({
    id: z.string().min(1),
    name: z.string(),
    startDate: z.string(),
    endDate: z.string(),
    createdAt: isoDateSchema,
    deletedAt: isoDateSchema.nullable(),
    nextSchoolLessonNumber: z.number().int(),
  })),
  classes: z.array(z.object({
    id: z.string().min(1),
    semesterId: z.string().min(1),
    code: z.string(),
    name: z.string().nullable(),
    deletedAt: isoDateSchema.nullable(),
    nextLessonNumber: z.number().int(),
  })),
  students: z.array(z.object({
    id: z.string().min(1),
    name: z.string(),
    studentId: z.string().min(1),
    gender: z.string(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })),
  studentClassEnrollments: z.array(z.object({
    id: z.string().min(1),
    studentId: z.string().min(1),
    semesterId: z.string().min(1),
    classId: z.string().min(1),
    rosterStatus: z.enum(["ACTIVE", "INACTIVE"]),
    statusEffectiveAt: isoDateSchema,
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })),
  classSessions: z.array(z.object({
    id: z.string().min(1),
    code: z.string(),
    semesterId: z.string().min(1),
    semesterNumber: z.number().int(),
    type: z.enum(["REGULAR", "CHECKPOINT"]),
    lessonNumber: z.number().int().nullable(),
    displayLabel: z.string().nullable(),
    disabledMetrics: z.string(),
    metricDescriptors: z.string(),
    date: z.string(),
    classId: z.string().nullable(),
    createdAt: isoDateSchema,
  })),
  studentQuestionResponses: z.array(z.object({
    id: z.string().min(1),
    requestHash: z.string().nullable(),
    idempotencyKey: z.string().min(1),
    questionId: z.string().min(1),
    questionVersionId: z.string().min(1),
    sourceAppearanceId: z.string().nullable(),
    studentId: z.string().min(1),
    classId: z.string().nullable(),
    sessionId: z.string().nullable(),
    occurredAt: z.string(),
    submissionStatus: z.string(),
    assistLevel: z.string(),
    outcome: z.string(),
    classification: z.string(),
    initialAnswerText: z.string().nullable(),
    initialImageAssetId: z.string().nullable(),
    initialLocatorJson: z.string().nullable(),
    promptsJson: z.string(),
    revisedAnswerText: z.string().nullable(),
    revisedImageAssetId: z.string().nullable(),
    score: z.number().nullable(),
    maxScore: z.number().nullable(),
    aiDiagnosisJson: z.string().nullable(),
    teacherComment: z.string().nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })),
  lessonQuestionShortlistItems: z.array(z.object({
    id: z.string().min(1),
    targetSessionId: z.string().min(1),
    questionId: z.string().min(1),
    pinnedVersionId: z.string().nullable(),
    status: z.string(),
    sortOrder: z.number().int(),
    selectionReason: z.string().nullable(),
    selectionSourceRef: z.string().nullable(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  })),
});

export type QuestionBankBundleManifest = z.infer<typeof ManifestSchema>;
export type QuestionBankBundleRecords = z.infer<typeof RecordsSchema>;
export type QuestionBankBundleCounts = z.infer<typeof BundleCountsSchema>;

export interface MissingBundleFile {
  assetId: string;
  relativePath: string;
  expectedSha256: string;
  actualSha256?: string;
  reason: "invalid_path" | "missing" | "sha256_mismatch";
}

export interface BundlePolicyViolation {
  reason: string;
  detail: string;
}

export interface HeldMaterialReviewItem {
  id: string;
  title: string;
  usageScope: string;
  reason: "unapproved_usage_scope";
}

export interface HeldQuestionReviewItem {
  id: string;
  reason: "no_approved_appearance" | "mixed_or_unapproved_material_appearance" | "unapproved_parent_question";
  materialIds: string[];
}

export interface HeldForManualReviewSummary {
  materials: HeldMaterialReviewItem[];
  questions: HeldQuestionReviewItem[];
}

export class ShareableExportBlockedError extends ServiceError {
  readonly heldForManualReview: HeldForManualReviewSummary;

  constructor(message: string, heldForManualReview: HeldForManualReviewSummary) {
    super(message, 400);
    this.name = "ShareableExportBlockedError";
    this.heldForManualReview = heldForManualReview;
  }
}

export class QuestionBankBundleVerificationError extends Error {
  readonly missingFiles: MissingBundleFile[];
  readonly policyViolations: BundlePolicyViolation[];

  constructor(missingFiles: MissingBundleFile[], policyViolations: BundlePolicyViolation[] = []) {
    const fileSummary = missingFiles
      .map((item) => `${item.assetId} (${item.relativePath}: ${item.reason})`)
      .join("; ");
    const policySummary = policyViolations
      .map((item) => `${item.reason}: ${item.detail}`)
      .join("; ");
    const parts: string[] = [];
    if (missingFiles.length > 0) parts.push(`${missingFiles.length} file issue(s): ${fileSummary}`);
    if (policyViolations.length > 0) parts.push(`${policyViolations.length} policy violation(s): ${policySummary}`);
    super(`Question bank bundle verification failed (${parts.join(" | ") || "unknown"})`);
    this.name = "QuestionBankBundleVerificationError";
    this.missingFiles = missingFiles;
    this.policyViolations = policyViolations;
  }
}

export interface ExportBundleInput {
  targetDir: string;
  mode?: BundlePrivacyMode;
  questionIds?: string[];
  includeStudentData?: boolean;
  authorizedStudentIds?: string[];
  includeShortlistSessionIds?: string[];
  prismaClient?: PrismaClient;
  mediaRoot?: string;
}

export interface ExportBundleResult {
  targetDir: string;
  manifest: QuestionBankBundleManifest;
  heldForManualReview: HeldForManualReviewSummary;
  manualReviewNotice?: string | null;
}

export interface VerifyBundleResult {
  ok: boolean;
  format: typeof QUESTION_BANK_BUNDLE_FORMAT;
  privacyMode: BundlePrivacyMode;
  counts: QuestionBankBundleCounts;
  missingFiles: MissingBundleFile[];
  policyViolations: BundlePolicyViolation[];
}

export interface RestoreBundleInput {
  bundleDir: string;
  mediaRoot?: string;
  prismaClient?: PrismaClient;
}

export interface RestoreBundleResult {
  bundleDir: string;
  mediaRoot: string;
  privacyMode: BundlePrivacyMode;
  counts: QuestionBankBundleCounts;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function resolvePrismaClient(explicit?: PrismaClient): Promise<PrismaClient> {
  if (explicit) return explicit;
  const mod = await import("@/lib/prisma");
  return mod.prisma;
}

function normalizeIdList(ids?: string[]): string[] {
  return Array.from(new Set((ids ?? []).map((id) => id.trim()).filter(Boolean)));
}

function resolveMediaAssetPath(mediaRoot: string, relativeLocator: string): string {
  if (
    !relativeLocator.startsWith("question-assets/")
    || relativeLocator.includes("..")
    || relativeLocator.includes("\\")
    || path.posix.isAbsolute(relativeLocator)
  ) {
    throw new ServiceError(`Invalid question asset locator: ${relativeLocator}`, 400);
  }
  const root = path.resolve(mediaRoot);
  const destination = path.resolve(root, ...relativeLocator.split("/"));
  const rel = path.relative(root, destination);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new ServiceError(`Question asset path escapes media root: ${relativeLocator}`, 400);
  }
  return destination;
}

function resolveSafeBundleAssetPath(bundleDir: string, relativePath: string): string | null {
  if (
    !relativePath
    || !relativePath.startsWith("assets/")
    || relativePath.includes("..")
    || relativePath.includes("\\")
    || path.posix.isAbsolute(relativePath)
    || path.isAbsolute(relativePath)
  ) {
    return null;
  }
  const subPath = relativePath.slice("assets/".length);
  if (!subPath) return null;
  const assetsRoot = path.resolve(bundleDir, "assets");
  const destination = path.resolve(assetsRoot, ...subPath.split("/"));
  const rel = path.relative(assetsRoot, destination);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return destination;
}

async function writeFileAtomic(destination: string, bytes: Uint8Array, expectedSha256: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  try {
    const existing = await fs.readFile(destination);
    if (sha256Hex(existing) === expectedSha256) {
      return;
    }
    throw new Error(`Asset hash collision on disk at ${destination}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  const tempPath = `${destination}.tmp-${randomUUID()}`;
  const handle = await fs.open(tempPath, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tempPath, destination);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

function parseDiagramAssetIds(diagramAssetIdsJson: string): string[] {
  try {
    const parsed = JSON.parse(diagramAssetIdsJson || "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  } catch {
    return [];
  }
}

function extractMaterialAssetIds(material: { fileAssetId: string; pagesJson: string }): string[] {
  const ids = [material.fileAssetId];
  try {
    const parsed = JSON.parse(material.pagesJson || "{}") as {
      pageRasterAssetIds?: unknown;
      embeddedImageAssetMap?: unknown;
    };
    if (Array.isArray(parsed.pageRasterAssetIds)) {
      for (const id of parsed.pageRasterAssetIds) {
        if (typeof id === "string" && id) ids.push(id);
      }
    }
    if (parsed.embeddedImageAssetMap && typeof parsed.embeddedImageAssetMap === "object" && !Array.isArray(parsed.embeddedImageAssetMap)) {
      for (const id of Object.values(parsed.embeddedImageAssetMap as Record<string, unknown>)) {
        if (typeof id === "string" && id) ids.push(id);
      }
    }
  } catch {
    // ignore malformed pagesJson
  }
  return ids;
}

function remapMaterialPagesJson(pagesJson: string, assetIdMap: Map<string, string>): string {
  try {
    const parsed = JSON.parse(pagesJson || "{}") as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return pagesJson;
    if (Array.isArray(parsed.pageRasterAssetIds)) {
      parsed.pageRasterAssetIds = parsed.pageRasterAssetIds.map((id) =>
        typeof id === "string" ? (assetIdMap.get(id) ?? id) : id,
      );
    }
    if (parsed.embeddedImageAssetMap && typeof parsed.embeddedImageAssetMap === "object" && !Array.isArray(parsed.embeddedImageAssetMap)) {
      const nextMap: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.embeddedImageAssetMap as Record<string, unknown>)) {
        nextMap[k] = typeof v === "string" ? (assetIdMap.get(v) ?? v) : v;
      }
      parsed.embeddedImageAssetMap = nextMap;
    }
    return JSON.stringify(parsed);
  } catch {
    return pagesJson;
  }
}

function toBundleAssetRelativePath(relativeLocator: string): string {
  const subPath = relativeLocator.startsWith("question-assets/")
    ? relativeLocator.slice("question-assets/".length)
    : relativeLocator;
  return path.posix.join("assets", subPath);
}

async function assertEmptyOrMissingTargetDir(targetDir: string): Promise<void> {
  let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
  try {
    stat = await fs.stat(targetDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (!stat.isDirectory()) {
    throw new ServiceError("导出目标路径不是目录", 400);
  }
  const entries = await fs.readdir(targetDir);
  if (entries.length > 0) {
    throw new ServiceError("导出目标目录非空，请指定全新或空目录以避免旧文件残留", 409);
  }
}

export async function exportQuestionBankBundle(input: ExportBundleInput): Promise<ExportBundleResult> {
  const db = await resolvePrismaClient(input.prismaClient);
  const mediaRoot = path.resolve(input.mediaRoot ?? studentMediaRoot());
  const targetDir = path.resolve(input.targetDir);
  const authorizedStudentIds = normalizeIdList(input.authorizedStudentIds);
  const shortlistSessionIds = normalizeIdList(input.includeShortlistSessionIds);
  const requestedQuestionIds = normalizeIdList(input.questionIds);

  let privacyMode: BundlePrivacyMode;
  if (input.mode !== undefined) {
    if (input.mode === "shareable_approved" && input.includeStudentData === true) {
      throw new ServiceError("shareable_approved mode cannot include student data", 400);
    }
    if (input.mode === "private_local_backup" && input.includeStudentData === true) {
      throw new ServiceError("private_local_backup mode redacts student responses/photos; use authorized_student_subset instead", 400);
    }
    privacyMode = input.mode;
  } else {
    privacyMode = input.includeStudentData ? "authorized_student_subset" : "shareable_approved";
  }

  const includeStudentData = privacyMode === "authorized_student_subset";

  if (!includeStudentData && shortlistSessionIds.length > 0) {
    throw new ServiceError("includeShortlistSessionIds requires authorized_student_subset mode with authorizedStudentIds", 400);
  }
  if (!includeStudentData && authorizedStudentIds.length > 0) {
    throw new ServiceError("authorizedStudentIds requires authorized_student_subset mode", 400);
  }
  if (includeStudentData && authorizedStudentIds.length === 0) {
    throw new ServiceError("Authorized export (authorized_student_subset) requires non-empty authorizedStudentIds", 400);
  }

  await assertEmptyOrMissingTargetDir(targetDir);

  let questionRows = await db.question.findMany({
    where: requestedQuestionIds.length > 0 ? { id: { in: requestedQuestionIds } } : undefined,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  if (requestedQuestionIds.length > 0 && questionRows.length > 0) {
    const seen = new Set(questionRows.map((q) => q.id));
    let pendingParentIds = questionRows
      .map((q) => q.parentQuestionId)
      .filter((id): id is string => Boolean(id && !seen.has(id)));
    while (pendingParentIds.length > 0) {
      const parents = await db.question.findMany({ where: { id: { in: pendingParentIds } } });
      pendingParentIds = [];
      for (const p of parents) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          questionRows.push(p);
          if (p.parentQuestionId && !seen.has(p.parentQuestionId)) {
            pendingParentIds.push(p.parentQuestionId);
          }
        }
      }
    }
    questionRows = questionRows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  const candidateQuestionIds = questionRows.map((q) => q.id);

  let [versions, appearances, annotations, rawUsageRecords] = candidateQuestionIds.length > 0
    ? await Promise.all([
      db.questionVersion.findMany({ where: { questionId: { in: candidateQuestionIds } }, orderBy: [{ questionId: "asc" }, { versionNumber: "asc" }] }),
      db.questionSourceAppearance.findMany({ where: { questionId: { in: candidateQuestionIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      db.questionAnnotation.findMany({ where: { questionId: { in: candidateQuestionIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      db.questionUsageRecord.findMany({ where: { questionId: { in: candidateQuestionIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    ])
    : [[], [], [], []];

  const referencedMaterialIds = Array.from(new Set(appearances.map((a) => a.materialId)));
  let sourceMaterials = requestedQuestionIds.length > 0
    ? (referencedMaterialIds.length > 0
      ? await db.sourceMaterial.findMany({ where: { id: { in: referencedMaterialIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
      : [])
    : await db.sourceMaterial.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  const heldForManualReview: HeldForManualReviewSummary = {
    materials: [],
    questions: [],
  };

  if (privacyMode === "shareable_approved") {
    const approvedMaterials: typeof sourceMaterials = [];
    for (const m of sourceMaterials) {
      if (SHAREABLE_USAGE_SCOPES.has(m.usageScope)) {
        approvedMaterials.push(m);
      } else {
        heldForManualReview.materials.push({
          id: m.id,
          title: m.title,
          usageScope: m.usageScope,
          reason: "unapproved_usage_scope",
        });
      }
    }
    const approvedMaterialIds = new Set(approvedMaterials.map((m) => m.id));

    const appearancesByQuestionId = new Map<string, typeof appearances>();
    for (const app of appearances) {
      const list = appearancesByQuestionId.get(app.questionId) ?? [];
      list.push(app);
      appearancesByQuestionId.set(app.questionId, list);
    }

    const eligibleQuestionIds = new Set<string>();
    const heldQuestionReasonById = new Map<string, HeldQuestionReviewItem["reason"]>();

    for (const q of questionRows) {
      const qApps = appearancesByQuestionId.get(q.id) ?? [];
      if (qApps.length === 0) {
        heldQuestionReasonById.set(q.id, "no_approved_appearance");
        continue;
      }
      if (qApps.some((a) => !approvedMaterialIds.has(a.materialId))) {
        heldQuestionReasonById.set(q.id, "mixed_or_unapproved_material_appearance");
        continue;
      }
      eligibleQuestionIds.add(q.id);
    }

    let pruned = true;
    while (pruned) {
      pruned = false;
      for (const q of questionRows) {
        if (!eligibleQuestionIds.has(q.id)) continue;
        if (q.parentQuestionId && !eligibleQuestionIds.has(q.parentQuestionId)) {
          eligibleQuestionIds.delete(q.id);
          heldQuestionReasonById.set(q.id, "unapproved_parent_question");
          pruned = true;
        }
      }
    }

    for (const q of questionRows) {
      const reason = heldQuestionReasonById.get(q.id);
      if (!reason) continue;
      const qApps = appearancesByQuestionId.get(q.id) ?? [];
      heldForManualReview.questions.push({
        id: q.id,
        reason,
        materialIds: Array.from(new Set(qApps.map((a) => a.materialId))),
      });
    }

    questionRows = questionRows.filter((q) => eligibleQuestionIds.has(q.id));
    versions = versions.filter((v) => eligibleQuestionIds.has(v.questionId));
    appearances = appearances.filter((a) => eligibleQuestionIds.has(a.questionId));
    annotations = annotations.filter((a) => eligibleQuestionIds.has(a.questionId));
    rawUsageRecords = rawUsageRecords.filter((u) => eligibleQuestionIds.has(u.questionId));

    const remainingMaterialIds = new Set(appearances.map((a) => a.materialId));
    sourceMaterials = requestedQuestionIds.length > 0
      ? approvedMaterials.filter((m) => remainingMaterialIds.has(m.id))
      : approvedMaterials;

    if (sourceMaterials.length === 0 || questionRows.length === 0) {
      throw new ShareableExportBlockedError(
        "没有明确核准可分享的材料或题目；未核准或私教材料已挂起待人工复核",
        heldForManualReview,
      );
    }
  }

  const exportedQuestionIds = questionRows.map((q) => q.id);

  const questionAssetIds = new Set<string>();
  for (const m of sourceMaterials) {
    if (privacyMode === "shareable_approved") {
      questionAssetIds.add(m.fileAssetId);
    } else {
      for (const assetId of extractMaterialAssetIds(m)) questionAssetIds.add(assetId);
    }
  }
  for (const v of versions) {
    if (v.originalImageAssetId) questionAssetIds.add(v.originalImageAssetId);
    for (const assetId of parseDiagramAssetIds(v.diagramAssetIdsJson)) questionAssetIds.add(assetId);
  }
  const initialQuestionAssetIds = Array.from(questionAssetIds);
  if (initialQuestionAssetIds.length > 0) {
    const derivedAssets = await db.questionAsset.findMany({
      where: {
        derivedFromAssetId: { in: initialQuestionAssetIds },
        assetKind: "display_derivative",
      },
      select: { id: true },
    });
    for (const d of derivedAssets) {
      questionAssetIds.add(d.id);
    }
  }

  let semesters: QuestionBankBundleRecords["semesters"] = [];
  let classes: QuestionBankBundleRecords["classes"] = [];
  let students: QuestionBankBundleRecords["students"] = [];
  let studentClassEnrollments: QuestionBankBundleRecords["studentClassEnrollments"] = [];
  let classSessions: QuestionBankBundleRecords["classSessions"] = [];
  let studentQuestionResponses: QuestionBankBundleRecords["studentQuestionResponses"] = [];
  let lessonQuestionShortlistItems: QuestionBankBundleRecords["lessonQuestionShortlistItems"] = [];
  const responseAssetIds = new Set<string>();
  const exportedSessionIds = new Set<string>();

  if (includeStudentData) {
    const [authStudents, authResponses, shortlistRows] = await Promise.all([
      db.student.findMany({
        where: { id: { in: authorizedStudentIds } },
        select: { id: true, name: true, studentId: true, gender: true, createdAt: true, updatedAt: true },
        orderBy: [{ id: "asc" }],
      }),
      exportedQuestionIds.length > 0
        ? db.studentQuestionResponse.findMany({
          where: { studentId: { in: authorizedStudentIds }, questionId: { in: exportedQuestionIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
        : Promise.resolve([]),
      shortlistSessionIds.length > 0 && exportedQuestionIds.length > 0
        ? db.lessonQuestionShortlistItem.findMany({
          where: { targetSessionId: { in: shortlistSessionIds }, questionId: { in: exportedQuestionIds }, status: "shortlisted" },
          orderBy: [{ targetSessionId: "asc" }, { sortOrder: "asc" }, { id: "asc" }],
        })
        : Promise.resolve([]),
    ]);

    students = authStudents.map((s) => ({
      id: s.id,
      name: s.name,
      studentId: s.studentId,
      gender: s.gender,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }));
    const foundStudentIds = new Set(students.map((s) => s.id));
    studentQuestionResponses = authResponses
      .filter((r) => foundStudentIds.has(r.studentId))
      .map((r) => {
        if (r.initialImageAssetId) responseAssetIds.add(r.initialImageAssetId);
        if (r.revisedImageAssetId) responseAssetIds.add(r.revisedImageAssetId);
        if (r.sessionId) exportedSessionIds.add(r.sessionId);
        return {
          id: r.id,
          requestHash: r.requestHash,
          idempotencyKey: r.idempotencyKey,
          questionId: r.questionId,
          questionVersionId: r.questionVersionId,
          sourceAppearanceId: r.sourceAppearanceId,
          studentId: r.studentId,
          classId: r.classId,
          sessionId: r.sessionId,
          occurredAt: r.occurredAt,
          submissionStatus: r.submissionStatus,
          assistLevel: r.assistLevel,
          outcome: r.outcome,
          classification: r.classification,
          initialAnswerText: r.initialAnswerText,
          initialImageAssetId: r.initialImageAssetId,
          initialLocatorJson: r.initialLocatorJson,
          promptsJson: r.promptsJson,
          revisedAnswerText: r.revisedAnswerText,
          revisedImageAssetId: r.revisedImageAssetId,
          score: r.score,
          maxScore: r.maxScore,
          aiDiagnosisJson: r.aiDiagnosisJson,
          teacherComment: r.teacherComment,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        };
      });

    lessonQuestionShortlistItems = shortlistRows.map((item) => {
      exportedSessionIds.add(item.targetSessionId);
      return {
        id: item.id,
        targetSessionId: item.targetSessionId,
        questionId: item.questionId,
        pinnedVersionId: item.pinnedVersionId,
        status: item.status,
        sortOrder: item.sortOrder,
        selectionReason: item.selectionReason,
        selectionSourceRef: item.selectionSourceRef,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      };
    });

    const sessionIdList = Array.from(exportedSessionIds);
    const sessionRows = sessionIdList.length > 0
      ? await db.classSession.findMany({ where: { id: { in: sessionIdList } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
      : [];
    classSessions = sessionRows.map((s) => ({
      id: s.id,
      code: s.code,
      semesterId: s.semesterId,
      semesterNumber: s.semesterNumber,
      type: s.type,
      lessonNumber: s.lessonNumber,
      displayLabel: s.displayLabel,
      disabledMetrics: s.disabledMetrics,
      metricDescriptors: s.metricDescriptors,
      date: s.date,
      classId: s.classId,
      createdAt: s.createdAt.toISOString(),
    }));

    const classIdSet = new Set<string>();
    for (const r of studentQuestionResponses) if (r.classId) classIdSet.add(r.classId);
    for (const s of classSessions) if (s.classId) classIdSet.add(s.classId);
    const classRows = classIdSet.size > 0
      ? await db.class.findMany({ where: { id: { in: Array.from(classIdSet) } }, orderBy: [{ id: "asc" }] })
      : [];
    classes = classRows.map((c) => ({
      id: c.id,
      semesterId: c.semesterId,
      code: c.code,
      name: c.name,
      deletedAt: c.deletedAt ? c.deletedAt.toISOString() : null,
      nextLessonNumber: c.nextLessonNumber,
    }));

    const semesterIdSet = new Set<string>();
    for (const c of classes) semesterIdSet.add(c.semesterId);
    for (const s of classSessions) semesterIdSet.add(s.semesterId);
    const semesterRows = semesterIdSet.size > 0
      ? await db.semester.findMany({ where: { id: { in: Array.from(semesterIdSet) } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
      : [];
    semesters = semesterRows.map((sem) => ({
      id: sem.id,
      name: sem.name,
      startDate: sem.startDate,
      endDate: sem.endDate,
      createdAt: sem.createdAt.toISOString(),
      deletedAt: sem.deletedAt ? sem.deletedAt.toISOString() : null,
      nextSchoolLessonNumber: sem.nextSchoolLessonNumber,
    }));

    if (students.length > 0 && classes.length > 0 && semesters.length > 0) {
      const enrollmentRows = await db.studentClassEnrollment.findMany({
        where: {
          studentId: { in: students.map((s) => s.id) },
          classId: { in: classes.map((c) => c.id) },
          semesterId: { in: semesters.map((s) => s.id) },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      studentClassEnrollments = enrollmentRows.map((e) => ({
        id: e.id,
        studentId: e.studentId,
        semesterId: e.semesterId,
        classId: e.classId,
        rosterStatus: e.rosterStatus,
        statusEffectiveAt: e.statusEffectiveAt.toISOString(),
        createdAt: e.createdAt.toISOString(),
        updatedAt: e.updatedAt.toISOString(),
      }));
    }
  }

  const allAssetIds = Array.from(new Set([...questionAssetIds, ...responseAssetIds]));
  const assetRows = allAssetIds.length > 0
    ? await db.questionAsset.findMany({ where: { id: { in: allAssetIds } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
    : [];
  const assetRowById = new Map(assetRows.map((row) => [row.id, row]));

  for (const id of allAssetIds) {
    const asset = assetRowById.get(id);
    if (!asset) {
      throw new ServiceError(`Referenced QuestionAsset not found: ${id}`, 404);
    }
    if (questionAssetIds.has(id) && (STUDENT_ASSET_KINDS.has(asset.assetKind) || !NON_STUDENT_ASSET_KINDS.has(asset.assetKind))) {
      throw new ServiceError(`Refusing to export non-question asset (${asset.id}, kind=${asset.assetKind}) as question/material asset`, 400);
    }
    if (!includeStudentData && (STUDENT_ASSET_KINDS.has(asset.assetKind) || !NON_STUDENT_ASSET_KINDS.has(asset.assetKind))) {
      throw new ServiceError(`Refusing to export student asset (${asset.id}, kind=${asset.assetKind}) in ${privacyMode} bundle`, 400);
    }
    if (privacyMode === "shareable_approved" && !SHAREABLE_ASSET_KINDS.has(asset.assetKind)) {
      throw new ServiceError(`Refusing to export non-shareable asset (${asset.id}, kind=${asset.assetKind}) in shareable_approved bundle`, 400);
    }
  }

  const assetPayloads: Array<{ row: (typeof assetRows)[number]; relativePath: string; bytes: Buffer }> = [];
  for (const asset of assetRows) {
    const srcPath = resolveMediaAssetPath(mediaRoot, asset.relativeLocator);
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(srcPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ServiceError(`Source QuestionAsset file missing on disk: ${asset.id} (${asset.relativeLocator})`, 404);
      }
      throw error;
    }
    const actualSha256 = sha256Hex(bytes);
    if (actualSha256 !== asset.sha256) {
      throw new ServiceError(`Source QuestionAsset SHA-256 mismatch for ${asset.id}: expected ${asset.sha256}, got ${actualSha256}`, 409);
    }
    assetPayloads.push({
      row: asset,
      relativePath: toBundleAssetRelativePath(asset.relativeLocator),
      bytes,
    });
  }

  await assertEmptyOrMissingTargetDir(targetDir);
  await fs.mkdir(targetDir, { recursive: true, mode: 0o700 });
  for (const payload of assetPayloads) {
    const destPath = resolveSafeBundleAssetPath(targetDir, payload.relativePath);
    if (!destPath) {
      throw new ServiceError(`Invalid bundle asset relativePath: ${payload.relativePath}`, 400);
    }
    await writeFileAtomic(destPath, payload.bytes, payload.row.sha256);
  }

  const questionUsageRecords: QuestionBankBundleRecords["questionUsageRecords"] = rawUsageRecords.map((u) => ({
    id: u.id,
    questionId: u.questionId,
    questionVersionId: u.questionVersionId,
    sessionId: includeStudentData && u.sessionId && exportedSessionIds.has(u.sessionId) ? u.sessionId : null,
    usageKind: u.usageKind,
    occurredAt: u.occurredAt,
    createdAt: u.createdAt.toISOString(),
  }));

  const records: QuestionBankBundleRecords = {
    assets: assetRows.map((a) => ({
      id: a.id,
      assetKind: a.assetKind,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      width: a.width,
      height: a.height,
      sha256: a.sha256,
      relativeLocator: a.relativeLocator,
      derivedFromAssetId: a.derivedFromAssetId ?? null,
      derivationMetaJson: a.derivationMetaJson ?? null,
      createdAt: a.createdAt.toISOString(),
    })),
    sourceMaterials: sourceMaterials.map((m) => ({
      id: m.id,
      sha256: m.sha256,
      title: m.title,
      sourceKind: m.sourceKind,
      fileAssetId: m.fileAssetId,
      mimeType: m.mimeType,
      pageCount: m.pageCount,
      usageScope: m.usageScope,
      originNote: privacyMode === "shareable_approved" ? null : m.originNote,
      pagesJson: privacyMode === "shareable_approved" ? "[]" : m.pagesJson,
      createdAt: m.createdAt.toISOString(),
    })),
    questions: questionRows.map((q) => ({
      id: q.id,
      subject: q.subject,
      level: q.level,
      currentVersionId: q.currentVersionId,
      parentQuestionId: q.parentQuestionId,
      analysisStatus: q.analysisStatus,
      createdAt: q.createdAt.toISOString(),
      updatedAt: q.updatedAt.toISOString(),
    })),
    questionVersions: versions.map((v) => ({
      id: v.id,
      questionId: v.questionId,
      versionNumber: v.versionNumber,
      changeKind: v.changeKind,
      sharedStemText: v.sharedStemText,
      stemText: v.stemText,
      optionsJson: v.optionsJson,
      answerText: v.answerText,
      analysisText: v.analysisText,
      analysisStatus: v.analysisStatus,
      originalImageAssetId: v.originalImageAssetId,
      diagramAssetIdsJson: v.diagramAssetIdsJson,
      createdBy: v.createdBy,
      changeNote: privacyMode === "shareable_approved" ? null : v.changeNote,
      createdAt: v.createdAt.toISOString(),
    })),
    questionSourceAppearances: appearances.map((a) => ({
      id: a.id,
      materialId: a.materialId,
      questionId: a.questionId,
      locatorFingerprint: a.locatorFingerprint,
      questionNo: a.questionNo,
      sectionTitle: a.sectionTitle,
      pageStart: a.pageStart,
      pageEnd: a.pageEnd,
      hasCrossPage: a.hasCrossPage,
      hasSharedStem: a.hasSharedStem,
      regionsJson: a.regionsJson,
      maxScore: a.maxScore,
      createdAt: a.createdAt.toISOString(),
    })),
    questionAnnotations: annotations.map((a) => ({
      id: a.id,
      questionId: a.questionId,
      questionVersionId: a.questionVersionId ?? null,
      dimension: a.dimension,
      tag: a.tag,
      description: a.description,
      evidence: a.evidence,
      targetPart: a.targetPart,
      source: a.source,
      supersedesId: a.supersedesId,
      isActive: a.isActive,
      createdAt: a.createdAt.toISOString(),
    })),
    questionUsageRecords,
    semesters,
    classes,
    students,
    studentClassEnrollments,
    classSessions,
    studentQuestionResponses,
    lessonQuestionShortlistItems,
  };

  const counts: QuestionBankBundleCounts = {
    assets: records.assets.length,
    sourceMaterials: records.sourceMaterials.length,
    questions: records.questions.length,
    questionVersions: records.questionVersions.length,
    questionSourceAppearances: records.questionSourceAppearances.length,
    questionAnnotations: records.questionAnnotations.length,
    questionUsageRecords: records.questionUsageRecords.length,
    semesters: records.semesters.length,
    classes: records.classes.length,
    students: records.students.length,
    studentClassEnrollments: records.studentClassEnrollments.length,
    classSessions: records.classSessions.length,
    studentQuestionResponses: records.studentQuestionResponses.length,
    lessonQuestionShortlistItems: records.lessonQuestionShortlistItems.length,
  };

  const manualReviewNotice = privacyMode === "shareable_approved" ? SHAREABLE_MANUAL_REVIEW_NOTICE : null;
  const manifest: QuestionBankBundleManifest = {
    format: QUESTION_BANK_BUNDLE_FORMAT,
    privacyMode,
    exportedAt: new Date().toISOString(),
    ...(manualReviewNotice ? { manualReviewNotice } : {}),
    counts,
    assets: assetPayloads.map(({ row, relativePath }) => ({
      assetId: row.id,
      assetKind: row.assetKind,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      width: row.width,
      height: row.height,
      sha256: row.sha256,
      relativePath,
    })),
  };

  await fs.writeFile(path.join(targetDir, "records.json"), JSON.stringify(records, null, 2), { mode: 0o600 });
  await fs.writeFile(path.join(targetDir, "manifest.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });

  return {
    targetDir,
    manifest,
    heldForManualReview,
    ...(manualReviewNotice ? { manualReviewNotice } : {}),
  };
}

async function loadAndVerifyBundle(bundleDir: string): Promise<{
  verification: VerifyBundleResult;
  manifest: QuestionBankBundleManifest;
  records: QuestionBankBundleRecords;
}> {
  const resolvedDir = path.resolve(bundleDir);
  const manifestRaw = await fs.readFile(path.join(resolvedDir, "manifest.json"), "utf8").catch(() => {
    throw new ServiceError(`Bundle manifest.json not found in ${resolvedDir}`, 404);
  });
  const recordsRaw = await fs.readFile(path.join(resolvedDir, "records.json"), "utf8").catch(() => {
    throw new ServiceError(`Bundle records.json not found in ${resolvedDir}`, 404);
  });

  const manifest = ManifestSchema.parse(JSON.parse(manifestRaw));
  const records = RecordsSchema.parse(JSON.parse(recordsRaw));

  const policyViolations: BundlePolicyViolation[] = [];

  if (manifest.privacyMode === "shareable_approved") {
    for (const m of records.sourceMaterials) {
      if (!SHAREABLE_USAGE_SCOPES.has(m.usageScope)) {
        policyViolations.push({
          reason: "unapproved_material_usage_scope",
          detail: `SourceMaterial ${m.id} has unapproved usageScope=${m.usageScope}`,
        });
      }
      if (m.originNote !== null) {
        policyViolations.push({
          reason: "non_null_origin_note",
          detail: `SourceMaterial ${m.id} retains non-null originNote`,
        });
      }
      if (m.pagesJson !== "[]") {
        policyViolations.push({
          reason: "non_empty_pages_json",
          detail: `SourceMaterial ${m.id} retains non-empty pagesJson`,
        });
      }
    }
    for (const v of records.questionVersions) {
      if (v.changeNote !== null) {
        policyViolations.push({
          reason: "non_null_change_note",
          detail: `QuestionVersion ${v.id} retains non-null changeNote`,
        });
      }
    }
    for (const a of records.assets) {
      if (a.assetKind === "response_crop") {
        policyViolations.push({
          reason: "student_response_asset",
          detail: `Record asset ${a.id} has assetKind=response_crop`,
        });
      } else if (!SHAREABLE_ASSET_KINDS.has(a.assetKind)) {
        policyViolations.push({
          reason: "disallowed_asset_kind_in_shareable",
          detail: `Record asset ${a.id} has disallowed assetKind=${a.assetKind}`,
        });
      }
    }
    for (const a of manifest.assets) {
      if (a.assetKind === "response_crop") {
        policyViolations.push({
          reason: "student_response_asset",
          detail: `Manifest asset ${a.assetId} has assetKind=response_crop`,
        });
      } else if (!SHAREABLE_ASSET_KINDS.has(a.assetKind)) {
        policyViolations.push({
          reason: "disallowed_asset_kind_in_shareable",
          detail: `Manifest asset ${a.assetId} has disallowed assetKind=${a.assetKind}`,
        });
      }
    }
    if (records.semesters.length > 0) {
      policyViolations.push({ reason: "semester_records_present", detail: `${records.semesters.length} semester record(s) present` });
    }
    if (records.classes.length > 0) {
      policyViolations.push({ reason: "class_records_present", detail: `${records.classes.length} class record(s) present` });
    }
    if (records.students.length > 0) {
      policyViolations.push({ reason: "student_records_present", detail: `${records.students.length} student record(s) present` });
    }
    if (records.studentClassEnrollments.length > 0) {
      policyViolations.push({ reason: "enrollment_records_present", detail: `${records.studentClassEnrollments.length} enrollment record(s) present` });
    }
    if (records.classSessions.length > 0) {
      policyViolations.push({ reason: "session_records_present", detail: `${records.classSessions.length} classSession record(s) present` });
    }
    if (records.studentQuestionResponses.length > 0) {
      policyViolations.push({ reason: "student_response_records_present", detail: `${records.studentQuestionResponses.length} studentQuestionResponse record(s) present` });
    }
    if (records.lessonQuestionShortlistItems.length > 0) {
      policyViolations.push({ reason: "shortlist_records_present", detail: `${records.lessonQuestionShortlistItems.length} shortlist item(s) present` });
    }
    for (const u of records.questionUsageRecords) {
      if (u.sessionId !== null) {
        policyViolations.push({
          reason: "usage_session_id_present",
          detail: `QuestionUsageRecord ${u.id} retains non-null sessionId`,
        });
      }
    }
  } else if (manifest.privacyMode === "private_local_backup") {
    for (const a of records.assets) {
      if (STUDENT_ASSET_KINDS.has(a.assetKind)) {
        policyViolations.push({
          reason: "student_response_asset",
          detail: `Record asset ${a.id} has assetKind=${a.assetKind} in private_local_backup`,
        });
      }
    }
    for (const a of manifest.assets) {
      if (STUDENT_ASSET_KINDS.has(a.assetKind)) {
        policyViolations.push({
          reason: "student_response_asset",
          detail: `Manifest asset ${a.assetId} has assetKind=${a.assetKind} in private_local_backup`,
        });
      }
    }
    if (records.students.length > 0 || records.studentQuestionResponses.length > 0 || records.lessonQuestionShortlistItems.length > 0) {
      policyViolations.push({
        reason: "student_records_present",
        detail: "private_local_backup must redact student/response/shortlist records",
      });
    }
  }

  const missingFiles: MissingBundleFile[] = [];
  const manifestAssetIds = new Set(manifest.assets.map((a) => a.assetId));
  for (const recAsset of records.assets) {
    if (!manifestAssetIds.has(recAsset.id)) {
      missingFiles.push({
        assetId: recAsset.id,
        relativePath: toBundleAssetRelativePath(recAsset.relativeLocator),
        expectedSha256: recAsset.sha256,
        reason: "missing",
      });
    }
  }

  const assetsRoot = path.resolve(resolvedDir, "assets");
  let realAssetsRoot: string | null = null;
  try {
    realAssetsRoot = await fs.realpath(assetsRoot);
  } catch {
    realAssetsRoot = null;
  }

  for (const entry of manifest.assets) {
    const candidate = resolveSafeBundleAssetPath(resolvedDir, entry.relativePath);
    if (!candidate) {
      missingFiles.push({
        assetId: entry.assetId,
        relativePath: entry.relativePath,
        expectedSha256: entry.sha256,
        reason: "invalid_path",
      });
      continue;
    }

    try {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        if (!realAssetsRoot) {
          missingFiles.push({
            assetId: entry.assetId,
            relativePath: entry.relativePath,
            expectedSha256: entry.sha256,
            reason: "invalid_path",
          });
          continue;
        }
        const realFile = await fs.realpath(candidate);
        const rel = path.relative(realAssetsRoot, realFile);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
          missingFiles.push({
            assetId: entry.assetId,
            relativePath: entry.relativePath,
            expectedSha256: entry.sha256,
            reason: "invalid_path",
          });
          continue;
        }
      }
      const bytes = await fs.readFile(candidate);
      const actualSha256 = sha256Hex(bytes);
      if (actualSha256 !== entry.sha256) {
        missingFiles.push({
          assetId: entry.assetId,
          relativePath: entry.relativePath,
          expectedSha256: entry.sha256,
          actualSha256,
          reason: "sha256_mismatch",
        });
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      missingFiles.push({
        assetId: entry.assetId,
        relativePath: entry.relativePath,
        expectedSha256: entry.sha256,
        reason: code === "ENOENT" || code === "ENOTDIR" ? "missing" : "invalid_path",
      });
    }
  }

  const verification: VerifyBundleResult = {
    ok: missingFiles.length === 0 && policyViolations.length === 0,
    format: manifest.format,
    privacyMode: manifest.privacyMode,
    counts: manifest.counts,
    missingFiles,
    policyViolations,
  };

  return { verification, manifest, records };
}

export async function verifyQuestionBankBundle(bundleDir: string): Promise<VerifyBundleResult> {
  const { verification } = await loadAndVerifyBundle(bundleDir);
  return verification;
}

function sortTopologically<T extends { id: string }>(
  items: T[],
  getParentId: (item: T) => string | null | undefined,
  cycleMessage: string,
): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered: T[] = [];
  const placed = new Set<string>();
  let remaining = [...items];

  while (remaining.length > 0) {
    let progressed = false;
    const deferred: T[] = [];
    for (const item of remaining) {
      const parentId = getParentId(item);
      if (!parentId || placed.has(parentId) || !byId.has(parentId)) {
        // Mark placed immediately so subsequent siblings in the same pass preserve original order.
        placed.add(item.id);
        ordered.push(item);
        progressed = true;
      } else {
        deferred.push(item);
      }
    }
    if (!progressed) {
      throw new ServiceError(cycleMessage, 400);
    }
    remaining = deferred;
  }
  return ordered;
}

function sortQuestionsTopologically(
  questions: QuestionBankBundleRecords["questions"],
): QuestionBankBundleRecords["questions"] {
  return sortTopologically(
    questions,
    (q) => q.parentQuestionId,
    "Cycle detected in Question.parentQuestionId lineage",
  );
}

function sortAnnotationsTopologically(
  annotations: QuestionBankBundleRecords["questionAnnotations"],
): QuestionBankBundleRecords["questionAnnotations"] {
  return sortTopologically(
    annotations,
    (a) => a.supersedesId,
    "Cycle detected in QuestionAnnotation.supersedesId chain",
  );
}

export async function restoreQuestionBankBundle(input: RestoreBundleInput): Promise<RestoreBundleResult> {
  const bundleDir = path.resolve(input.bundleDir);
  const { verification, manifest, records } = await loadAndVerifyBundle(bundleDir);
  if (!verification.ok) {
    throw new QuestionBankBundleVerificationError(verification.missingFiles, verification.policyViolations);
  }

  const mediaRoot = path.resolve(input.mediaRoot ?? studentMediaRoot());
  const db = await resolvePrismaClient(input.prismaClient);
  const destRelativeLocatorByAssetId = new Map<string, string>();

  for (const entry of manifest.assets) {
    const srcPath = resolveSafeBundleAssetPath(bundleDir, entry.relativePath);
    if (!srcPath) {
      throw new QuestionBankBundleVerificationError([{
        assetId: entry.assetId,
        relativePath: entry.relativePath,
        expectedSha256: entry.sha256,
        reason: "invalid_path",
      }]);
    }
    const bytes = await fs.readFile(srcPath);
    const subPath = entry.relativePath.slice("assets/".length);
    const relativeLocator = path.posix.join("question-assets", subPath);
    const destPath = resolveMediaAssetPath(mediaRoot, relativeLocator);
    await writeFileAtomic(destPath, bytes, entry.sha256);
    destRelativeLocatorByAssetId.set(entry.assetId, relativeLocator);
  }

  await db.$transaction(async (tx) => {
    const orderedAssets = sortTopologically(
      records.assets,
      (a) => a.derivedFromAssetId,
      "Cycle detected in QuestionAsset.derivedFromAssetId",
    );
    const assetIdMap = new Map<string, string>();
    for (const a of orderedAssets) {
      const existing = await tx.questionAsset.findFirst({
        where: { OR: [{ id: a.id }, { sha256: a.sha256 }] },
      });
      if (existing) {
        assetIdMap.set(a.id, existing.id);
      } else {
        await tx.questionAsset.create({
          data: {
            id: a.id,
            assetKind: a.assetKind,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            width: a.width,
            height: a.height,
            sha256: a.sha256,
            relativeLocator: destRelativeLocatorByAssetId.get(a.id) ?? a.relativeLocator,
            derivedFromAssetId: a.derivedFromAssetId
              ? (assetIdMap.get(a.derivedFromAssetId) ?? a.derivedFromAssetId)
              : null,
            derivationMetaJson: a.derivationMetaJson ?? null,
            createdAt: new Date(a.createdAt),
          },
        });
        assetIdMap.set(a.id, a.id);
      }
    }

    const materialIdMap = new Map<string, string>();
    for (const m of records.sourceMaterials) {
      const existing = await tx.sourceMaterial.findFirst({
        where: { OR: [{ id: m.id }, { sha256: m.sha256 }] },
      });
      if (existing) {
        materialIdMap.set(m.id, existing.id);
      } else {
        await tx.sourceMaterial.create({
          data: {
            id: m.id,
            sha256: m.sha256,
            title: m.title,
            sourceKind: m.sourceKind,
            fileAssetId: assetIdMap.get(m.fileAssetId) ?? m.fileAssetId,
            mimeType: m.mimeType,
            pageCount: m.pageCount,
            usageScope: m.usageScope,
            originNote: m.originNote,
            pagesJson: remapMaterialPagesJson(m.pagesJson, assetIdMap),
            createdAt: new Date(m.createdAt),
          },
        });
        materialIdMap.set(m.id, m.id);
      }
    }

    const orderedQuestions = sortQuestionsTopologically(records.questions);
    const questionIdMap = new Map<string, string>();
    for (const q of orderedQuestions) {
      const existing = await tx.question.findUnique({ where: { id: q.id } });
      if (!existing) {
        await tx.question.create({
          data: {
            id: q.id,
            subject: q.subject,
            level: q.level,
            currentVersionId: null,
            parentQuestionId: q.parentQuestionId ? (questionIdMap.get(q.parentQuestionId) ?? q.parentQuestionId) : null,
            analysisStatus: q.analysisStatus,
            createdAt: new Date(q.createdAt),
            updatedAt: new Date(q.updatedAt),
          },
        });
      }
      questionIdMap.set(q.id, q.id);
    }

    const versionIdMap = new Map<string, string>();
    for (const v of records.questionVersions) {
      const mappedQuestionId = questionIdMap.get(v.questionId) ?? v.questionId;
      const existing = await tx.questionVersion.findFirst({
        where: { OR: [{ id: v.id }, { questionId: mappedQuestionId, versionNumber: v.versionNumber }] },
      });
      if (existing) {
        versionIdMap.set(v.id, existing.id);
      } else {
        const remappedDiagrams = parseDiagramAssetIds(v.diagramAssetIdsJson).map(
          (id) => assetIdMap.get(id) ?? id,
        );
        await tx.questionVersion.create({
          data: {
            id: v.id,
            questionId: mappedQuestionId,
            versionNumber: v.versionNumber,
            changeKind: v.changeKind,
            sharedStemText: v.sharedStemText,
            stemText: v.stemText,
            optionsJson: v.optionsJson,
            answerText: v.answerText,
            analysisText: v.analysisText,
            analysisStatus: v.analysisStatus,
            originalImageAssetId: v.originalImageAssetId
              ? (assetIdMap.get(v.originalImageAssetId) ?? v.originalImageAssetId)
              : null,
            diagramAssetIdsJson: JSON.stringify(remappedDiagrams),
            createdBy: v.createdBy,
            changeNote: v.changeNote,
            createdAt: new Date(v.createdAt),
          },
        });
        versionIdMap.set(v.id, v.id);
      }
    }

    for (const q of orderedQuestions) {
      if (!q.currentVersionId) continue;
      const mappedQuestionId = questionIdMap.get(q.id) ?? q.id;
      const mappedVersionId = versionIdMap.get(q.currentVersionId) ?? q.currentVersionId;
      await tx.question.update({
        where: { id: mappedQuestionId },
        data: { currentVersionId: mappedVersionId },
      });
    }

    const appearanceIdMap = new Map<string, string>();
    for (const app of records.questionSourceAppearances) {
      const mappedMaterialId = materialIdMap.get(app.materialId) ?? app.materialId;
      const mappedQuestionId = questionIdMap.get(app.questionId) ?? app.questionId;
      const existing = await tx.questionSourceAppearance.findFirst({
        where: {
          OR: [
            { id: app.id },
            { materialId: mappedMaterialId, locatorFingerprint: app.locatorFingerprint },
          ],
        },
      });
      if (existing) {
        appearanceIdMap.set(app.id, existing.id);
      } else {
        await tx.questionSourceAppearance.create({
          data: {
            id: app.id,
            materialId: mappedMaterialId,
            questionId: mappedQuestionId,
            locatorFingerprint: app.locatorFingerprint,
            questionNo: app.questionNo,
            sectionTitle: app.sectionTitle,
            pageStart: app.pageStart,
            pageEnd: app.pageEnd,
            hasCrossPage: app.hasCrossPage,
            hasSharedStem: app.hasSharedStem,
            regionsJson: app.regionsJson,
            maxScore: app.maxScore,
            createdAt: new Date(app.createdAt),
          },
        });
        appearanceIdMap.set(app.id, app.id);
      }
    }

    const orderedAnnotations = sortAnnotationsTopologically(records.questionAnnotations);
    const annotationIdMap = new Map<string, string>();
    for (const ann of orderedAnnotations) {
      const existing = await tx.questionAnnotation.findUnique({ where: { id: ann.id } });
      if (!existing) {
        await tx.questionAnnotation.create({
          data: {
            id: ann.id,
            questionId: questionIdMap.get(ann.questionId) ?? ann.questionId,
            questionVersionId: ann.questionVersionId
              ? (versionIdMap.get(ann.questionVersionId) ?? ann.questionVersionId)
              : null,
            dimension: ann.dimension,
            tag: ann.tag,
            description: ann.description,
            evidence: ann.evidence,
            targetPart: ann.targetPart,
            source: ann.source,
            supersedesId: ann.supersedesId ? (annotationIdMap.get(ann.supersedesId) ?? ann.supersedesId) : null,
            isActive: ann.isActive,
            createdAt: new Date(ann.createdAt),
          },
        });
      }
      annotationIdMap.set(ann.id, ann.id);
    }

    const sessionIdMap = new Map<string, string>();
    const classIdMap = new Map<string, string>();
    const studentIdMap = new Map<string, string>();

    if (manifest.privacyMode === "authorized_student_subset") {
      const semesterIdMap = new Map<string, string>();
      for (const sem of records.semesters) {
        const existing = await tx.semester.findUnique({ where: { id: sem.id } });
        if (!existing) {
          await tx.semester.create({
            data: {
              id: sem.id,
              name: sem.name,
              startDate: sem.startDate,
              endDate: sem.endDate,
              createdAt: new Date(sem.createdAt),
              deletedAt: sem.deletedAt ? new Date(sem.deletedAt) : null,
              nextSchoolLessonNumber: sem.nextSchoolLessonNumber,
            },
          });
        }
        semesterIdMap.set(sem.id, sem.id);
      }

      for (const cls of records.classes) {
        const mappedSemesterId = semesterIdMap.get(cls.semesterId) ?? cls.semesterId;
        const existing = await tx.class.findFirst({
          where: { OR: [{ id: cls.id }, { semesterId: mappedSemesterId, code: cls.code }] },
        });
        if (existing) {
          classIdMap.set(cls.id, existing.id);
        } else {
          await tx.class.create({
            data: {
              id: cls.id,
              semesterId: mappedSemesterId,
              code: cls.code,
              name: cls.name,
              deletedAt: cls.deletedAt ? new Date(cls.deletedAt) : null,
              nextLessonNumber: cls.nextLessonNumber,
            },
          });
          classIdMap.set(cls.id, cls.id);
        }
      }

      for (const stu of records.students) {
        const existing = await tx.student.findFirst({
          where: { OR: [{ id: stu.id }, { studentId: stu.studentId }] },
        });
        if (existing) {
          studentIdMap.set(stu.id, existing.id);
        } else {
          await tx.student.create({
            data: {
              id: stu.id,
              name: stu.name,
              studentId: stu.studentId,
              gender: stu.gender,
              createdAt: new Date(stu.createdAt),
              updatedAt: new Date(stu.updatedAt),
            },
          });
          studentIdMap.set(stu.id, stu.id);
        }
      }

      for (const enr of records.studentClassEnrollments) {
        const mappedStudentId = studentIdMap.get(enr.studentId) ?? enr.studentId;
        const mappedSemesterId = semesterIdMap.get(enr.semesterId) ?? enr.semesterId;
        const mappedClassId = classIdMap.get(enr.classId) ?? enr.classId;
        const existing = await tx.studentClassEnrollment.findFirst({
          where: { OR: [{ id: enr.id }, { studentId: mappedStudentId, semesterId: mappedSemesterId }] },
        });
        if (!existing) {
          await tx.studentClassEnrollment.create({
            data: {
              id: enr.id,
              studentId: mappedStudentId,
              semesterId: mappedSemesterId,
              classId: mappedClassId,
              rosterStatus: enr.rosterStatus,
              statusEffectiveAt: new Date(enr.statusEffectiveAt),
              createdAt: new Date(enr.createdAt),
              updatedAt: new Date(enr.updatedAt),
            },
          });
        }
      }

      for (const sess of records.classSessions) {
        const mappedSemesterId = semesterIdMap.get(sess.semesterId) ?? sess.semesterId;
        const mappedClassId = sess.classId ? (classIdMap.get(sess.classId) ?? sess.classId) : null;
        const existing = await tx.classSession.findFirst({
          where: { OR: [{ id: sess.id }, { code: sess.code }] },
        });
        if (existing) {
          sessionIdMap.set(sess.id, existing.id);
        } else {
          await tx.classSession.create({
            data: {
              id: sess.id,
              code: sess.code,
              semesterId: mappedSemesterId,
              semesterNumber: sess.semesterNumber,
              type: sess.type,
              lessonNumber: sess.lessonNumber,
              displayLabel: sess.displayLabel,
              disabledMetrics: sess.disabledMetrics,
              metricDescriptors: sess.metricDescriptors,
              date: sess.date,
              classId: mappedClassId,
              createdAt: new Date(sess.createdAt),
            },
          });
          sessionIdMap.set(sess.id, sess.id);
        }
      }
    }

    for (const usage of records.questionUsageRecords) {
      const existing = await tx.questionUsageRecord.findUnique({ where: { id: usage.id } });
      if (!existing) {
        await tx.questionUsageRecord.create({
          data: {
            id: usage.id,
            questionId: questionIdMap.get(usage.questionId) ?? usage.questionId,
            questionVersionId: usage.questionVersionId
              ? (versionIdMap.get(usage.questionVersionId) ?? usage.questionVersionId)
              : null,
            sessionId: usage.sessionId ? (sessionIdMap.get(usage.sessionId) ?? null) : null,
            usageKind: usage.usageKind,
            occurredAt: usage.occurredAt,
            createdAt: new Date(usage.createdAt),
          },
        });
      }
    }

    if (manifest.privacyMode === "authorized_student_subset") {
      for (const resp of records.studentQuestionResponses) {
        const existing = await tx.studentQuestionResponse.findFirst({
          where: { OR: [{ id: resp.id }, { idempotencyKey: resp.idempotencyKey }] },
        });
        if (!existing) {
          await tx.studentQuestionResponse.create({
            data: {
              id: resp.id,
              requestHash: resp.requestHash,
              idempotencyKey: resp.idempotencyKey,
              questionId: questionIdMap.get(resp.questionId) ?? resp.questionId,
              questionVersionId: versionIdMap.get(resp.questionVersionId) ?? resp.questionVersionId,
              sourceAppearanceId: resp.sourceAppearanceId
                ? (appearanceIdMap.get(resp.sourceAppearanceId) ?? resp.sourceAppearanceId)
                : null,
              studentId: studentIdMap.get(resp.studentId) ?? resp.studentId,
              classId: resp.classId ? (classIdMap.get(resp.classId) ?? resp.classId) : null,
              sessionId: resp.sessionId ? (sessionIdMap.get(resp.sessionId) ?? resp.sessionId) : null,
              occurredAt: resp.occurredAt,
              submissionStatus: resp.submissionStatus,
              assistLevel: resp.assistLevel,
              outcome: resp.outcome,
              classification: resp.classification,
              initialAnswerText: resp.initialAnswerText,
              initialImageAssetId: resp.initialImageAssetId
                ? (assetIdMap.get(resp.initialImageAssetId) ?? resp.initialImageAssetId)
                : null,
              initialLocatorJson: resp.initialLocatorJson,
              promptsJson: resp.promptsJson,
              revisedAnswerText: resp.revisedAnswerText,
              revisedImageAssetId: resp.revisedImageAssetId
                ? (assetIdMap.get(resp.revisedImageAssetId) ?? resp.revisedImageAssetId)
                : null,
              score: resp.score,
              maxScore: resp.maxScore,
              aiDiagnosisJson: resp.aiDiagnosisJson,
              teacherComment: resp.teacherComment,
              createdAt: new Date(resp.createdAt),
              updatedAt: new Date(resp.updatedAt),
            },
          });
        }
      }

      for (const item of records.lessonQuestionShortlistItems) {
        const mappedSessionId = sessionIdMap.get(item.targetSessionId) ?? item.targetSessionId;
        const mappedQuestionId = questionIdMap.get(item.questionId) ?? item.questionId;
        const existing = await tx.lessonQuestionShortlistItem.findFirst({
          where: { OR: [{ id: item.id }, { targetSessionId: mappedSessionId, questionId: mappedQuestionId }] },
        });
        if (!existing) {
          await tx.lessonQuestionShortlistItem.create({
            data: {
              id: item.id,
              targetSessionId: mappedSessionId,
              questionId: mappedQuestionId,
              pinnedVersionId: item.pinnedVersionId
                ? (versionIdMap.get(item.pinnedVersionId) ?? item.pinnedVersionId)
                : null,
              status: item.status,
              sortOrder: item.sortOrder,
              selectionReason: item.selectionReason,
              selectionSourceRef: item.selectionSourceRef,
              createdAt: new Date(item.createdAt),
              updatedAt: new Date(item.updatedAt),
            },
          });
        }
      }
    }
  }, { timeout: 60_000 });

  return {
    bundleDir,
    mediaRoot,
    privacyMode: manifest.privacyMode,
    counts: manifest.counts,
  };
}
