/**
 * scripts/chem-qb-import-core.ts —— QB-02A 安全导入的纯计划核心（零写入）。
 *
 * 职责边界（PLANNER 批准范围）：
 * - 只读源 chem-qb 库 + 只读文件系统；可选只读目标 ST sqlite 查重复/冲突。
 * - 绝不写库、不写资产、不初始化/创建任何数据库。
 * - 来源定位：必须有确定相对路径（rel_path / 图片相对引用）并实算 SHA；
 *   拒绝越界、符号链接逃逸、basename-only；不声称与历史图片哈希核对过。
 * - doc SHA + q_seq 只是冻结拆题快照内的来源定位（指纹），不是跨重拆题的永久身份；
 *   旧题 ID 仅用于追溯（legacy 指纹）而非身份。
 * - 就绪状态复用 QB-01 预检：blocked → blocked；needs_fix → quarantine（不进入可写候选）。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { buildPreflightReport, docRoleOf, type DocRole, type PreflightReport } from "./preflight-from-chem-qb";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => any;
};

export type SourceAction = "import" | "blocked";
export type QuestionAction = "import" | "skip_duplicate" | "conflict" | "quarantine" | "blocked";
export type DuplicateCheck = "verified" | "unverified";

export interface SourcePlanItem {
  sha256: string | null;
  relPath: string | null;
  role: DocRole;
  action: SourceAction;
  reasons: string[];
  questionCount: number;
}

export interface ImageDigest {
  ref: string;
  sha256: string | null; // 仅实际读取的字节摘要；null = 未能严格定位/读取
  error?: string;
}

export interface QuestionPlanItem {
  fingerprint: string; // chem-qb:v1:<doc_sha256>:<q_seq>（冻结快照定位，非永久身份）
  legacyFingerprint: string | null; // chem-qb-split:<旧题ID>（仅追溯/旧版重复检测）
  oldQuestionId: string;
  docSha256: string;
  qSeq: number | null;
  action: QuestionAction;
  reasons: string[];
  contentDigest: string | null; // 规范化内容（含图片字节摘要）的 SHA-256
  images: ImageDigest[];
  duplicateCheck: DuplicateCheck;
}

export interface ImportPlan {
  schemaKind: "chem_schema" | "unsupported";
  schemaErrors: string[];
  applyAllowed: false; // QB-02A：写入路径冻结，QB-02B 审计后才解冻
  targetCheck: DuplicateCheck;
  targetDbPath: string | null;
  sources: SourcePlanItem[];
  questions: QuestionPlanItem[];
  counts: Record<QuestionAction, number> & { total: number };
}

export interface ImportPlanOptions {
  dbPath: string;
  archiveDir: string;
  rootDir?: string;
  targetDbPath?: string;
}

const REQUIRED_DOC_COLUMNS = ["sha256", "rel_path", "name"];
const REQUIRED_QUESTION_COLUMNS = [
  "id", "doc_sha256", "q_seq", "stem", "raw_text", "options_json", "answer", "analysis",
  "knowledge_tags", "has_image", "images_json", "has_formula", "split_status",
];

function tableNames(db: any): Set<string> {
  return new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name),
  );
}

function tableColumns(db: any, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info("${table}")`).all() as any[]).map((r) => r.name));
}

/** 严格 schema/必需字段验证；返回错误码列表，空 = 通过。 */
export function validateChemSchema(db: any): string[] {
  const errors: string[] = [];
  const tables = tableNames(db);
  if (!tables.has("documents") || !tables.has("questions")) {
    errors.push("SCHEMA_UNSUPPORTED: missing documents/questions table");
    return errors;
  }
  for (const [table, required] of [
    ["documents", REQUIRED_DOC_COLUMNS],
    ["questions", REQUIRED_QUESTION_COLUMNS],
  ] as const) {
    const cols = tableColumns(db, table);
    const missing = required.filter((c) => !cols.has(c));
    if (missing.length) errors.push(`SCHEMA_MISSING_COLUMN:${table}:${missing.join(",")}`);
  }
  return errors;
}

/**
 * 严格文件定位：只接受确定相对路径；拒绝越界、符号链接、指向根外的真实路径。
 * 与预检的宽松候选不同——导入不接受 basename-only。
 */
export function strictLocateFile(relPath: string, roots: string[]): { file: string; via: string } | null {
  const cleaned = String(relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned || path.isAbsolute(cleaned)) return null;
  for (const root of roots) {
    const base = path.resolve(root);
    if (!fs.existsSync(base)) continue;
    const resolvedBase = fs.realpathSync(base);
    const candidate = path.resolve(resolvedBase, cleaned);
    const rel = path.relative(resolvedBase, candidate);
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(candidate);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue; // 拒绝符号链接（含逃逸）
    if (!st.isFile()) continue;
    const real = fs.realpathSync(candidate);
    const realRel = path.relative(resolvedBase, real);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) continue;
    return { file: candidate, via: "rel_path" };
  }
  return null;
}

function sha256Bytes(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** 规范化内容摘要：确定性 JSON（键序固定）+ 图片字节摘要。仅用于重复/冲突比较。 */
export function contentDigestOf(fields: {
  stem: string;
  options: unknown[];
  answer: string;
  analysis: string;
  imageDigests: Array<string | null>;
}): string {
  const canonical = JSON.stringify({
    stem: fields.stem.trim(),
    options: fields.options,
    answer: (fields.answer ?? "").trim(),
    analysis: (fields.analysis ?? "").trim(),
    images: fields.imageDigests,
  });
  return sha256Bytes(Buffer.from(canonical, "utf8"));
}

function normalizeOptions(raw: unknown): unknown[] {
  let v: unknown = [];
  if (typeof raw === "string" && raw.trim()) {
    try { v = JSON.parse(raw); } catch { v = []; }
  } else if (Array.isArray(raw)) v = raw;
  if (!Array.isArray(v)) return [];
  return v.map((o) => {
    if (typeof o === "string") return o;
    if (o && typeof o === "object") {
      const obj = o as Record<string, unknown>;
      return `${obj.key ?? ""}. ${obj.text ?? ""}`.trim();
    }
    return String(o ?? "");
  }).filter(Boolean);
}

function parseImageList(raw: unknown): { list: string[]; corrupt: boolean } {
  if (typeof raw !== "string" || !raw.trim()) return { list: [], corrupt: false };
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim() !== "")) {
      return { list: [], corrupt: true };
    }
    return { list: v as string[], corrupt: false };
  } catch {
    return { list: [], corrupt: true };
  }
}

interface TargetIndex {
  byFingerprint: Map<string, { contentDigest: string | null; legacy: boolean }>;
}

/** 只读扫描目标库既有导入指纹与规范化内容摘要；表缺失/库不存在 ⇒ null（记为未核验）。 */
function readTargetIndex(targetDbPath: string): TargetIndex | null {
  if (!fs.existsSync(targetDbPath)) return null;
  let db: any;
  try {
    db = new DatabaseSync(targetDbPath, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const tables = tableNames(db);
    for (const t of ["QuestionSourceAppearance", "QuestionVersion", "Question", "QuestionAsset"]) {
      if (!tables.has(t)) return null; // 目标库结构漂移 ⇒ 不猜，整库未核验
    }
    const rows = db.prepare(
      `SELECT a.locatorFingerprint AS fp, q.currentVersionId AS vid
       FROM QuestionSourceAppearance a JOIN Question q ON q.id = a.questionId`,
    ).all() as any[];
    const versions = new Map<string, any>();
    if (rows.length) {
      const vidList = [...new Set(rows.map((r) => String(r.vid ?? "")).filter(Boolean))];
      if (vidList.length) {
        const placeholders = vidList.map(() => "?").join(",");
        for (const v of db.prepare(
          `SELECT * FROM QuestionVersion WHERE id IN (${placeholders})`,
        ).all(...vidList) as any[]) {
          versions.set(String(v.id), v);
        }
      }
    }
    const assets = new Map<string, string>();
    for (const a of db.prepare("SELECT id, sha256 FROM QuestionAsset").all() as any[]) {
      assets.set(String(a.id), String(a.sha256));
    }
    const byFingerprint = new Map<string, { contentDigest: string | null; legacy: boolean }>();
    for (const r of rows) {
      const fp = String(r.fp ?? "");
      const v = versions.get(String(r.vid ?? ""));
      let digest: string | null = null;
      if (v) {
        let optionList: unknown[] = [];
        try { optionList = JSON.parse(String(v.optionsJson ?? "[]")); } catch { optionList = []; }
        let diagramIds: string[] = [];
        try { diagramIds = JSON.parse(String(v.diagramAssetIdsJson ?? "[]")); } catch { diagramIds = []; }
        digest = contentDigestOf({
          stem: String(v.stemText ?? ""),
          options: Array.isArray(optionList) ? optionList : [],
          answer: String(v.answerText ?? ""),
          analysis: String(v.analysisText ?? ""),
          imageDigests: diagramIds.map((id) => assets.get(String(id)) ?? null),
        });
      }
      byFingerprint.set(fp, { contentDigest: digest, legacy: fp.startsWith("chem-qb-split:") });
    }
    return { byFingerprint };
  } finally {
    db.close();
  }
}

/**
 * 构建导入计划：纯函数，零写入。
 * db 为已打开的只读源库；opts.targetDbPath 提供时做只读重复/冲突核验，
 * 不提供或不可读时全部标记 duplicateCheck=unverified，不声称已校验。
 */
export function buildImportPlan(db: any, opts: ImportPlanOptions): ImportPlan {
  const archiveDir = path.resolve(opts.archiveDir);
  const rootDir = opts.rootDir?.trim() ? path.resolve(opts.rootDir) : path.dirname(archiveDir);
  const roots = [...new Set([rootDir, archiveDir])];
  const plan: ImportPlan = {
    schemaKind: "unsupported",
    schemaErrors: [],
    applyAllowed: false,
    targetCheck: "unverified",
    targetDbPath: opts.targetDbPath ? path.resolve(opts.targetDbPath) : null,
    sources: [],
    questions: [],
    counts: { import: 0, skip_duplicate: 0, conflict: 0, quarantine: 0, blocked: 0, total: 0 },
  };

  plan.schemaErrors = validateChemSchema(db);
  if (plan.schemaErrors.length) {
    plan.counts.total = 0;
    return plan;
  }
  plan.schemaKind = "chem_schema";

  // ---- 复用 QB-01 预检的就绪状态 ----
  const preflight: PreflightReport = buildPreflightReport(db, {
    dbPath: opts.dbPath,
    archiveDir: opts.archiveDir,
    ...(opts.rootDir?.trim() ? { rootDir: opts.rootDir } : {}),
  });
  const readinessById = new Map(preflight.items.map((i) => [i.id, i]));

  // ---- 来源：严格定位 + 实算 SHA ----
  const docRows = db.prepare("SELECT * FROM documents").all() as Array<Record<string, unknown>>;
  const sourcePlan = new Map<string, SourcePlanItem>();
  const questionCountByDoc = new Map<string, number>();
  const questionRows = db.prepare("SELECT * FROM questions").all() as Array<Record<string, unknown>>;
  for (const q of questionRows) {
    const k = String(q.doc_sha256 ?? "");
    questionCountByDoc.set(k, (questionCountByDoc.get(k) ?? 0) + 1);
  }
  for (const doc of docRows) {
    const sha = String(doc.sha256 ?? "") || null;
    const relPath = typeof doc.rel_path === "string" && doc.rel_path.trim() ? doc.rel_path.trim() : null;
    const { role } = docRoleOf(doc);
    const reasons: string[] = [];
    let file: string | null = null;
    if (!relPath) reasons.push("SOURCE_NO_REL_PATH");
    else {
      const hit = strictLocateFile(relPath, roots);
      if (!hit) reasons.push("SOURCE_NOT_STRICTLY_LOCATED");
      else file = hit.file;
    }
    if (file && sha) {
      const actual = sha256Bytes(fs.readFileSync(file));
      if (actual !== sha) reasons.push("SHA_MISMATCH");
    } else if (file && !sha) {
      reasons.push("SOURCE_NO_RECORDED_SHA");
    }
    const item: SourcePlanItem = {
      sha256: sha,
      relPath,
      role,
      action: reasons.length ? "blocked" : "import",
      reasons,
      questionCount: questionCountByDoc.get(sha ?? "") ?? 0,
    };
    plan.sources.push(item);
    if (sha) sourcePlan.set(sha, item);
  }

  // ---- 目标库只读核验（可选）----
  const targetIndex = plan.targetDbPath ? readTargetIndex(plan.targetDbPath) : null;
  if (plan.targetDbPath && targetIndex) plan.targetCheck = "verified";

  // ---- 题目：指纹 + 就绪状态 + 图片严格定位 ----
  for (const row of questionRows) {
    const oldId = String(row.id ?? "");
    const docSha = String(row.doc_sha256 ?? "");
    const qSeqRaw = row.q_seq;
    const qSeq = typeof qSeqRaw === "number" ? qSeqRaw : Number.isFinite(Number(qSeqRaw)) ? Number(qSeqRaw) : null;
    const reasons: string[] = [];
    const sourceItem = sourcePlan.get(docSha);

    // 图片来源：严格相对定位 + 实读字节摘要；不接受 basename-only
    const imgRaw = parseImageList(row.images_json);
    const images: ImageDigest[] = [];
    for (const ref of imgRaw.list) {
      const hit = strictLocateFile(ref, roots);
      if (!hit) {
        images.push({ ref, sha256: null, error: "IMAGE_NOT_STRICTLY_LOCATED" });
        reasons.push("IMAGE_NOT_STRICTLY_LOCATED");
      } else {
        try {
          images.push({ ref, sha256: sha256Bytes(fs.readFileSync(hit.file)) });
        } catch {
          images.push({ ref, sha256: null, error: "IMAGE_READ_FAILED" });
          reasons.push("IMAGE_READ_FAILED");
        }
      }
    }
    if (imgRaw.corrupt) reasons.push("IMAGES_JSON_CORRUPT");

    const digest = contentDigestOf({
      stem: String(row.stem ?? ""),
      options: normalizeOptions(row.options_json),
      answer: String(row.answer ?? ""),
      analysis: String(row.analysis ?? ""),
      imageDigests: images.map((i) => i.sha256),
    });

    // 就绪状态（预检）：blocked → blocked；needs_fix → quarantine
    const pre = readinessById.get(oldId);
    if (sourceItem?.action === "blocked") reasons.push(...sourceItem.reasons.map((r) => `SOURCE_${r}`));
    else if (qSeq === null) reasons.push("FIELD_MISSING:q_seq");
    if (pre) reasons.push(...pre.reasons);

    let action: QuestionAction;
    const hasBlocking = reasons.some((r) =>
      r.startsWith("SOURCE_") || r === "FIELD_MISSING:q_seq" || r.startsWith("SCHEMA_"));
    if (hasBlocking || pre?.readiness === "blocked") action = "blocked";
    else if (reasons.length) action = "quarantine";
    else action = "import";

    // 重复/冲突核验（仅对可写候选；未读目标库 ⇒ unverified，不声称已校验）
    const fingerprint = `chem-qb:v1:${docSha}:${qSeq ?? "NA"}`;
    const legacyFingerprint = `chem-qb-split:${oldId}`;
    let duplicateCheck: DuplicateCheck = "unverified";
    if (action === "import") {
      if (!targetIndex) {
        reasons.push("DUPLICATE_CHECK_UNVERIFIED");
      } else {
        duplicateCheck = "verified";
        const hitNew = targetIndex.byFingerprint.get(fingerprint);
        const hitLegacy = targetIndex.byFingerprint.get(legacyFingerprint);
        const hit = hitNew ?? hitLegacy;
        if (hit) {
          if (hit.contentDigest === null) {
            action = "conflict";
            reasons.push(hitNew ? "EXISTING_VERSION_UNREADABLE" : "LEGACY_FINGERPRINT_VERSION_UNREADABLE");
          } else if (hit.contentDigest === digest) {
            action = "skip_duplicate";
            reasons.push(hitNew ? "DUPLICATE_FINGERPRINT" : "LEGACY_DUPLICATE");
          } else {
            action = "conflict";
            reasons.push(hitNew ? "CONTENT_CONFLICT" : "LEGACY_CONTENT_CONFLICT");
          }
          if (hitLegacy && hitNew) reasons.push("BOTH_NEW_AND_LEGACY_PRESENT");
        }
      }
    }

    plan.counts.total += 1;
    plan.counts[action] += 1;
    plan.questions.push({
      fingerprint,
      legacyFingerprint,
      oldQuestionId: oldId,
      docSha256: docSha,
      qSeq,
      action,
      reasons,
      contentDigest: digest,
      images,
      duplicateCheck,
    });
  }
  return plan;
}