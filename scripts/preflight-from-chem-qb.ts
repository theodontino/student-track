/**
 * scripts/preflight-from-chem-qb.ts —— chem-qb → ST 迁移预检（只读，QB-01/R1）。
 *
 * 与 import-from-chem-qb.ts 同源的 chem_schema 认知，但**绝不写库**：
 * 只依赖 node 内置模块（node:sqlite 以 readOnly 打开），不 import Prisma，
 * 不需要 ST 数据库，可对任意 chem-qb 库做体检。
 *
 * R1 审计修订：
 *  1. 答案/解析预期改用 chem-qb 真实 has_answer 枚举（解析版/原卷/仅答案/未知），
 *     枚举为「未知」时才退回文档名启发式（解析/原卷|题目版|学生版/答案）。
 *  2. 解析版缺解析计入待修复（ANALYSIS_LOST_SUSPECTED）；仅答案版缺解析不算缺陷。
 *  3. images_json 损坏不再静默吞掉；并做三方一致性检查：
 *     has_image 标志 vs 图片清单、正文/raw_text 的 Markdown 图片引用 vs 清单。
 *     任何不一致 ⇒ 待修复（IMAGES_JSON_CORRUPT / IMAGE_REFS_MISMATCH / HAS_IMAGE_MISMATCH），不猜测。
 *  4. --out 拒绝覆盖已有文件，拒绝写入受保护路径（库文件、归档根、chem-qb 根）。
 *  5. 未提供 --root 时默认取归档根的上一级（chem-qb 惯例：data/ 的父目录才是项目根），
 *     且 rel_path 依次对 --root 与 --archive 两个根尝试。
 *
 * 用法：
 *   npx tsx scripts/preflight-from-chem-qb.ts --db <qb.db> --archive <归档根> [--root <chem-qb根>] [--out report.json]
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => any;
};

export type Readiness = "migratable" | "needs_fix" | "blocked";
/** chem-qb documents.has_answer 的真实枚举 + 推断不出时的 unknown。 */
export type DocRole = "analysis" | "original" | "answer_only" | "unknown";

export interface PreflightOptions {
  dbPath: string;
  archiveDir: string;
  rootDir?: string;
}

export interface DocCheck {
  sha256: string;
  name: string;
  located: boolean;
  locatedVia: string | null;
  hashVerified: boolean | null; // null = 未定位到文件，无从验证
  role: DocRole;
  roleFrom: "enum" | "name" | "unknown";
}

export interface QuestionCheck {
  id: string;
  docSha256: string;
  readiness: Readiness;
  reasons: string[]; // 稳定代码，见 buildPreflightReport 注释
}

export interface PreflightReport {
  schemaKind: "chem_schema" | "unsupported";
  documents: {
    total: number;
    located: number;
    notFound: number;
    hashOk: number;
    hashMismatch: number;
    hashUnknown: number;
    role: Record<DocRole, number>;
    roleFrom: Record<"enum" | "name" | "unknown", number>;
  };
  questions: {
    total: number;
    linked: number;
    orphan: number;
    flags: {
      formulaPlaceholder: number;
      missingAnswer: number;
      missingAnalysis: number;
      splitNotDone: number;
      imageRefsTotal: number;
      imageRefsMissing: number;
      questionsWithMissingImage: number;
      imagesJsonCorrupt: number;
      imageRefsMismatch: number;
      hasImageMismatch: number;
      imageRawOnly: number;
    };
    answerGap: Record<"suspectedLost" | "originallyAbsent" | "unknownDoc", number>;
    analysisGap: Record<"suspectedLost" | "notExpected" | "unknownDoc", number>;
    readiness: Record<Readiness, number>;
    reasonCounts: Record<string, number>;
  };
  items: QuestionCheck[];
}

/** 与 import-from-chem-qb.ts 的 resolveArchiveCandidate 同一套候选逻辑。 */
export function resolveArchiveCandidate(archiveDir: string, storedPath: string): string | null {
  const root = path.resolve(archiveDir);
  const cleaned = String(storedPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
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
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  }
  return null;
}

/**
 * 文档定位：rel_path 依次对 rootDir、archiveDir 尝试；
 * 再退回导入脚本的 archive 候选（archive_path/file_path/path/name）。
 */
export function locateDocument(
  doc: Record<string, unknown>,
  roots: string[],
  archiveDir: string,
): { file: string; via: string } | null {
  const rel = typeof doc.rel_path === "string" ? doc.rel_path.trim() : "";
  if (rel) {
    for (const rootDir of roots) {
      const base = path.resolve(rootDir);
      const resolved = path.resolve(base, rel);
      const r = path.relative(base, resolved);
      if (!r.startsWith("..") && !path.isAbsolute(r) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return { file: resolved, via: "rel_path" };
      }
    }
  }
  const fallbackRef = [doc.archive_path, doc.file_path, doc.path, doc.name]
    .find((v) => typeof v === "string" && String(v).trim()) as string | undefined;
  if (fallbackRef) {
    const resolved = resolveArchiveCandidate(archiveDir, fallbackRef);
    if (resolved) return { file: resolved, via: "archive_candidate" };
  }
  return null;
}

export function sha256File(file: string): string {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1 << 20);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/**
 * 文档角色：优先 chem-qb 真实 has_answer 枚举；
 * 枚举缺失或为「未知」时才按文档名启发式（顺序：解析 > 原卷/题目版/学生版 > 答案）。
 */
export function docRoleOf(doc: Record<string, unknown>): { role: DocRole; from: "enum" | "name" | "unknown" } {
  const ha = typeof doc.has_answer === "string" ? doc.has_answer.trim() : "";
  if (ha === "解析版") return { role: "analysis", from: "enum" };
  if (ha === "原卷") return { role: "original", from: "enum" };
  if (ha === "仅答案") return { role: "answer_only", from: "enum" };
  const name = [doc.name, doc.rel_path].filter((v) => typeof v === "string").join(" ");
  if (/解析/.test(name)) return { role: "analysis", from: "name" };
  if (/原卷|题目版|学生版/.test(name)) return { role: "original", from: "name" };
  if (/答案/.test(name)) return { role: "answer_only", from: "name" };
  return { role: "unknown", from: "unknown" };
}

/** 各角色对答案/解析的预期。 */
export function expectationsOf(role: DocRole): { answer: boolean; analysis: boolean; known: boolean } {
  switch (role) {
    case "analysis": return { answer: true, analysis: true, known: true };
    case "original": return { answer: false, analysis: false, known: true };
    case "answer_only": return { answer: true, analysis: false, known: true };
    default: return { answer: false, analysis: false, known: false };
  }
}

/** R2/R05+R04a：root 推断统一入口——未提供 --root 时取归档根上一级
 *  （chem-qb 惯例 data/ 的父目录是项目根）。CLI 缺省传空串，空串不是 nullish。 */
export function inferRootDir(opts: { archiveDir: string; rootDir?: string }): string {
  const rootArg = typeof opts.rootDir === "string" && opts.rootDir.trim() ? opts.rootDir : undefined;
  return path.resolve(rootArg ?? path.dirname(path.resolve(opts.archiveDir)));
}

const MD_IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

/** 解析 JSON 数组；损坏或含非法元素（非非空字符串）时 corrupt=true，不猜测、不当空。 */
function parseJsonArraySafe(raw: unknown): { list: string[]; corrupt: boolean } {
  if (typeof raw !== "string" || !raw.trim()) return { list: [], corrupt: false };
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return { list: [], corrupt: true };
    if (!v.every((x) => typeof x === "string" && x.trim() !== "")) return { list: [], corrupt: true };
    return { list: v as string[], corrupt: false };
  } catch {
    return { list: [], corrupt: true };
  }
}

function mdImageRefs(texts: string[]): string[] {
  const refs: string[] = [];
  for (const t of texts) {
    MD_IMAGE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MD_IMAGE_RE.exec(t))) refs.push(m[1]);
  }
  return refs;
}

export function buildPreflightReport(db: any, opts: PreflightOptions): PreflightReport {
  const archiveDir = path.resolve(opts.archiveDir);
  // R2/R04a：root 推断与 --out 保护规则统一走 inferRootDir
  const rootDir = inferRootDir(opts);
  const roots = [...new Set([rootDir, archiveDir])];

  const report: PreflightReport = {
    schemaKind: "unsupported",
    documents: { total: 0, located: 0, notFound: 0, hashOk: 0, hashMismatch: 0, hashUnknown: 0,
      role: { analysis: 0, original: 0, answer_only: 0, unknown: 0 },
      roleFrom: { enum: 0, name: 0, unknown: 0 } },
    questions: { total: 0, linked: 0, orphan: 0,
      flags: { formulaPlaceholder: 0, missingAnswer: 0, missingAnalysis: 0, splitNotDone: 0,
        imageRefsTotal: 0, imageRefsMissing: 0, questionsWithMissingImage: 0,
        imagesJsonCorrupt: 0, imageRefsMismatch: 0, hasImageMismatch: 0, imageRawOnly: 0 },
      answerGap: { suspectedLost: 0, originallyAbsent: 0, unknownDoc: 0 },
      analysisGap: { suspectedLost: 0, notExpected: 0, unknownDoc: 0 },
      readiness: { migratable: 0, needs_fix: 0, blocked: 0 }, reasonCounts: {} },
    items: [],
  };

  // ---- 第 1 层：documents 定位 + 哈希（两个独立维度）----
  const docChecks = new Map<string, DocCheck>();
  const tableNames = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name),
  );
  if (tableNames.has("documents")) {
    const docs = db.prepare("SELECT * FROM documents").all() as Array<Record<string, unknown>>;
    for (const doc of docs) {
      const sha = String(doc.sha256 ?? "");
      const { role, from } = docRoleOf(doc);
      const check: DocCheck = {
        sha256: sha,
        name: String(doc.name ?? doc.rel_path ?? ""),
        located: false,
        locatedVia: null,
        hashVerified: null,
        role,
        roleFrom: from,
      };
      const hit = locateDocument(doc, roots, archiveDir);
      if (hit) {
        check.located = true;
        check.locatedVia = hit.via;
        check.hashVerified = sha256File(hit.file) === sha; // 不符 ⇒ 视同不可用
      }
      docChecks.set(sha, check);
      report.documents.total += 1;
      report.documents.role[role] += 1;
      report.documents.roleFrom[from] += 1;
      if (!check.located) report.documents.notFound += 1;
      else report.documents.located += 1;
      if (check.hashVerified === true) report.documents.hashOk += 1;
      else if (check.hashVerified === false) report.documents.hashMismatch += 1;
      else report.documents.hashUnknown += 1;
    }
  }
  if (!tableNames.has("questions")) return report;
  report.schemaKind = "chem_schema";

  // ---- 第 2~4 层：questions ----
  const rows = db.prepare("SELECT * FROM questions").all() as Array<Record<string, unknown>>;
  for (const row of rows) {
    const id = String(row.id ?? "");
    const docSha = String(row.doc_sha256 ?? "");
    const doc = docChecks.get(docSha);
    const reasons: string[] = [];

    if (!doc) {
      reasons.push("ORPHAN_QUESTION");
    } else {
      if (!doc.located) reasons.push("DOC_NOT_FOUND");
      else if (doc.hashVerified === false) reasons.push("SHA_MISMATCH");
    }
    const stem = String(row.stem ?? "").trim();
    const rawText = String(row.raw_text ?? "").trim();
    if (!stem && !rawText) reasons.push("EMPTY_STEM");

    // 质量旗标（允许重叠，仅统计用）
    const textBlob = [stem, String(row.options_json ?? ""), String(row.answer ?? ""), String(row.analysis ?? "")].join("\n");
    const hasFormula = textBlob.includes("[FORMULA]") || Number(row.has_formula ?? 0) === 1;
    if (hasFormula) report.questions.flags.formulaPlaceholder += 1;

    const answer = String(row.answer ?? "").trim();
    const analysis = String(row.analysis ?? "").trim();
    const { answer: answerExpected, analysis: analysisExpected, known } =
      expectationsOf(doc?.role ?? "unknown");

    if (!answer) {
      report.questions.flags.missingAnswer += 1;
      if (!known) { report.questions.answerGap.unknownDoc += 1; reasons.push("ANSWER_MISSING_UNKNOWN_DOC"); }
      else if (answerExpected) { report.questions.answerGap.suspectedLost += 1; reasons.push("ANSWER_LOST_SUSPECTED"); }
      else report.questions.answerGap.originallyAbsent += 1;
    }
    if (!analysis) {
      report.questions.flags.missingAnalysis += 1;
      // R1-2：解析版缺解析⇒疑丢失；仅答案版/原卷缺解析不算缺陷
      if (!known) { report.questions.analysisGap.unknownDoc += 1; reasons.push("ANALYSIS_MISSING_UNKNOWN_DOC"); }
      else if (analysisExpected) { report.questions.analysisGap.suspectedLost += 1; reasons.push("ANALYSIS_LOST_SUSPECTED"); }
      else report.questions.analysisGap.notExpected += 1;
    }

    const splitStatus = String(row.split_status ?? "");
    if (splitStatus !== "done") { report.questions.flags.splitNotDone += 1; reasons.push("SPLIT_NOT_DONE"); }

    // R1-3：图片三方一致性——清单损坏 / 正文引用 vs 清单 / has_image vs 清单
    const img = parseJsonArraySafe(row.images_json);
    if (img.corrupt) {
      report.questions.flags.imagesJsonCorrupt += 1;
      reasons.push("IMAGES_JSON_CORRUPT");
    }
    // R2/R03a：raw_text 与结构化字段（stem/options/answer/analysis）分开与清单比对，
    // 防止原文引用掩盖结构化题目丢引用的情况。
    const listSet = new Set(img.list);
    const structuredRefs = new Set(mdImageRefs([
      stem, String(row.options_json ?? ""), String(row.answer ?? ""), String(row.analysis ?? ""),
    ]));
    const rawRefs = new Set(mdImageRefs([rawText]));
    const refsDiffer =
      structuredRefs.size !== listSet.size ||
      [...structuredRefs].some((r) => !listSet.has(r)) ||
      [...listSet].some((r) => !structuredRefs.has(r));
    if (refsDiffer) {
      report.questions.flags.imageRefsMismatch += 1;
      reasons.push("IMAGE_REFS_MISMATCH");
    }
    // raw-only 图：仅存于原文、清单未收录 ⇒ 待核验；不计为文件缺失，不猜测
    if ([...rawRefs].some((r) => !listSet.has(r))) {
      report.questions.flags.imageRawOnly += 1;
      reasons.push("IMAGE_RAW_ONLY_REF");
    }
    const hasImageFlag = Number(row.has_image ?? 0) === 1;
    if (hasImageFlag !== (img.list.length > 0)) {
      report.questions.flags.hasImageMismatch += 1;
      reasons.push("HAS_IMAGE_MISMATCH");
    }
    // 磁盘存在性（清单 ∪ 结构化正文引用；raw-only 引用不计入，避免误称文件缺失）
    let qMissingImg = 0;
    const seen = new Set<string>();
    for (const ref of [...img.list, ...structuredRefs]) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      report.questions.flags.imageRefsTotal += 1;
      if (!resolveArchiveCandidate(archiveDir, ref)) {
        report.questions.flags.imageRefsMissing += 1;
        qMissingImg += 1;
      }
    }
    if (qMissingImg > 0) {
      report.questions.flags.questionsWithMissingImage += 1;
      reasons.push("IMAGE_MISSING");
    }

    if (hasFormula) reasons.push("FORMULA_PLACEHOLDER");

    // 互斥就绪状态：阻塞 > 待修复 > 可迁移
    const blocking = ["ORPHAN_QUESTION", "DOC_NOT_FOUND", "SHA_MISMATCH", "EMPTY_STEM"];
    let readiness: Readiness;
    if (reasons.some((r) => blocking.includes(r))) readiness = "blocked";
    else if (reasons.length > 0) readiness = "needs_fix";
    else readiness = "migratable";

    if (doc) report.questions.linked += 1;
    else report.questions.orphan += 1;
    report.questions.readiness[readiness] += 1;
    report.questions.total += 1;
    for (const r of new Set(reasons)) {
      report.questions.reasonCounts[r] = (report.questions.reasonCounts[r] ?? 0) + 1;
    }
    report.items.push({ id, docSha256: docSha, readiness, reasons });
  }
  return report;
}

export function openReadOnly(dbPath: string): any {
  return new DatabaseSync(path.resolve(dbPath), { readOnly: true });
}

/** R2/R04a：--out 安全检查。返回错误消息数组，空数组 = 可写。
 *  受保护目录与 buildPreflightReport 统一走 inferRootDir（缺省 --root 时
 *  推断出的 chem-qb 根也在保护之列）；校验父目录真实位置；拒绝已有文件与符号链接。 */
export function checkOutPath(
  outPath: string,
  opts: { dbPath: string; archiveDir: string; rootDir?: string },
): string[] {
  const errors: string[] = [];
  const target = path.resolve(outPath);
  const lst = fs.lstatSync(target, { throwIfNoEntry: false });
  if (lst?.isSymbolicLink()) errors.push(`--out 拒绝符号链接目标: ${target}`);
  else if (lst) errors.push(`--out 已存在，拒绝覆盖: ${target}`);
  // 父目录真实位置（逐层解析符号链接），防止经符号链接目录绕过保护
  const missing: string[] = [];
  let probe = path.dirname(target);
  while (!fs.existsSync(probe) && probe !== path.dirname(probe)) {
    missing.unshift(path.basename(probe));
    probe = path.dirname(probe);
  }
  const realTarget = path.join(fs.realpathSync(probe), ...missing, path.basename(target));
  const protectedDirs = [path.resolve(opts.archiveDir), path.resolve(opts.dbPath), inferRootDir(opts)];
  for (const p of protectedDirs) {
    const real = fs.existsSync(p) ? fs.realpathSync(p) : p;
    const hit = [target, realTarget].some((cand) => {
      const rel = path.relative(real, cand);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    });
    if (hit) errors.push(`--out 指向受保护的数据/原件路径: ${target}`);
  }
  return [...new Set(errors)];
}

/** R2/R04a：独占写入——wx（O_CREAT|O_EXCL）杜绝检查后覆盖竞态，私有权限 0600。 */
export function writeReportOut(
  outPath: string,
  content: string,
  opts: { dbPath: string; archiveDir: string; rootDir?: string },
): void {
  const errs = checkOutPath(outPath, opts);
  if (errs.length) throw new Error(errs.join("; "));
  fs.writeFileSync(outPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

function parseCliArgs(argv: string[]): PreflightOptions & { out: string | null } {
  let dbPath = "";
  let archiveDir = "";
  let rootDir = "";
  let out: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--db" && argv[i + 1]) dbPath = argv[++i];
    else if (argv[i] === "--archive" && argv[i + 1]) archiveDir = argv[++i];
    else if (argv[i] === "--root" && argv[i + 1]) rootDir = argv[++i];
    else if (argv[i] === "--out" && argv[i + 1]) out = argv[++i];
  }
  if (!dbPath || !archiveDir) {
    throw new Error("Usage: tsx scripts/preflight-from-chem-qb.ts --db <sqlite> --archive <dir> [--root <dir>] [--out report.json]");
  }
  return { dbPath, archiveDir, rootDir, out };
}

const isEntrypoint = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.out) {
    const errs = checkOutPath(args.out, args);
    if (errs.length) {
      for (const e of errs) console.error(`[preflight] ${e}`);
      process.exit(2);
    }
  }
  const db = openReadOnly(args.dbPath);
  try {
    const report = buildPreflightReport(db, args);
    if (args.out) {
      try {
        writeReportOut(args.out, `${JSON.stringify(report, null, 2)}\n`, args);
      } catch (e) {
        console.error(`[preflight] ${(e as Error).message}`);
        process.exit(2);
      }
    }
    // stdout 只打汇总，不打明细（明细在 --out 文件里），避免终端泄露题目数据
    const { items, ...summary } = report;
    console.log(JSON.stringify(summary, null, 2));
    console.error(`[preflight] ${items.length} 条明细${args.out ? ` 已写入 ${args.out}` : "（未加 --out，明细不输出）"}`);
  } finally {
    db.close();
  }
}