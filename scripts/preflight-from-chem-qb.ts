/**
 * scripts/preflight-from-chem-qb.ts —— chem-qb → ST 迁移预检（只读，QB-01）。
 *
 * 与 import-from-chem-qb.ts 同源的 chem_schema 认知，但**绝不写库**：
 * 只依赖 node 内置模块（node:sqlite 以 readOnly 打开），不 import Prisma，
 * 不需要 ST 数据库，可对任意 chem-qb 库做体检。
 *
 * 报告分四层：
 *   1. documents 定位与哈希——两个独立维度分开统计；
 *      文件找到但 SHA-256 与库记录不符 ⇒ 该文档下所有题目一律「阻塞」，
 *      同名文件不视为有效原件。
 *   2. questions 来源关联——linked / orphan。
 *   3. 质量旗标（允许重叠）——公式占位、缺图、缺答案、缺解析、拆题失败。
 *   4. 互斥迁移就绪状态——migratable / needs_fix / blocked，三者之和恒等于题目总数。
 *
 * 缺答案不武断判缺陷：按文档名/has_answer 推断原卷预期——
 *   「解析版」缺答案疑为丢失（needs_fix）；「原卷版/题目版/学生版」本就无答案（不算缺陷）；
 *   无法推断归 unknown，保守计入 needs_fix 但单独归类，便于人工复核。
 *
 * 用法：
 *   npx tsx scripts/preflight-from-chem-qb.ts --db <qb.db> --archive <归档根> [--root <chem-qb根>] [--out report.json]
 *   --archive 是 images_json 里 "assets/..." 的解析根（如 chem-qb/data）；
 *   --root 额外用于按 documents.rel_path 直接定位原件（缺省与 --archive 相同）。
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
export type AnswerExpectation = "expected" | "not_expected" | "unknown";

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
  answerExpectation: AnswerExpectation;
}

export interface QuestionCheck {
  id: string;
  docSha256: string;
  readiness: Readiness;
  reasons: string[]; // 稳定代码：DOC_NOT_FOUND / SHA_MISMATCH / ORPHAN_QUESTION /
  // EMPTY_STEM / IMAGE_MISSING / SPLIT_NOT_DONE / ANSWER_LOST_SUSPECTED /
  // ANSWER_MISSING_UNKNOWN_DOC / FORMULA_PLACEHOLDER
}

export interface PreflightReport {
  schemaKind: "chem_schema" | "unsupported";
  documents: {
    total: number;
    located: number;
    notFound: number;
    hashOk: number;
    hashMismatch: number;
    hashUnknown: number; // 未定位，无法验证
    answerExpectation: Record<AnswerExpectation, number>;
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
    };
    answerGap: Record<"suspectedLost" | "originallyAbsent" | "unknownDoc", number>;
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

/** 文档定位：先按 rel_path 对 chem-qb 根，再退回导入脚本的 archive 候选。 */
export function locateDocument(
  doc: Record<string, unknown>,
  rootDir: string,
  archiveDir: string,
): { file: string; via: string } | null {
  const rel = typeof doc.rel_path === "string" ? doc.rel_path.trim() : "";
  if (rel) {
    const resolved = path.resolve(rootDir, rel);
    const r = path.relative(path.resolve(rootDir), resolved);
    if (!r.startsWith("..") && !path.isAbsolute(r) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return { file: resolved, via: "rel_path" };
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

/** 原卷是否本该有答案：文档名关键词优先，其次库内 has_answer 字段。 */
export function answerExpectationOf(doc: Record<string, unknown>): AnswerExpectation {
  const name = [doc.name, doc.rel_path].filter((v) => typeof v === "string").join(" ");
  if (/解析/.test(name)) return "expected";
  if (/原卷|题目版|学生版/.test(name)) return "not_expected";
  if (doc.has_answer === "是") return "expected";
  if (doc.has_answer === "否") return "not_expected";
  return "unknown";
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function buildPreflightReport(db: any, opts: PreflightOptions): PreflightReport {
  const rootDir = path.resolve(opts.rootDir ?? opts.archiveDir);
  const archiveDir = path.resolve(opts.archiveDir);

  // ---- 第 1 层：documents 定位 + 哈希（两个独立维度）----
  const docChecks = new Map<string, DocCheck>();
  const docTables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name),
  );
  if (docTables.has("documents")) {
    const docs = db.prepare("SELECT * FROM documents").all() as Array<Record<string, unknown>>;
    for (const doc of docs) {
      const sha = String(doc.sha256 ?? "");
      const check: DocCheck = {
        sha256: sha,
        name: String(doc.name ?? doc.rel_path ?? ""),
        located: false,
        locatedVia: null,
        hashVerified: null,
        answerExpectation: answerExpectationOf(doc),
      };
      const hit = locateDocument(doc, rootDir, archiveDir);
      if (hit) {
        check.located = true;
        check.locatedVia = hit.via;
        check.hashVerified = sha256File(hit.file) === sha; // 不符 ⇒ 视同不可用
      }
      docChecks.set(sha, check);
    }
  }

  const empty: PreflightReport = {
    schemaKind: "unsupported",
    documents: { total: 0, located: 0, notFound: 0, hashOk: 0, hashMismatch: 0, hashUnknown: 0,
      answerExpectation: { expected: 0, not_expected: 0, unknown: 0 } },
    questions: { total: 0, linked: 0, orphan: 0,
      flags: { formulaPlaceholder: 0, missingAnswer: 0, missingAnalysis: 0, splitNotDone: 0,
        imageRefsTotal: 0, imageRefsMissing: 0, questionsWithMissingImage: 0 },
      answerGap: { suspectedLost: 0, originallyAbsent: 0, unknownDoc: 0 },
      readiness: { migratable: 0, needs_fix: 0, blocked: 0 }, reasonCounts: {} },
    items: [],
  };
  if (!docTables.has("questions")) return empty;

  // ---- 第 2~4 层：questions ----
  const rows = db.prepare("SELECT * FROM questions").all() as Array<Record<string, unknown>>;
  const report = empty;
  report.schemaKind = "chem_schema";
  for (const c of docChecks.values()) {
    report.documents.total += 1;
    report.documents.answerExpectation[c.answerExpectation] += 1;
    if (!c.located) report.documents.notFound += 1;
    else report.documents.located += 1;
    if (c.hashVerified === true) report.documents.hashOk += 1;
    else if (c.hashVerified === false) report.documents.hashMismatch += 1;
    else report.documents.hashUnknown += 1;
  }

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
    const missingAnswer = !answer;
    const missingAnalysis = !analysis;
    if (missingAnswer) report.questions.flags.missingAnswer += 1;
    if (missingAnalysis) report.questions.flags.missingAnalysis += 1;

    if (missingAnswer) {
      // 第 3 条补充要求：区分原卷本无答案 / 解析版疑丢失 / 无法推断
      const exp = doc?.answerExpectation ?? "unknown";
      if (exp === "expected") { report.questions.answerGap.suspectedLost += 1; reasons.push("ANSWER_LOST_SUSPECTED"); }
      else if (exp === "not_expected") report.questions.answerGap.originallyAbsent += 1;
      else { report.questions.answerGap.unknownDoc += 1; reasons.push("ANSWER_MISSING_UNKNOWN_DOC"); }
    }

    const splitStatus = String(row.split_status ?? "");
    if (splitStatus !== "done") { report.questions.flags.splitNotDone += 1; reasons.push("SPLIT_NOT_DONE"); }

    const imgRefs = parseJsonArray(row.images_json);
    let qMissingImg = 0;
    for (const ref of imgRefs) {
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
  const db = openReadOnly(args.dbPath);
  try {
    const report = buildPreflightReport(db, args);
    if (args.out) fs.writeFileSync(args.out, JSON.stringify(report, null, 2), "utf8");
    // stdout 只打汇总，不打明细（明细在 --out 文件里），避免终端泄露题目数据
    const { items, ...summary } = report;
    console.log(JSON.stringify(summary, null, 2));
    console.error(`[preflight] ${items.length} 条明细${args.out ? ` 已写入 ${args.out}` : "（未加 --out，明细不输出）"}`);
  } finally {
    db.close();
  }
}