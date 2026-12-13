/**
 * src/tests/import-from-chem-qb.test.ts —— QB-02A 安全导入计划核心测试。
 *
 * 全部合成数据：临时目录里的迷你 chem_schema 源库 + 假归档目录 +（可选）
 * 迷你目标库（prisma 风格表名）。不读任何真实库、不写任何目标数据。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

import { buildImportPlan, contentDigestOf, strictLocateFile, validateChemSchema } from "../../scripts/chem-qb-import-core";
import { importFromChemQb } from "../../scripts/import-from-chem-qb";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (p: string, options?: { readOnly?: boolean }) => any;
};

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qb02a-import-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function sha256(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

interface Fixture {
  dbPath: string;
  rootDir: string;
  archiveDir: string;
  shaA: string;
}

/** 最小 chem_schema 夹具：一文档（解析版、干净）+ 三题（干净/公式/图片）。 */
function buildFixture(): Fixture {
  const tmp = makeTmp();
  const rootDir = path.join(tmp, "chemqb");
  const archiveDir = path.join(rootDir, "data");
  fs.mkdirSync(path.join(rootDir, "inbox"), { recursive: true });
  fs.mkdirSync(path.join(archiveDir, "assets", "deadbeef"), { recursive: true });
  fs.writeFileSync(path.join(rootDir, "inbox", "专题A（解析版）.docx"), "synthetic-doc-A");
  fs.writeFileSync(path.join(archiveDir, "assets", "deadbeef", "img_001.png"), "fake-png-bytes");

  const contentA = "synthetic-doc-A";
  const shaA = sha256(contentA);
  const dbPath = path.join(tmp, "source.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE documents (
      sha256 TEXT PRIMARY KEY, name TEXT, rel_path TEXT, has_answer TEXT DEFAULT '未知');
    CREATE TABLE questions (
      id TEXT PRIMARY KEY, doc_sha256 TEXT, q_seq INTEGER, stem TEXT DEFAULT '', raw_text TEXT DEFAULT '',
      options_json TEXT DEFAULT '[]', answer TEXT DEFAULT '', analysis TEXT DEFAULT '',
      knowledge_tags TEXT DEFAULT '[]', has_image INTEGER DEFAULT 0, images_json TEXT DEFAULT '[]',
      has_formula INTEGER DEFAULT 0, split_status TEXT DEFAULT 'done');
  `);
  db.prepare("INSERT INTO documents VALUES (?,?,?,?)").run(shaA, "专题A（解析版）.docx", "inbox/专题A（解析版）.docx", "解析版");
  const insQ = db.prepare(
    `INSERT INTO questions (id, doc_sha256, q_seq, stem, raw_text, answer, analysis, images_json, has_image, has_formula)
     VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insQ.run("q1", shaA, 1, "关于钠的性质", "raw1", "A", "钠与水反应", "[]", 0, 0);
  insQ.run("q2", shaA, 2, "[FORMULA]与盐酸反应", "raw2", "B", "解析", "[]", 0, 1);
  insQ.run("q3", shaA, 3, "装置如图 ![](assets/deadbeef/img_001.png)", "raw3", "A", "解析", JSON.stringify(["assets/deadbeef/img_001.png"]), 1, 0);
  db.close();
  return { dbPath, rootDir, archiveDir, shaA };
}

function openSource(dbPath: string) {
  return new DatabaseSync(dbPath, { readOnly: true });
}

function planFor(fx: Fixture, extra: { targetDbPath?: string } = {}) {
  const db = openSource(fx.dbPath);
  try {
    return buildImportPlan(db, { dbPath: fx.dbPath, archiveDir: fx.archiveDir, rootDir: fx.rootDir, ...extra });
  } finally {
    db.close();
  }
}

/** 造一个只含QB-02A核验所需表的迷你目标库。 */
function buildTargetDb(rows: Array<{ fp: string; stem: string; answer: string; analysis?: string }>): string {
  const dbPath = path.join(makeTmp(), "target.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE QuestionAsset (id TEXT PRIMARY KEY, sha256 TEXT);
    CREATE TABLE Question (id TEXT PRIMARY KEY, currentVersionId TEXT);
    CREATE TABLE QuestionVersion (id TEXT PRIMARY KEY, stemText TEXT, optionsJson TEXT,
      answerText TEXT, analysisText TEXT, diagramAssetIdsJson TEXT);
    CREATE TABLE QuestionSourceAppearance (id TEXT PRIMARY KEY, locatorFingerprint TEXT, questionId TEXT);
  `);
  rows.forEach((r, i) => {
    const qid = `tq${i}`;
    const vid = `tv${i}`;
    db.prepare("INSERT INTO Question VALUES (?,?)").run(qid, vid);
    db.prepare("INSERT INTO QuestionVersion VALUES (?,?,?,?,?,?)")
      .run(vid, r.stem, "[]", r.answer, r.analysis ?? "解析", "[]");
    db.prepare("INSERT INTO QuestionSourceAppearance VALUES (?,?,?)").run(`ta${i}`, r.fp, qid);
  });
  db.close();
  return dbPath;
}

function digestFor(fields: { stem: string; answer: string; analysis?: string }) {
  return contentDigestOf({
    stem: fields.stem, options: [], answer: fields.answer,
    analysis: fields.analysis ?? "", imageDigests: [],
  });
}

describe("chem-qb-import-core（QB-02A 合成数据）", () => {
  it("干净题成为可写候选；无目标库时重复/冲突标记未核验", () => {
    const p = planFor(buildFixture());
    expect(p.schemaKind).toBe("chem_schema");
    expect(p.applyAllowed).toBe(false);
    expect(p.targetCheck).toBe("unverified");
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("import");
    expect(q1.duplicateCheck).toBe("unverified");
    expect(q1.reasons).toContain("DUPLICATE_CHECK_UNVERIFIED");
    expect(q1.fingerprint).toBe(`chem-qb:v1:${sha256("synthetic-doc-A")}:1`);
  });

  it("needs_fix 只进隔离清单，绝不进入可写候选", () => {
    const p = planFor(buildFixture());
    const q2 = p.questions.find((q) => q.oldQuestionId === "q2")!;
    expect(q2.action).toBe("quarantine");
    expect(q2.reasons).toContain("FORMULA_PLACEHOLDER");
    expect(p.counts.import).toBe(2); // q1、q3
    expect(p.counts.quarantine).toBe(1);
    expect(p.counts.total).toBe(p.counts.import + p.counts.skip_duplicate + p.counts.conflict + p.counts.quarantine + p.counts.blocked);
  });

  it("SHA 错配的文档：来源阻塞，其下题目全部 blocked", () => {
    const fx = buildFixture();
    // 同名文件在但内容被改过 ⇒ 实算 SHA ≠ 记录 SHA（保持 doc↔question 链接不变）
    fs.writeFileSync(path.join(fx.rootDir, "inbox", "专题A（解析版）.docx"), "tampered-content");
    const p = planFor(fx);
    const src = p.sources[0];
    expect(src.action).toBe("blocked");
    expect(src.reasons).toContain("SHA_MISMATCH");
    expect(p.questions.every((q) => q.action === "blocked")).toBe(true);
    expect(p.questions.every((q) => q.reasons.some((r) => r.startsWith("SOURCE_")))).toBe(true);
  });

  it("拒绝 basename-only、无 rel_path、符号链接逃逸与越界路径", () => {
    const fx = buildFixture();
    // basename 同名文件放在归档根，但 rel_path 指向不存在位置 ⇒ 不算定位成功
    fs.writeFileSync(path.join(fx.archiveDir, "专题A（解析版）.docx"), "decoy");
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec("UPDATE documents SET rel_path = 'inbox/gone.pdf' WHERE sha256 = '" + fx.shaA + "'");
    rw.close();
    let p = planFor(fx);
    expect(p.sources[0].reasons).toContain("SOURCE_NOT_STRICTLY_LOCATED");
    // 无 rel_path
    const rw2 = new DatabaseSync(fx.dbPath);
    rw2.exec("UPDATE documents SET rel_path = NULL WHERE sha256 = '" + fx.shaA + "'");
    rw2.close();
    p = planFor(fx);
    expect(p.sources[0].reasons).toContain("SOURCE_NO_REL_PATH");
    // 符号链接逃逸 + 越界
    const outside = path.join(makeTmp(), "outside.pdf");
    fs.writeFileSync(outside, "x");
    const link = path.join(fx.rootDir, "inbox", "link.pdf");
    fs.symlinkSync(outside, link);
    expect(strictLocateFile("inbox/link.pdf", [fx.rootDir])).toBeNull();
    expect(strictLocateFile("../outside.pdf", [fx.rootDir])).toBeNull();
    expect(strictLocateFile("inbox/专题A（解析版）.docx", [fx.rootDir])?.via).toBe("rel_path");
  });

  it("图片来源实读字节做摘要；无法严格定位的图片题进隔离", () => {
    const fx = buildFixture();
    const p = planFor(fx);
    const q3 = p.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q3.action).toBe("import");
    expect(q3.images).toHaveLength(1);
    expect(q3.images[0].sha256).toBe(sha256("fake-png-bytes"));
    // 清单一半可定位一半不可 ⇒ 隔离，且不计为「文件缺失」
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE questions SET images_json = '["assets/deadbeef/img_001.png","assets/nope/gone.png"]' WHERE id = 'q3'`);
    rw.close();
    const p2 = planFor(fx);
    const q3b = p2.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q3b.action).toBe("quarantine");
    expect(q3b.reasons).toContain("IMAGE_NOT_STRICTLY_LOCATED");
  });

  it("严格 schema 验证：缺表/缺列直接拒绝", () => {
    const tmp = makeTmp();
    const bad = path.join(tmp, "bad.db");
    const db = new DatabaseSync(bad);
    db.exec("CREATE TABLE questions (id TEXT)");
    const errs = validateChemSchema(db);
    expect(errs.some((e) => e.startsWith("SCHEMA_UNSUPPORTED"))).toBe(true);
    db.exec("CREATE TABLE documents (sha256 TEXT)");
    const errs2 = validateChemSchema(db);
    expect(errs2.some((e) => e.startsWith("SCHEMA_MISSING_COLUMN:documents"))).toBe(true);
    db.close();
    const p = planFor({ ...buildFixture(), dbPath: bad });
    expect(p.schemaKind).toBe("unsupported");
    expect(p.questions).toHaveLength(0);
  });

  it("目标库只读核验：同指纹同内容 skip_duplicate，内容不同 conflict", () => {
    const fx = buildFixture();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    const same = buildTargetDb([{ fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }]);
    let p = planFor(fx, { targetDbPath: same });
    expect(p.targetCheck).toBe("verified");
    let q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("skip_duplicate");
    expect(q1.duplicateCheck).toBe("verified");
    expect(q1.reasons).toContain("DUPLICATE_FINGERPRINT");
    expect(q1.contentDigest).toBe(digestFor({ stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }));
    // 同指纹但内容不同 ⇒ 冲突，不覆盖
    const diff = buildTargetDb([{ fp, stem: "完全不同的题目", answer: "B" }]);
    p = planFor(fx, { targetDbPath: diff });
    q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("CONTENT_CONFLICT");
  });

  it("旧版 locator 指纹只用于追溯/重复检测，冲突不合并", () => {
    const fx = buildFixture();
    const legacy = buildTargetDb([{ fp: "chem-qb-split:q1", stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }]);
    const p = planFor(fx, { targetDbPath: legacy });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("skip_duplicate");
    expect(q1.reasons).toContain("LEGACY_DUPLICATE");
    const legacyDiff = buildTargetDb([{ fp: "chem-qb-split:q1", stem: "旧版内容不同", answer: "C" }]);
    const p2 = planFor(fx, { targetDbPath: legacyDiff });
    const q1b = p2.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1b.action).toBe("conflict");
    expect(q1b.reasons).toContain("LEGACY_CONTENT_CONFLICT");
  });

  it("dry-run 零写入：源库行数、归档目录、目标路径均不变", async () => {
    const fx = buildFixture();
    const target = path.join(makeTmp(), "never-created.db");
    const before = listTree(fx.rootDir);
    const dbRows = countRows(fx.dbPath);
    await importFromChemQb({ dbPath: fx.dbPath, archiveDir: fx.archiveDir, rootDir: fx.rootDir, targetDbPath: target });
    expect(listTree(fx.rootDir)).toEqual(before);
    expect(countRows(fx.dbPath)).toEqual(dbRows);
    expect(fs.existsSync(target)).toBe(false); // 不自动创建目标库
  });

  it("--apply 一律拒绝（QB-02B 审计前写入冻结）", async () => {
    const fx = buildFixture();
    await expect(
      importFromChemQb({ dbPath: fx.dbPath, archiveDir: fx.archiveDir, rootDir: fx.rootDir, apply: true }),
    ).rejects.toThrow(/QB-02A/);
  });
});

function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(d, e.name);
      out.push(path.relative(dir, full) + (e.isDirectory() ? "/" : ""));
      if (e.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out;
}

function countRows(dbPath: string): Record<string, number> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      documents: (db.prepare("SELECT COUNT(*) c FROM documents").get() as any).c,
      questions: (db.prepare("SELECT COUNT(*) c FROM questions").get() as any).c,
    };
  } finally {
    db.close();
  }
}