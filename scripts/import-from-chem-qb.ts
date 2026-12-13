import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
}

interface SqliteDatabaseSync {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => SqliteDatabaseSync;
};
import type { AnnotationSource, QuestionAnalysisStatus, QuestionChangeKind } from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import { storeQuestionAsset } from "@/services/question-asset-storage";

export interface MissingArchiveFile {
  kind: "source" | "asset";
  refId: string;
  expectedPath: string;
}

export interface ImportFromChemQbInput {
  dbPath: string;
  archiveDir: string;
}

export interface ImportFromChemQbResult {
  schemaKind: "db_py" | "chem_schema";
  importedSources: number;
  deduplicatedSources: number;
  importedAssets: number;
  importedQuestions: number;
  skippedQuestions: number;
  importedVersions: number;
  importedAnnotations: number;
  missingFiles: MissingArchiveFile[];
}

const MIME_BY_EXT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".json": "application/json",
};

function mimeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function resolveArchiveCandidate(archiveDir: string, storedPath: string): string | null {
  const root = path.resolve(archiveDir);
  const cleaned = storedPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned) return null;
  const candidates = [
    cleaned,
    cleaned.replace(/^(?:data\/)?archive\//, ""),
    cleaned.replace(/^(?:data\/)?assets\//, "assets/"),
    path.posix.basename(cleaned),
  ];
  for (const rel of candidates) {
    const resolved = path.resolve(root, rel);
    const relative = path.relative(root, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return resolved;
    }
  }
  return null;
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeLevel(raw: unknown): string {
  if (typeof raw === "string" && /^L[0-3]$/.test(raw.trim())) return raw.trim();
  return "L0";
}

function normalizeAnnotationSource(raw: unknown): AnnotationSource {
  if (raw === "teacher" || raw === "classroom" || raw === "ai") return raw;
  return "ai";
}

function extractRevisionFields(contentJson: unknown): {
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
} {
  const obj = parseJsonSafe<Record<string, unknown>>(contentJson, {});
  const stem = typeof obj.stem === "string" ? obj.stem.trim() : "";
  const parts = Array.isArray(obj.parts) ? (obj.parts as Array<Record<string, unknown>>) : [];
  const partStems: string[] = [];
  const partAnswers: string[] = [];
  const partAnalyses: string[] = [];
  for (const p of parts) {
    const label = typeof p.label === "string" ? p.label : "";
    const content = typeof p.content === "string" ? p.content.trim() : "";
    const ans = typeof p.answer === "string" ? p.answer.trim() : "";
    const ana = typeof p.analysis === "string" ? p.analysis.trim() : "";
    if (content) partStems.push(`${label} ${content}`.trim());
    if (ans) partAnswers.push(`${label} ${ans}`.trim());
    if (ana) partAnalyses.push(`${label} ${ana}`.trim());
  }
  const stemText = [stem, ...partStems].filter(Boolean).join("\n") || "[空题干]";
  const rawOptions = Array.isArray(obj.options) ? obj.options : [];
  const options = rawOptions.map((item) => {
    if (typeof item === "string") return item;
    if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      return `${o.key ?? ""}. ${o.text ?? ""}`.trim();
    }
    return "";
  }).filter(Boolean);
  const rawAnswer = typeof obj.raw_answer === "string" ? obj.raw_answer.trim() : "";
  const rawAnalysis = typeof obj.raw_analysis === "string" ? obj.raw_analysis.trim() : "";
  const answerText = (rawAnswer || partAnswers.join("\n")).trim() || null;
  const analysisText = (rawAnalysis || partAnalyses.join("\n")).trim() || null;
  return { stemText, options, answerText, analysisText };
}

export async function importDbPySchema(
  db: SqliteDatabaseSync,
  archiveDir: string,
  result: ImportFromChemQbResult,
): Promise<void> {
  const sourceRows = db.prepare("SELECT * FROM sources").all() as Array<Record<string, unknown>>;
  const sourceMaterialByOldId = new Map<string, string>();
  const assetByOldId = new Map<string, string>();

  for (const src of sourceRows) {
    const oldId = String(src.id);
    const archivePath = String(src.archive_path ?? "");
    const resolved = resolveArchiveCandidate(archiveDir, archivePath);
    let buf: Buffer | null = null;
    if (resolved) {
      buf = fs.readFileSync(resolved);
    } else {
      result.missingFiles.push({ kind: "source", refId: oldId, expectedPath: archivePath });
    }
    const sha = buf ? sha256Hex(buf) : String(src.sha256 ?? "");
    const existing = sha ? await prisma.sourceMaterial.findUnique({ where: { sha256: sha } }) : null;
    if (existing) {
      sourceMaterialByOldId.set(oldId, existing.id);
      result.deduplicatedSources += 1;
      continue;
    }
    if (!buf) continue;
    const mimeType = mimeForPath(resolved ?? String(src.original_name ?? ".pdf"));
    const storedAsset = await storeQuestionAsset(buf, "source_material", mimeType);
    const material = await prisma.sourceMaterial.create({
      data: {
        sha256: sha,
        title: String(src.original_name ?? oldId),
        sourceKind: "chem_qb_import",
        fileAssetId: storedAsset.id,
        mimeType,
        pageCount: 1,
        usageScope: "private_teaching",
        originNote: `chem-qb:${oldId}`,
        pagesJson: JSON.stringify({ version: 1, needsManualRegion: false, manualRegionReason: null, pageRasterAssetIds: [], embeddedImageAssetMap: {}, pages: [], questions: [] }),
      },
    });
    sourceMaterialByOldId.set(oldId, material.id);
    result.importedSources += 1;
  }

  const hasAssetsTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='assets'").get());
  if (hasAssetsTable) {
    const assetRows = db.prepare("SELECT * FROM assets").all() as Array<Record<string, unknown>>;
    for (const ast of assetRows) {
      const oldAstId = String(ast.id);
      const filePath = String(ast.file_path ?? "");
      const resolved = resolveArchiveCandidate(archiveDir, filePath);
      if (!resolved) {
        result.missingFiles.push({ kind: "asset", refId: oldAstId, expectedPath: filePath });
        continue;
      }
      const mimeType = mimeForPath(resolved);
      if (mimeType === "application/octet-stream") continue;
      const stored = await storeQuestionAsset(fs.readFileSync(resolved), "question_crop", mimeType);
      assetByOldId.set(oldAstId, stored.id);
      result.importedAssets += 1;
    }
  }

  const questionRows = db.prepare("SELECT * FROM questions ORDER BY created_at ASC").all() as Array<Record<string, unknown>>;
  for (const q of questionRows) {
    const oldQId = String(q.id);
    const materialId = q.source_id ? sourceMaterialByOldId.get(String(q.source_id)) : undefined;
    if (!materialId) {
      result.skippedQuestions += 1;
      continue;
    }
    const locatorFingerprint = `chem-qb:${oldQId}`;
    const existingApp = await prisma.questionSourceAppearance.findUnique({
      where: { materialId_locatorFingerprint: { materialId, locatorFingerprint } },
    });
    if (existingApp) {
      result.skippedQuestions += 1;
      continue;
    }

    const revRows = db.prepare("SELECT * FROM revisions WHERE question_id = ? ORDER BY version ASC").all(oldQId) as Array<Record<string, unknown>>;
    const primaryAssetId = q.primary_asset_id ? (assetByOldId.get(String(q.primary_asset_id)) ?? null) : null;

    await prisma.$transaction(async (tx) => {
      const createdQ = await tx.question.create({
        data: {
          subject: "chemistry",
          level: normalizeLevel(q.level),
          analysisStatus: "pending_supplement",
        },
      });
      let currentVersionId: string | null = null;
      let finalStatus: QuestionAnalysisStatus = "pending_supplement";
      const revsToInsert = revRows.length > 0 ? revRows : [{ version: 1, content_json: JSON.stringify({ stem: `[chem-qb ${oldQId}]` }), source: "import" }];

      for (const rev of revsToInsert) {
        const vNum = Number(rev.version ?? 1);
        const fields = extractRevisionFields(rev.content_json);
        const status: QuestionAnalysisStatus = fields.analysisText ? "complete" : "pending_supplement";
        const changeKind: QuestionChangeKind = vNum <= 1 ? "initial_capture" : "content_revision";
        const createdV = await tx.questionVersion.create({
          data: {
            questionId: createdQ.id,
            versionNumber: vNum,
            changeKind,
            sharedStemText: null,
            stemText: fields.stemText,
            optionsJson: JSON.stringify(fields.options),
            answerText: fields.answerText,
            analysisText: fields.analysisText,
            analysisStatus: status,
            originalImageAssetId: primaryAssetId,
            diagramAssetIdsJson: "[]",
            createdBy: "import",
            changeNote: typeof rev.model_name === "string" && rev.model_name ? `chem-qb:${rev.model_name}` : null,
          },
        });
        currentVersionId = createdV.id;
        finalStatus = status;
        result.importedVersions += 1;
      }

      await tx.question.update({ where: { id: createdQ.id }, data: { currentVersionId, analysisStatus: finalStatus } });
      await tx.questionSourceAppearance.create({
        data: {
          materialId,
          questionId: createdQ.id,
          locatorFingerprint,
          questionNo: String(q.original_number || oldQId),
          sectionTitle: typeof q.question_type === "string" && q.question_type !== "未知" ? q.question_type : null,
          pageStart: 1,
          pageEnd: 1,
          hasCrossPage: false,
          hasSharedStem: false,
          regionsJson: "[]",
          maxScore: null,
        },
      });

      const hasAnnTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='annotations'").get());
      if (hasAnnTable) {
        const annRows = db.prepare("SELECT * FROM annotations WHERE question_id = ? ORDER BY created_at ASC").all(oldQId) as Array<Record<string, unknown>>;
        const annIdMap = new Map<string, string>();
        for (const ann of annRows) {
          const oldAnnId = String(ann.id);
          const oldSuper = ann.supersedes_id ? String(ann.supersedes_id) : null;
          const createdAnn = await tx.questionAnnotation.create({
            data: {
              questionId: createdQ.id,
              dimension: String(ann.dimension ?? "认知要求"),
              tag: String(ann.tag ?? ""),
              description: typeof ann.description === "string" ? ann.description : null,
              evidence: typeof ann.evidence === "string" && ann.evidence ? ann.evidence : null,
              targetPart: typeof ann.target_part === "string" ? ann.target_part : null,
              source: normalizeAnnotationSource(ann.source),
              supersedesId: oldSuper ? (annIdMap.get(oldSuper) ?? null) : null,
              isActive: Number(ann.is_active ?? 1) !== 0,
            },
          });
          annIdMap.set(oldAnnId, createdAnn.id);
          result.importedAnnotations += 1;
        }
      }
      result.importedQuestions += 1;
    });
  }
}

export async function importChemSchema(
  db: SqliteDatabaseSync,
  archiveDir: string,
  result: ImportFromChemQbResult,
): Promise<void> {
  const hasDocs = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").get());
  const materialBySha = new Map<string, string>();
  if (hasDocs) {
    const docs = db.prepare("SELECT * FROM documents").all() as Array<Record<string, unknown>>;
    for (const doc of docs) {
      const sha = String(doc.sha256 ?? "");
      const relPath = String(doc.archive_path ?? doc.file_path ?? doc.path ?? doc.name ?? "");
      const resolved = resolveArchiveCandidate(archiveDir, relPath);
      if (!resolved) {
        result.missingFiles.push({ kind: "source", refId: sha || relPath, expectedPath: relPath });
        continue;
      }
      const buf = fs.readFileSync(resolved);
      const actualSha = sha || sha256Hex(buf);
      const existing = await prisma.sourceMaterial.findUnique({ where: { sha256: actualSha } });
      if (existing) {
        materialBySha.set(actualSha, existing.id);
        result.deduplicatedSources += 1;
        continue;
      }
      const mimeType = mimeForPath(resolved);
      const asset = await storeQuestionAsset(buf, "source_material", mimeType);
      const created = await prisma.sourceMaterial.create({
        data: {
          sha256: actualSha,
          title: String(doc.title ?? doc.name ?? path.basename(resolved)),
          sourceKind: "chem_qb_import",
          fileAssetId: asset.id,
          mimeType,
          pageCount: 1,
          usageScope: "private_teaching",
          originNote: `chem-qb-doc:${actualSha.slice(0, 12)}`,
          pagesJson: JSON.stringify({ version: 1, needsManualRegion: false, manualRegionReason: null, pageRasterAssetIds: [], embeddedImageAssetMap: {}, pages: [], questions: [] }),
        },
      });
      materialBySha.set(actualSha, created.id);
      result.importedSources += 1;
    }
  }

  const rows = db.prepare("SELECT * FROM questions ORDER BY doc_sha256, q_seq").all() as Array<Record<string, unknown>>;
  for (const row of rows) {
    const oldId = String(row.id);
    const docSha = String(row.doc_sha256 ?? "");
    const materialId = materialBySha.get(docSha);
    if (!materialId) {
      result.skippedQuestions += 1;
      continue;
    }
    const locatorFingerprint = `chem-qb-split:${oldId}`;
    const existingApp = await prisma.questionSourceAppearance.findUnique({
      where: { materialId_locatorFingerprint: { materialId, locatorFingerprint } },
    });
    if (existingApp) {
      result.skippedQuestions += 1;
      continue;
    }

    const imagePaths = parseJsonSafe<string[]>(row.images_json, []);
    const diagramAssetIds: string[] = [];
    for (const imgRel of imagePaths) {
      const resolved = resolveArchiveCandidate(archiveDir, imgRel);
      if (!resolved) {
        result.missingFiles.push({ kind: "asset", refId: oldId, expectedPath: imgRel });
        continue;
      }
      const mime = mimeForPath(resolved);
      if (mime === "application/octet-stream") continue;
      const stored = await storeQuestionAsset(fs.readFileSync(resolved), "diagram_crop", mime);
      diagramAssetIds.push(stored.id);
      result.importedAssets += 1;
    }

    const options = parseJsonSafe<unknown[]>(row.options_json, []).map((o) => {
      if (typeof o === "string") return o;
      if (o && typeof o === "object") {
        const obj = o as Record<string, unknown>;
        return `${obj.key ?? ""}. ${obj.text ?? ""}`.trim();
      }
      return "";
    }).filter(Boolean);
    const analysisText = typeof row.analysis === "string" && row.analysis.trim() ? row.analysis.trim() : null;
    const answerText = typeof row.answer === "string" && row.answer.trim() ? row.answer.trim() : null;
    const status: QuestionAnalysisStatus = analysisText ? "complete" : "pending_supplement";
    const tags = parseJsonSafe<string[]>(row.knowledge_tags, []);

    await prisma.$transaction(async (tx) => {
      const createdQ = await tx.question.create({ data: { subject: "chemistry", level: "L0", analysisStatus: status } });
      const createdV = await tx.questionVersion.create({
        data: {
          questionId: createdQ.id,
          versionNumber: 1,
          changeKind: "initial_capture",
          sharedStemText: null,
          stemText: String(row.stem ?? row.raw_text ?? "").trim() || `[chem-qb ${oldId}]`,
          optionsJson: JSON.stringify(options),
          answerText,
          analysisText,
          analysisStatus: status,
          originalImageAssetId: diagramAssetIds[0] ?? null,
          diagramAssetIdsJson: JSON.stringify(diagramAssetIds),
          createdBy: "import",
          changeNote: typeof row.split_model === "string" && row.split_model ? `chem-qb:${row.split_model}` : null,
        },
      });
      await tx.question.update({ where: { id: createdQ.id }, data: { currentVersionId: createdV.id } });
      await tx.questionSourceAppearance.create({
        data: {
          materialId,
          questionId: createdQ.id,
          locatorFingerprint,
          questionNo: String(row.q_num || row.q_seq || oldId),
          sectionTitle: typeof row.section_title === "string" && row.section_title ? row.section_title : null,
          pageStart: 1,
          pageEnd: 1,
          hasCrossPage: false,
          hasSharedStem: false,
          regionsJson: "[]",
          maxScore: null,
        },
      });
      for (const tag of tags) {
        if (!tag.trim()) continue;
        await tx.questionAnnotation.create({
          data: { questionId: createdQ.id, dimension: "知识点", tag: tag.trim(), source: "ai", isActive: true },
        });
        result.importedAnnotations += 1;
      }
      result.importedVersions += 1;
      result.importedQuestions += 1;
    });
  }
}

export async function importFromChemQb(input: ImportFromChemQbInput): Promise<ImportFromChemQbResult> {
  if (!input.dbPath || !input.archiveDir) {
    throw new Error("importFromChemQb requires explicit dbPath and archiveDir");
  }
  const dbPath = path.resolve(input.dbPath);
  const archiveDir = path.resolve(input.archiveDir);
  if (!fs.existsSync(dbPath)) throw new Error(`chem-qb database not found: ${dbPath}`);

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name),
    );
    const isDbPy = tables.has("sources") && tables.has("questions") && tables.has("revisions");
    const result: ImportFromChemQbResult = {
      schemaKind: isDbPy ? "db_py" : "chem_schema",
      importedSources: 0,
      deduplicatedSources: 0,
      importedAssets: 0,
      importedQuestions: 0,
      skippedQuestions: 0,
      importedVersions: 0,
      importedAnnotations: 0,
      missingFiles: [],
    };
    if (isDbPy) {
      await importDbPySchema(db, archiveDir, result);
    } else if (tables.has("questions")) {
      await importChemSchema(db, archiveDir, result);
    } else {
      throw new Error("Unsupported chem-qb database schema: missing questions table");
    }
    return result;
  } finally {
    db.close();
  }
}

function parseCliArgs(argv: string[]): ImportFromChemQbInput {
  let dbPath = "";
  let archiveDir = "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--db" && argv[i + 1]) dbPath = argv[++i];
    else if (argv[i] === "--archive" && argv[i + 1]) archiveDir = argv[++i];
  }
  if (!dbPath || !archiveDir) {
    throw new Error("Usage: tsx scripts/import-from-chem-qb.ts --db <sqlite-path> --archive <archive-dir>");
  }
  return { dbPath, archiveDir };
}

const isEntrypoint = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  importFromChemQb(parseCliArgs(process.argv.slice(2)))
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
