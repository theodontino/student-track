import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";
import { detectStudentAnswerLeakMarkers } from "../lib/question-bank/paper-parser";
import { readDocxBuffer } from "../lib/question-bank/docx-reader";
import { buildImportPlan, parseOptionsStrict, strictLocateFile, type ImportPlanOptions, type QuestionPlanItem } from "../../scripts/chem-qb-import-core";
import { prepareAssets, safeResolve, validateAssetInput } from "../../scripts/chem-qb-import-writer";

const mime = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", webp: "image/webp",
};
type Value = string | number | null | Uint8Array | bigint;
type Row = Record<string, Value>;
interface DatabaseSync extends Disposable {
  exec(sql: string): void;
  isTransaction: boolean;
  prepare(sql: string): {
    get(...args: Value[]): Row | undefined;
    all(...args: Value[]): Row[];
    run(...args: Value[]): void;
  };
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (file: string, opts?: { readOnly: boolean }) => DatabaseSync;
};
type Input = ImportPlanOptions & { targetDbPath: string; mediaRoot: string; merge?: boolean };

async function loadAsset(roots: string[], ref: string, sha: string, diagram: boolean) {
  const { file } = strictLocateFile(ref, roots);
  if (!file || fs.statSync(file).size > 100 * 1024 * 1024) throw Error("INVALID_ASSET_PATH_OR_SIZE");
  const bytes = fs.readFileSync(file);
  const input = { bytes, expectedSha256: sha, expectedRelPath: ref };
  const { ext, locator } = validateAssetInput(input);
  const mimeType = mime[ext as keyof typeof mime];
  if (!mimeType || (diagram && !mimeType.startsWith("image/"))) throw Error("INVALID_ASSET_KIND");
  let pages: number | null = null;
  if (ext === "docx") {
    readDocxBuffer(bytes);
  } else if (ext === "pdf") {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true, verbosity: 0 });
    try {
      const doc = await task.promise;
      pages = doc.numPages;
      if (!pages) throw Error("EMPTY_DOCUMENT");
      for (let i = 1; i <= pages; i++) {
        const page = await doc.getPage(i);
        await page.getOperatorList();
        page.cleanup();
      }
    } finally { await task.destroy(); }
  } else {
    const image = sharp(bytes, { limitInputPixels: 100_000_000, failOn: "warning" });
    if ((await image.metadata()).format !== (ext === "jpg" ? "jpeg" : ext)) throw Error("IMAGE_FORMAT");
    await image.stats();
    pages = 1;
  }
  return { input, sha, locator, mimeType, pages, kind: diagram ? "diagram_crop" : "source_material" };
}
type Asset = Awaited<ReturnType<typeof loadAsset>>;

function register(db: DatabaseSync, root: string, asset: Asset) {
  const { sha, locator, mimeType, kind, input } = asset;
  const row = db.prepare("SELECT * FROM QuestionAsset WHERE sha256=?").get(sha);
  if (row?.assetKind === "response_crop") throw Error("RESPONSE_ASSET_REFUSED");
  if (row && (row.relativeLocator !== locator || row.mimeType !== mimeType || row.sizeBytes !== input.bytes.length))
    throw Error("ASSET_METADATA_CONFLICT");
  const file = safeResolve(root, locator);
  if (createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== sha) throw Error("DEST_CHANGED");
  if (row) return String(row.id);
  const id = randomUUID();
  db.prepare("INSERT INTO QuestionAsset(id,assetKind,mimeType,sizeBytes,sha256,relativeLocator,createdAt) VALUES(?,?,?,?,?,?,?)")
    .run(id, kind, mimeType, input.bytes.length, sha, locator, new Date().toISOString());
  return id;
}

function insertQuestion(db: DatabaseSync, material: string, item: QuestionPlanItem, row: Row, ids: Map<string,string>) {
  const id = randomUUID(), version = randomUUID(), now = new Date().toISOString();
  const analysis = String(row.analysis ?? "");
  const status = analysis.trim() ? "complete" : "pending_supplement";
  const num = String(row.q_num ?? "");
  const note = JSON.stringify({ chemqb: { id: row.id, qSeq: item.qSeq, splitOrder: !num.trim(),
    sectionIdx: row.section_idx, docSha256: item.docSha256, knowledgeTags: row.knowledge_tags } });
  const images = item.images.map(i => {
    const asset = ids.get(i.sha256!);
    if (!asset) throw Error("IMAGE_MISSING");
    return asset;
  });
  db.prepare("INSERT INTO Question(id,currentVersionId,analysisStatus,createdAt,updatedAt) VALUES(?,?,?,?,?)")
    .run(id, version, status, now, now);
  db.prepare(`INSERT INTO QuestionVersion(id,questionId,versionNumber,changeKind,stemText,optionsJson,
    answerText,analysisText,analysisStatus,diagramAssetIdsJson,createdBy,changeNote,createdAt)
    VALUES(?,?,1,'initial_capture',?,?,?,?,?,?,'import',?,?)`)
    .run(version, id, String(row.stem), JSON.stringify(parseOptionsStrict(row.options_json).options),
      String(row.answer), analysis || null, status, JSON.stringify(images), note, now);
  db.prepare(`INSERT INTO QuestionSourceAppearance(id,materialId,questionId,locatorFingerprint,
    questionNo,sectionTitle,pageStart,pageEnd,createdAt) VALUES(?,?,?,?,?,?,NULL,NULL,?)`)
    .run(randomUUID(), material, id, item.fingerprint, num.trim() ? num : `q${item.qSeq}`, row.section_title ?? null, now);
}

// The source snapshot pins every row used in planning. SQLite data_version on the
// same target connection changes only for other writers, including during parsing.
export async function applyChemQb(input: Input) {
  const root = fs.realpathSync(input.mediaRoot);
  if (!input.mediaRoot.trim() || !input.targetDbPath.trim()) throw Error("EXPLICIT_TARGET_REQUIRED");
  const target = fs.realpathSync(input.targetDbPath);
  const source = fs.realpathSync(input.dbPath);
  const roots = [path.resolve(input.rootDir || path.dirname(path.resolve(input.archiveDir))), path.resolve(input.archiveDir)];
  const stat = fs.statSync(target);
  const srcStat = fs.statSync(source);
  if (!fs.statSync(root).isDirectory() || !stat.isFile() || (stat.dev === srcStat.dev && stat.ino === srcStat.ino))
    throw Error("INVALID_IMPORT_TARGET");
  using src = new DatabaseSync(source, { readOnly: true });
  using db = new DatabaseSync(target);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF");
  src.exec("PRAGMA trusted_schema=OFF; BEGIN");
  const version = () => db.prepare("PRAGMA data_version").get()!.data_version;
  const initial = version();
  const checkTarget = () => {
    const current = fs.statSync(target);
    if (initial !== version() || current.dev !== stat.dev || current.ino !== stat.ino)
      throw Error("TARGET_CHANGED");
  };
  if (src.prepare("SELECT 1 FROM documents WHERE rel_path LIKE '%07_学生错题与报告%'").get()) throw Error("PRIVATE_SOURCE");
  const plan = buildImportPlan(src, { ...input, targetDbPath: target });
  if (plan.targetCheck !== "verified" || plan.schemaKind !== "chem_schema") throw Error("UNVERIFIED_IMPORT");
  if (!db.prepare("SELECT 1 FROM _prisma_migrations WHERE migration_name=? AND finished_at IS NOT NULL AND rolled_back_at IS NULL")
    .get("20261214160000_question_unknown_pages")) throw Error("MIGRATION_REQUIRED");
  if (src.prepare("SELECT 1 FROM documents GROUP BY sha256 HAVING count(*)>1").get()
    || src.prepare("SELECT 1 FROM questions GROUP BY trim(id) HAVING count(*)>1").get()) throw Error("AMBIGUOUS_SOURCE");
  if (input.merge && (plan.sources.some(d => d.action !== "import") || plan.counts.conflict ||
    plan.questions.some(q => !plan.sources.some(d => d.sha256 === q.docSha256)))) throw Error("UNSAFE_MERGE");
  const summary = { archived: 0, planned: plan.counts, inserted: 0, missingAnswer: 0, committedSources: 0 };
  const rows = src.prepare("SELECT * FROM questions WHERE doc_sha256=?");
  for (const doc of plan.sources) {
    if (doc.action !== "import" || !doc.sha256 || !doc.relPath) continue;
    const sha = doc.sha256;
    const sourceRows = rows.all(sha);
    const byId = new Map(sourceRows.map(row => [String(row.id).trim(), row]));
    if (sourceRows.length !== byId.size) throw Error("AMBIGUOUS_QUESTION_ID");
    const candidates = plan.questions.filter(q => q.docSha256 === sha && q.action === "import").flatMap(item => {
      const row = byId.get(item.oldQuestionId);
      if (!row || item.duplicateCheck !== "verified" || Number(row.q_seq) !== item.qSeq) throw Error("SOURCE_CHANGED");
      if (!String(row.answer ?? "").trim()) { summary.missingAnswer++; return []; }
      const fields = [String(row.stem), ...parseOptionsStrict(row.options_json).options,
        String(row.answer), String(row.analysis ?? "")];
      if (fields.some(text => detectStudentAnswerLeakMarkers(text).length > 0)) throw Error("STUDENT_RESPONSE_REFUSED");
      return [{ item, row }];
    });
    if (!candidates.length && !input.merge) continue;
    const original = await loadAsset(roots, doc.relPath, sha, false);
    const assets = new Map([[sha, original]]);
    const items = input.merge ? plan.questions.filter(q => q.docSha256 === sha) : candidates.map(c => c.item);
    // Preserve raw-only references as recovery evidence without silently adding them to published versions.
    if (input.merge) for (const item of items) {
      const row = byId.get(item.oldQuestionId)!;
      for (const text of [row.raw_text,row.stem,row.options_json,row.answer,row.analysis]) {
        for (const match of String(text).matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
          const ref = match[1];
          if (item.images.some(i => i.ref === ref)) continue;
          const file = strictLocateFile(ref,roots).file;
          if (!file || !ref.startsWith("assets/") || ref.includes("..")) throw Error("INVALID_EXTRA_IMAGE");
          item.images.push({ref,sha256:createHash("sha256").update(fs.readFileSync(file)).digest("hex")});
        }
      }
    }
    for (const item of items) for (const image of item.images) {
      if (!image.sha256 || image.sha256 === sha) throw Error("INVALID_IMAGE_REFERENCE");
      if (!assets.has(image.sha256)) assets.set(image.sha256, await loadAsset(roots, image.ref, image.sha256, true));
    }
    const batch = prepareAssets({ root, assets: Array.from(assets.values(), a => a.input) });
    if (batch.durabilityDegraded || batch.results.some(r => !r.durable)) throw Error("SYNC_FAILED");
    db.exec("BEGIN IMMEDIATE");
    try {
      checkTarget();
      const ids = new Map(Array.from(assets, ([key, a]) => [key, register(db, root, a)]));
      const existing = db.prepare("SELECT * FROM SourceMaterial WHERE sha256=?").get(sha);
      const material = existing ? String(existing.id) : randomUUID();
      if (existing && (existing.fileAssetId !== ids.get(sha) || existing.mimeType !== original.mimeType))
        throw Error("SOURCE_ASSET_CONFLICT");
      if (!existing) {
        const title = src.prepare("SELECT name FROM documents WHERE sha256=?").get(sha)?.name;
        db.prepare(`INSERT INTO SourceMaterial(id,sha256,title,sourceKind,fileAssetId,mimeType,pageCount,originNote,createdAt)
          VALUES(?,?,?,'chem_qb_import',?,?,?,?,?)`).run(material, sha, String(title || path.basename(doc.relPath)),
            ids.get(sha)!, original.mimeType, original.pages, JSON.stringify({ chemqb: { docRelPath: doc.relPath, role: doc.role } }), new Date().toISOString());
      }
      for (const { item, row } of candidates) insertQuestion(db, material, item, row, ids);
      if (input.merge) {
        const originalJson = JSON.stringify(src.prepare("SELECT * FROM documents WHERE sha256=?").get(sha));
        const prior = db.prepare("SELECT * FROM BankSourceRecord WHERE materialId=?").get(material);
        if (prior && prior.originalJson !== originalJson) throw Error("SOURCE_METADATA_CHANGED");
        if (!prior) db.prepare("INSERT INTO BankSourceRecord VALUES (?,?)").run(material, originalJson);
        for (const item of items) {
          const row = byId.get(item.oldQuestionId)!;
          const raw = JSON.stringify(row);
          const images = JSON.stringify(item.images.map(i => ({ref:i.ref,id:ids.get(i.sha256!)})));
          const priorItem = db.prepare("SELECT * FROM BankIntake WHERE id=?").get(String(row.id));
          if (priorItem) {
            if (priorItem.originalJson !== raw || priorItem.materialId !== material)
              throw Error("ARCHIVE_CHANGED");
            if (priorItem.imagesJson !== images) {
              if (priorItem.questionId || priorItem.draft) throw Error("ARCHIVE_IMAGE_CONFLICT");
              db.prepare("UPDATE BankIntake SET imagesJson=?,revision=revision+1 WHERE id=?").run(images,String(row.id));
            }
            continue;
          }
          const hit = db.prepare("SELECT questionId FROM QuestionSourceAppearance WHERE materialId=? AND locatorFingerprint IN (?,?)")
            .get(material,item.fingerprint,item.legacyFingerprint);
          const reasons = [...item.reasons];
          if (!String(row.answer ?? "").trim()) reasons.push("MISSING_ANSWER");
          db.prepare("INSERT INTO BankIntake(id,materialId,fingerprint,originalJson,imagesJson,issues,questionId) VALUES(?,?,?,?,?,?,?)")
            .run(String(row.id),material,item.fingerprint,raw,images,JSON.stringify(reasons),hit?.questionId ?? null);
          summary.archived++;
        }
      }
      db.exec("COMMIT");
      summary.committedSources++;
      summary.inserted += candidates.length;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
  checkTarget();
  return summary;
}
