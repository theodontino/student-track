/**
 * scripts/chem-qb-import-core.ts —— QB-02A 安全导入的纯计划核心（零写入）。
 *
 * 职责边界（PLANNER 批准范围）：
 * - 只读源 chem-qb 库 + 只读文件系统；可选只读目标 ST sqlite 查重复/冲突。
 * - 绝不写库、不写资产、不初始化/创建任何数据库。
 *
 * R1 审计修订（QB-02A-R1，四项 P1）：
 *  1. 路径校验：拒绝绝对路径（含 Windows 盘符/UNC，不再剥前导 / 后当相对路径）；
 *     多根命中必须收敛到同一真实文件，不同字节 ⇒ AMBIGUOUS_PATH 拒绝；
 *     目录 symlink 逃逸经 realpath 复核拒绝；仍不接受 basename-only。
 *  2. 查重身份：按 SourceMaterial 实际关联（doc sha → materialId）+ locatorFingerprint
 *     复合键查询，跨来源同指纹不再误判；校验当前版本归属/JSON 形状/资产引用，
 *     不可读、内容无效或双命中歧义 ⇒ conflict，绝不静默 skip。
 *  3. 候选数据完整性：id 非空、q_seq 为正安全整数（chem_schema：INTEGER NOT NULL +
 *     UNIQUE(doc_sha256,q_seq)，切题从 1 编号）、同文档 q_seq 唯一；stem 非空；
 *     options_json 严格解析（损坏/形状非法 ⇒ 隔离，不再静默当 []）；
 *     目标侧规范化与源一致，损坏 JSON 不得被当空参与重复判定。
 *  4. 零写入独立性由 import-from-chem-qb.ts 承担（本文件天然零写入）。
 *
 * R2 审计修订（QB-02A-R2）：
 *  - 选项契约按真实源收紧：[] 或 [{key:非空, text:非空}]；{} / {key} / 空文本 /
 *    空字符串元素一律 corrupt，源与目标共用；合法空数组保留。
 *  - 预检关联改用原始 id（预检键不 trim），空白边缘 ID 不再丢旗标；
 *    预检项缺失 ⇒ 显式阻塞（PREFLIGHT_ITEM_MISSING），不依赖 reasons 恰好非空。
 *  - 目标库不可读/缺列 ⇒ 显式 TARGET_INDEX_UNREADABLE（plan.targetDbError +
 *    候选 reasons），不再抛异常炸穿计划，也不静默；同 material 同指纹多命中
 *    ⇒ TARGET_FP_MULTI_APPEARANCE 歧义冲突；跨来源碰撞旗标只在确有他源命中时报告。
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
  contentDigest: string | null; // 规范化内容（含图片字节摘要）的 SHA-256；损坏数据为 null
  images: ImageDigest[];
  duplicateCheck: DuplicateCheck;
}

export interface ImportPlan {
  schemaKind: "chem_schema" | "unsupported";
  schemaErrors: string[];
  applyAllowed: false; // QB-02A：写入路径冻结，QB-02B 审计后才解冻
  targetCheck: DuplicateCheck;
  targetDbPath: string | null;
  /** R2/P2：目标库存在但不可读/结构漂移时的显式错误码；null = 无此问题 */
  targetDbError: string | null;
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

export interface StrictLocate {
  file: string | null; // 唯一定位到的真实文件（realpath 收敛后）
  via: string | null;
  /** 拒绝/未命中原因：PATH_ABSOLUTE / PATH_EMPTY / AMBIGUOUS_PATH / NOT_FOUND */
  reason: string | null;
}

/**
 * 严格文件定位（R1/P1-1）：只接受确定相对路径。
 * - 绝对路径（POSIX / Windows 盘符 / UNC）一律拒绝，绝不剥前导 / 降级为相对路径；
 * - 多根命中必须收敛到同一 realpath，否则 AMBIGUOUS_PATH（双根不同字节 ⇒ 不同文件）；
 * - 符号链接（文件/目录逃逸）经 lstat + realpath 双重复核拒绝；
 * - 不接受 basename-only（调用方必须给 rel_path）。
 */
export function strictLocateFile(relPathRaw: unknown, roots: string[]): StrictLocate {
  const normalized = String(relPathRaw ?? "").replace(/\\/g, "/");
  if (!normalized.trim()) return { file: null, via: null, reason: "PATH_EMPTY" };
  if (normalized.startsWith("/") || normalized.startsWith("//") || /^[A-Za-z]:\//.test(normalized)) {
    return { file: null, via: null, reason: "PATH_ABSOLUTE" };
  }
  const hits = new Map<string, string>(); // realpath -> candidate
  for (const root of roots) {
    const base = path.resolve(root);
    let resolvedBase: string;
    try {
      resolvedBase = fs.realpathSync(base);
    } catch {
      continue;
    }
    const candidate = path.resolve(resolvedBase, normalized);
    const rel = path.relative(resolvedBase, candidate);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue; // 越界：此根不命中
    let st: fs.Stats;
    try {
      st = fs.lstatSync(candidate);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue; // 拒绝符号链接文件（含逃逸）
    if (!st.isFile()) continue;
    const real = fs.realpathSync(candidate); // 目录 symlink 逃逸在此收敛到真实路径
    const realRel = path.relative(resolvedBase, real);
    if (realRel.startsWith("..") || path.isAbsolute(realRel)) continue;
    hits.set(real, candidate);
  }
  if (hits.size === 0) return { file: null, via: null, reason: "NOT_FOUND" };
  if (hits.size > 1) return { file: null, via: null, reason: "AMBIGUOUS_PATH" };
  const [file] = [...hits.values()];
  return { file, via: "rel_path", reason: null };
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

/**
 * 严格选项解析（R1/P1-3；R2 按真实源契约收紧）：
 * 真实 chem_schema 选项契约为 `[]` 或 `[{key:非空文本, text:非空文本}]`
 * （探针实测：全部非空选项均为 key+text 双字段，无空 key/text）。
 * 因此：{} / {key} / {text} / 空 key / 空 text / 空字符串元素 / 数字布尔等
 * 一律 corrupt，不再生成 "."/"A." 这类占位；合法空数组 [] 保留为合法。
 * 损坏 JSON、非数组同样 corrupt，绝不静默当 []（否则损坏数据会与空选项题误判重复）。
 * 源与目标共用本函数，保证两侧规范化一致（目标侧同样拒绝无效形状）。
 */
export function parseOptionsStrict(raw: unknown): { options: string[]; corrupt: boolean } {
  let v: unknown;
  if (typeof raw === "string") {
    if (!raw.trim()) return { options: [], corrupt: true };
    try {
      v = JSON.parse(raw);
    } catch {
      return { options: [], corrupt: true };
    }
  } else {
    v = raw;
  }
  if (!Array.isArray(v)) return { options: [], corrupt: true };
  const options: string[] = [];
  for (const o of v) {
    if (typeof o === "string") {
      if (!o.trim()) return { options: [], corrupt: true }; // 空字符串选项拒绝，不猜测
      options.push(o);
      continue;
    }
    if (o && typeof o === "object" && !Array.isArray(o)) {
      const obj = o as Record<string, unknown>;
      const key = obj.key;
      const text = obj.text;
      // 必需字段 + 非空文本：缺 key、缺 text、空/纯空白一律非法（{}、{key:"A"} 均 corrupt）
      if (typeof key !== "string" || !key.trim()) return { options: [], corrupt: true };
      if (typeof text !== "string" || !text.trim()) return { options: [], corrupt: true };
      options.push(`${key.trim()}. ${text.trim()}`);
      continue;
    }
    return { options: [], corrupt: true }; // 数字/布尔/null/嵌套数组等非法形状
  }
  return { options, corrupt: false };
}

/** q_seq 严格解析：正安全整数（chem_schema INTEGER NOT NULL + UNIQUE(doc,q_seq)，从 1 编号）。 */
function parseQSeqStrict(raw: unknown): number | null {
  let n: number;
  if (typeof raw === "number") n = raw;
  else if (typeof raw === "string" && /^[0-9]{1,15}$/.test(raw.trim())) n = Number(raw.trim());
  else return null;
  if (!Number.isSafeInteger(n) || n <= 0) return null; // Number(null)/Number("")=0 一律拦下
  return n;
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

interface TargetVersionRow {
  questionId: string;
  stemText: string;
  optionsJson: string;
  answerText: string | null;
  analysisText: string | null;
  diagramAssetIdsJson: string;
}

interface TargetIndex {
  materialBySha: Map<string, string>; // doc sha256 -> materialId
  ambiguousSha: Set<string>; // 同 sha 多行 SourceMaterial ⇒ 无法定位归属
  appearancesByFp: Map<string, Array<{ materialId: string; questionId: string }>>;
  currentVersionByQuestion: Map<string, string | null>;
  versions: Map<string, TargetVersionRow>;
  assetSha: Map<string, string>;
}

export interface TargetIndexLoad {
  idx: TargetIndex | null; // null = 未能建立索引
  /** null = 目标库不存在（正常缺省）；非空 = 存在但不可读/结构漂移（显式报告，不静默） */
  error: string | null;
}

/**
 * 只读扫描目标库（R2/P2）：
 * - 路径不存在 ⇒ { idx: null, error: null }（正常「无目标库」缺省）；
 * - 库打不开/表缺失/查询抛错（含缺列）⇒ { idx: null, error: "TARGET_INDEX_UNREADABLE…" }，
 *   由调用方显式记为未核验/冲突，绝不静默跳过，也不再让异常直接炸穿计划构建。
 */
function readTargetIndex(targetDbPath: string): TargetIndexLoad {
  if (!fs.existsSync(targetDbPath)) return { idx: null, error: null };
  let db: any;
  try {
    db = new DatabaseSync(targetDbPath, { readOnly: true });
  } catch (e) {
    return { idx: null, error: `TARGET_INDEX_UNREADABLE:open:${(e as Error).message}` };
  }
  try {
    const tables = tableNames(db);
    for (const t of ["SourceMaterial", "QuestionSourceAppearance", "Question", "QuestionVersion", "QuestionAsset"]) {
      if (!tables.has(t)) return { idx: null, error: `TARGET_INDEX_UNREADABLE:missing_table:${t}` };
    }
    const idx: TargetIndex = {
      materialBySha: new Map(),
      ambiguousSha: new Set(),
      appearancesByFp: new Map(),
      currentVersionByQuestion: new Map(),
      versions: new Map(),
      assetSha: new Map(),
    };
    for (const m of db.prepare("SELECT id, sha256 FROM SourceMaterial").all() as any[]) {
      const sha = String(m.sha256 ?? "");
      if (!sha) continue;
      if (idx.materialBySha.has(sha)) idx.ambiguousSha.add(sha); // 同 sha 双 material ⇒ 归属歧义
      else idx.materialBySha.set(sha, String(m.id));
    }
    for (const a of db.prepare(
      "SELECT materialId, locatorFingerprint, questionId FROM QuestionSourceAppearance",
    ).all() as any[]) {
      const fp = String(a.locatorFingerprint ?? "");
      const list = idx.appearancesByFp.get(fp) ?? [];
      list.push({ materialId: String(a.materialId ?? ""), questionId: String(a.questionId ?? "") });
      idx.appearancesByFp.set(fp, list);
    }
    for (const q of db.prepare("SELECT id, currentVersionId FROM Question").all() as any[]) {
      idx.currentVersionByQuestion.set(String(q.id), q.currentVersionId == null ? null : String(q.currentVersionId));
    }
    for (const v of db.prepare(
      `SELECT id, questionId, stemText, optionsJson, answerText, analysisText, diagramAssetIdsJson
       FROM QuestionVersion`,
    ).all() as any[]) {
      idx.versions.set(String(v.id), {
        questionId: String(v.questionId ?? ""),
        stemText: String(v.stemText ?? ""),
        optionsJson: String(v.optionsJson ?? ""),
        answerText: v.answerText == null ? null : String(v.answerText),
        analysisText: v.analysisText == null ? null : String(v.analysisText),
        diagramAssetIdsJson: String(v.diagramAssetIdsJson ?? ""),
      });
    }
    for (const a of db.prepare("SELECT id, sha256 FROM QuestionAsset").all() as any[]) {
      idx.assetSha.set(String(a.id), String(a.sha256 ?? ""));
    }
    return { idx, error: null };
  } catch (e) {
    // 缺列/结构漂移/任何查询抛错 ⇒ 显式「不可读」，不让异常炸穿计划构建，也不静默跳过
    return { idx: null, error: `TARGET_INDEX_UNREADABLE:query:${(e as Error).message}` };
  } finally {
    db.close();
  }
}

/**
 * 命中项的版本核验 + 摘要（R1/P1-2）：当前版本必须存在且归属该题，
 * options/diagram JSON 必须可解析，diagram 资产引用必须存在；
 * 任一失败 ⇒ problem 非空（⇒ conflict），绝不返回可比较的摘要。
 */
function resolveHitDigest(
  idx: TargetIndex,
  questionId: string,
): { digest: string | null; problem: string | null } {
  const vid = idx.currentVersionByQuestion.get(questionId);
  if (!vid) return { digest: null, problem: "EXISTING_VERSION_UNREADABLE" };
  const v = idx.versions.get(vid);
  if (!v || v.questionId !== questionId) return { digest: null, problem: "EXISTING_VERSION_OWNER_MISMATCH" };
  const opt = parseOptionsStrict(v.optionsJson);
  if (opt.corrupt) return { digest: null, problem: "EXISTING_VERSION_OPTIONS_CORRUPT" };
  let diagramIds: string[];
  try {
    const d = JSON.parse(v.diagramAssetIdsJson);
    if (!Array.isArray(d) || !d.every((x) => typeof x === "string" && x.trim() !== "")) {
      return { digest: null, problem: "EXISTING_VERSION_ASSET_REF_CORRUPT" };
    }
    diagramIds = d as string[];
  } catch {
    return { digest: null, problem: "EXISTING_VERSION_ASSET_REF_CORRUPT" };
  }
  const imageDigests: string[] = [];
  for (const id of diagramIds) {
    const sha = idx.assetSha.get(id);
    if (sha === undefined) return { digest: null, problem: "EXISTING_ASSET_REFERENCE_MISSING" };
    imageDigests.push(sha);
  }
  return {
    digest: contentDigestOf({
      stem: v.stemText,
      options: opt.options,
      answer: v.answerText ?? "",
      analysis: v.analysisText ?? "",
      imageDigests,
    }),
    problem: null,
  };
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
    targetDbError: null,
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
  // 同文档 q_seq 唯一性（chem_schema UNIQUE(doc_sha256,q_seq)）：重复 ⇒ 身份损坏，全部阻塞
  const seqCount = new Map<string, number>();
  for (const q of questionRows) {
    const s = parseQSeqStrict(q.q_seq);
    if (s === null) continue;
    const k = `${String(q.doc_sha256 ?? "")}|${s}`;
    seqCount.set(k, (seqCount.get(k) ?? 0) + 1);
  }
  for (const doc of docRows) {
    const sha = String(doc.sha256 ?? "") || null;
    const relPath = typeof doc.rel_path === "string" && doc.rel_path.trim() ? doc.rel_path.trim() : null;
    const { role } = docRoleOf(doc);
    const reasons: string[] = [];
    let file: string | null = null;
    if (!relPath) reasons.push("SOURCE_NO_REL_PATH");
    else {
      const loc = strictLocateFile(relPath, roots);
      if (loc.reason === "PATH_ABSOLUTE") reasons.push("SOURCE_PATH_ABSOLUTE");
      else if (loc.reason === "AMBIGUOUS_PATH") reasons.push("SOURCE_PATH_AMBIGUOUS");
      else if (loc.reason) reasons.push("SOURCE_NOT_STRICTLY_LOCATED");
      else file = loc.file;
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

  // ---- 目标库只读核验（可选；不可读时显式记错，不静默）----
  let targetIndex: TargetIndex | null = null;
  if (plan.targetDbPath) {
    const loaded = readTargetIndex(plan.targetDbPath);
    targetIndex = loaded.idx;
    plan.targetDbError = loaded.error;
    if (targetIndex) plan.targetCheck = "verified";
  }

  // ---- 题目：指纹 + 就绪状态 + 数据完整性 + 图片严格定位 ----
  for (const row of questionRows) {
    // R2/P1：预检键是原始 id（String(row.id ?? "")，不 trim）；查找必须用原始值，
    // 否则空白边缘 ID 会丢失预检旗标。oldId（trim 后）仅用于输出/legacy 指纹。
    const rawId = row.id == null ? "" : String(row.id);
    const oldId = rawId.trim();
    const docSha = String(row.doc_sha256 ?? "");
    const qSeq = parseQSeqStrict(row.q_seq);
    const reasons: string[] = [];
    const sourceItem = sourcePlan.get(docSha);

    if (!oldId) reasons.push("FIELD_MISSING:id");
    if (qSeq === null) reasons.push("FIELD_INVALID:q_seq");
    else if ((seqCount.get(`${docSha}|${qSeq}`) ?? 0) > 1) reasons.push("DUPLICATE_Q_SEQ_IN_DOC");

    // 图片来源：严格相对定位 + 实读字节摘要；不接受 basename-only/绝对路径
    const imgRaw = parseImageList(row.images_json);
    const images: ImageDigest[] = [];
    for (const ref of imgRaw.list) {
      const loc = strictLocateFile(ref, roots);
      if (loc.reason === "PATH_ABSOLUTE") {
        images.push({ ref, sha256: null, error: "IMAGE_PATH_ABSOLUTE" });
        reasons.push("IMAGE_PATH_ABSOLUTE");
      } else if (loc.reason === "AMBIGUOUS_PATH") {
        images.push({ ref, sha256: null, error: "IMAGE_PATH_AMBIGUOUS" });
        reasons.push("IMAGE_PATH_AMBIGUOUS");
      } else if (loc.reason) {
        images.push({ ref, sha256: null, error: "IMAGE_NOT_STRICTLY_LOCATED" });
        reasons.push("IMAGE_NOT_STRICTLY_LOCATED");
      } else {
        try {
          images.push({ ref, sha256: sha256Bytes(fs.readFileSync(loc.file!)) });
        } catch {
          images.push({ ref, sha256: null, error: "IMAGE_READ_FAILED" });
          reasons.push("IMAGE_READ_FAILED");
        }
      }
    }
    if (imgRaw.corrupt) reasons.push("IMAGES_JSON_CORRUPT");

    // 结构化题干与选项：坏数据隔离，不猜测、不丢字段、不当空
    const stem = typeof row.stem === "string" ? row.stem : "";
    if (!stem.trim()) reasons.push("STEM_EMPTY");
    const optParsed = parseOptionsStrict(row.options_json);
    if (optParsed.corrupt) reasons.push("OPTIONS_JSON_CORRUPT");

    const digest = optParsed.corrupt
      ? null
      : contentDigestOf({
          stem,
          options: optParsed.options,
          answer: String(row.answer ?? ""),
          analysis: String(row.analysis ?? ""),
          imageDigests: images.map((i) => i.sha256),
        });

    // 就绪状态（预检）：blocked → blocked；needs_fix → quarantine。
    // R2/P1：预检条目缺失 ⇒ 显式阻塞（不依赖「reasons 恰好非空」才隔离）；
    // needs_fix 但无明细 ⇒ 显式标记，仍进隔离。
    const pre = readinessById.get(rawId);
    if (sourceItem?.action === "blocked") reasons.push(...sourceItem.reasons.map((r) => `SOURCE_${r}`));
    if (!pre) {
      reasons.push("PREFLIGHT_ITEM_MISSING");
    } else {
      reasons.push(...pre.reasons);
      if (pre.readiness === "needs_fix" && !pre.reasons.length) reasons.push("PREFLIGHT_NEEDS_FIX_UNDETAILED");
    }

    let action: QuestionAction;
    const hasBlocking = reasons.some((r) =>
      r.startsWith("SOURCE_") || r.startsWith("FIELD_") || r.startsWith("SCHEMA_")
      || r === "DUPLICATE_Q_SEQ_IN_DOC" || r === "PREFLIGHT_ITEM_MISSING");
    if (hasBlocking || pre?.readiness === "blocked") action = "blocked";
    else if (reasons.length) action = "quarantine";
    else action = "import";

    // 重复/冲突核验（仅对可写候选；R1/P1-2：按 materialId+指纹复合键、校验版本归属）
    const fingerprint = `chem-qb:v1:${docSha}:${qSeq ?? "NA"}`;
    const legacyFingerprint = `chem-qb-split:${oldId}`;
    let duplicateCheck: DuplicateCheck = "unverified";
    if (action === "import") {
      if (!targetIndex) {
        reasons.push("DUPLICATE_CHECK_UNVERIFIED");
        // R2/P2：目标库存在但不可读/结构漂移 ⇒ 显式报告，不与「无目标库」混同
        if (plan.targetDbError) reasons.push(plan.targetDbError.split(":")[0]);
      } else {
        duplicateCheck = "verified";
        const allNew = targetIndex.appearancesByFp.get(fingerprint) ?? [];
        const allLegacy = targetIndex.appearancesByFp.get(legacyFingerprint) ?? [];
        if (targetIndex.ambiguousSha.has(docSha)) {
          action = "conflict";
          reasons.push("TARGET_MATERIAL_AMBIGUOUS");
        } else {
          const materialId = targetIndex.materialBySha.get(docSha);
          // 跨来源同指纹（legacy ID 碰撞）：只认本文档 material 下的命中
          const scopedNew = materialId ? allNew.filter((h) => h.materialId === materialId) : [];
          const scopedLegacy = materialId ? allLegacy.filter((h) => h.materialId === materialId) : [];
          // R2/P2：仅当确实存在「其它 material」下的命中才报告跨来源碰撞（同源命中不再误报）
          const otherHits =
            allNew.filter((h) => h.materialId !== materialId).length +
            allLegacy.filter((h) => h.materialId !== materialId).length;
          if (otherHits) reasons.push("FP_COLLISION_OTHER_SOURCE_IGNORED"); // 仅信息性，不影响 action
          if (scopedNew.length > 1 || scopedLegacy.length > 1) {
            // R2/P2：同 material 下同指纹多条 appearance ⇒ 归属歧义，不静默取首条
            action = "conflict";
            reasons.push("TARGET_FP_MULTI_APPEARANCE");
          } else if (scopedNew.length && scopedLegacy.length) {
            action = "conflict";
            reasons.push("DOUBLE_HIT_NEW_AND_LEGACY");
          } else {
            const hit = scopedNew[0] ?? scopedLegacy[0];
            if (hit) {
              const { digest: hitDigest, problem } = resolveHitDigest(targetIndex, hit.questionId);
              const legacyHit = !scopedNew.length;
              if (problem) {
                action = "conflict";
                reasons.push(problem);
              } else if (hitDigest === digest) {
                action = "skip_duplicate";
                reasons.push(legacyHit ? "LEGACY_DUPLICATE" : "DUPLICATE_FINGERPRINT");
              } else {
                action = "conflict";
                reasons.push(legacyHit ? "LEGACY_CONTENT_CONFLICT" : "CONTENT_CONFLICT");
              }
            }
          }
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