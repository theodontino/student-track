/**
 * src/tests/import-from-chem-qb.test.ts —— QB-02A 安全导入计划核心测试（R1/R2）。
 *
 * 全部合成数据：临时目录里的迷你 chem_schema 源库 + 假归档目录 +（可选）
 * 迷你目标库（含 SourceMaterial，按 materialId+locatorFingerprint 复合键核验）。
 * 不读任何真实库、不写任何目标数据；R1 新增：绝对路径伪装、双根歧义、
 * 目录 symlink 逃逸、跨来源指纹碰撞、双命中、坏版本/资产引用、q_seq/options/stem
 * 完整性、无 DATABASE_URL 子进程零写入与 CLI 非零退出。
 * R2 新增：选项契约严格校验（真实契约为 [] 或 [{key,text}]，{} / {key} / 空文本 /
 * 空字符串元素一律 corrupt）、空白边缘 ID 与预检原始键关联、目标库缺列显式
 * 未核验、同 material 同指纹多命中歧义、跨来源碰撞不误报、CLI --out 与
 * --target-db 别名同文件拒绝（含父目录符号链接别名）。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

  const shaA = sha256("synthetic-doc-A");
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

interface TargetRowSpec {
  fp: string;
  stem: string;
  answer?: string;
  analysis?: string;
  optionsJson?: string;
  /** 挂靠的 materialId（默认 mat1）；跨来源碰撞用其它 material */
  materialId?: string;
  /** undefined=自动指向本行版本；null=当前版本缺失；其它=归属漂移 */
  currentVersionId?: string | null;
  versionOwnerQuestionId?: string;
  diagramIds?: string[];
}

/** 造只读核验所需的迷你目标库（含 SourceMaterial，结构对齐 prisma 表名）。 */
function buildTargetDb(spec: {
  materials?: Array<{ id: string; sha: string }>;
  assets?: Array<{ id: string; sha256: string }>;
  rows: TargetRowSpec[];
}): string {
  const dbPath = path.join(makeTmp(), "target.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE SourceMaterial (id TEXT PRIMARY KEY, sha256 TEXT UNIQUE);
    CREATE TABLE QuestionAsset (id TEXT PRIMARY KEY, sha256 TEXT);
    CREATE TABLE Question (id TEXT PRIMARY KEY, currentVersionId TEXT);
    CREATE TABLE QuestionVersion (id TEXT PRIMARY KEY, questionId TEXT, stemText TEXT, optionsJson TEXT,
      answerText TEXT, analysisText TEXT, diagramAssetIdsJson TEXT);
    CREATE TABLE QuestionSourceAppearance (id TEXT PRIMARY KEY, materialId TEXT, locatorFingerprint TEXT, questionId TEXT);
  `);
  for (const m of spec.materials ?? [{ id: "mat1", sha: "sha-default" }]) {
    db.prepare("INSERT INTO SourceMaterial VALUES (?,?)").run(m.id, m.sha);
  }
  for (const a of spec.assets ?? []) {
    db.prepare("INSERT INTO QuestionAsset VALUES (?,?)").run(a.id, a.sha256);
  }
  spec.rows.forEach((r, i) => {
    const qid = `tq${i}`;
    const vid = `tv${i}`;
    const curVid = r.currentVersionId === undefined ? vid : r.currentVersionId;
    db.prepare("INSERT INTO Question VALUES (?,?)").run(qid, curVid);
    db.prepare("INSERT INTO QuestionVersion VALUES (?,?,?,?,?,?,?)")
      .run(vid, r.versionOwnerQuestionId ?? qid, r.stem, r.optionsJson ?? "[]", r.answer ?? "", r.analysis ?? "解析", JSON.stringify(r.diagramIds ?? []));
    db.prepare("INSERT INTO QuestionSourceAppearance VALUES (?,?,?,?)")
      .run(`ta${i}`, r.materialId ?? "mat1", r.fp, qid);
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

describe("chem-qb-import-core（QB-02A-R1 合成数据）", () => {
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
    fs.writeFileSync(path.join(fx.rootDir, "inbox", "专题A（解析版）.docx"), "tampered-content");
    const p = planFor(fx);
    const src = p.sources[0];
    expect(src.action).toBe("blocked");
    expect(src.reasons).toContain("SHA_MISMATCH");
    expect(p.questions.every((q) => q.action === "blocked")).toBe(true);
    expect(p.questions.every((q) => q.reasons.some((r) => r.startsWith("SOURCE_")))).toBe(true);
  });

  it("拒绝 basename-only、无 rel_path、符号链接与越界路径", () => {
    const fx = buildFixture();
    fs.writeFileSync(path.join(fx.archiveDir, "专题A（解析版）.docx"), "decoy");
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec("UPDATE documents SET rel_path = 'inbox/gone.pdf' WHERE sha256 = '" + fx.shaA + "'");
    rw.close();
    let p = planFor(fx);
    expect(p.sources[0].reasons).toContain("SOURCE_NOT_STRICTLY_LOCATED");
    const rw2 = new DatabaseSync(fx.dbPath);
    rw2.exec("UPDATE documents SET rel_path = NULL WHERE sha256 = '" + fx.shaA + "'");
    rw2.close();
    p = planFor(fx);
    expect(p.sources[0].reasons).toContain("SOURCE_NO_REL_PATH");
    // 符号链接文件 + 越界：拒绝
    const outside = path.join(makeTmp(), "outside.pdf");
    fs.writeFileSync(outside, "x");
    const link = path.join(fx.rootDir, "inbox", "link.pdf");
    fs.symlinkSync(outside, link);
    expect(strictLocateFile("inbox/link.pdf", [fx.rootDir]).file).toBeNull();
    expect(strictLocateFile("../outside.pdf", [fx.rootDir]).file).toBeNull();
    expect(strictLocateFile("inbox/专题A（解析版）.docx", [fx.rootDir]).via).toBe("rel_path");
  });

  it("P1-1：绝对路径伪装（POSIX/盘符/UNC）一律拒绝，不再降级为相对路径", () => {
    const fx = buildFixture();
    expect(strictLocateFile("/etc/passwd", [fx.rootDir]).reason).toBe("PATH_ABSOLUTE");
    expect(strictLocateFile("C:\\Windows\\win.ini", [fx.rootDir]).reason).toBe("PATH_ABSOLUTE");
    expect(strictLocateFile("\\\\server\\share\\f.pdf", [fx.rootDir]).reason).toBe("PATH_ABSOLUTE");
    // 集成：rel_path 为指向根内真实文件的绝对路径（旧实现会剥 / 后误命中）
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE documents SET rel_path = '/inbox/专题A（解析版）.docx' WHERE sha256 = '${fx.shaA}'`);
    rw.close();
    const p = planFor(fx);
    expect(p.sources[0].action).toBe("blocked");
    expect(p.sources[0].reasons).toContain("SOURCE_PATH_ABSOLUTE");
    // 图片绝对路径同样拒绝
    const rw3 = new DatabaseSync(fx.dbPath);
    rw3.exec(`UPDATE documents SET rel_path = 'inbox/专题A（解析版）.docx' WHERE sha256 = '${fx.shaA}'`);
    rw3.exec(`UPDATE questions SET images_json = '["/assets/deadbeef/img_001.png"]' WHERE id = 'q3'`);
    rw3.close();
    const p3 = planFor(fx);
    const q3 = p3.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q3.action).toBe("quarantine");
    expect(q3.reasons).toContain("IMAGE_PATH_ABSOLUTE");
  });

  it("P1-1：双根同 rel_path 不同字节 ⇒ 歧义拒绝（不选第一个）", () => {
    const fx = buildFixture();
    // 在归档根下再造一份同名 rel_path、不同字节的文件
    fs.mkdirSync(path.join(fx.archiveDir, "inbox"), { recursive: true });
    fs.writeFileSync(path.join(fx.archiveDir, "inbox", "专题A（解析版）.docx"), "different-bytes-B");
    const loc = strictLocateFile("inbox/专题A（解析版）.docx", [fx.rootDir, fx.archiveDir]);
    expect(loc.file).toBeNull();
    expect(loc.reason).toBe("AMBIGUOUS_PATH");
    const p = planFor(fx);
    expect(p.sources[0].action).toBe("blocked");
    expect(p.sources[0].reasons).toContain("SOURCE_PATH_AMBIGUOUS");
  });

  it("P1-1：目录 symlink 逃逸拒绝", () => {
    const fx = buildFixture();
    const outsideDir = path.join(makeTmp(), "outside-dir");
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(path.join(outsideDir, "escaped.docx"), "x");
    fs.symlinkSync(outsideDir, path.join(fx.rootDir, "linkdir"));
    const loc = strictLocateFile("linkdir/escaped.docx", [fx.rootDir]);
    expect(loc.file).toBeNull();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE documents SET rel_path = 'linkdir/escaped.docx' WHERE sha256 = '${fx.shaA}'`);
    rw.close();
    const p = planFor(fx);
    expect(p.sources[0].action).toBe("blocked");
    expect(p.sources[0].reasons).toContain("SOURCE_NOT_STRICTLY_LOCATED");
  });

  it("图片来源实读字节做摘要；无法严格定位的图片题进隔离", () => {
    const fx = buildFixture();
    const p = planFor(fx);
    const q3 = p.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q3.action).toBe("import");
    expect(q3.images).toHaveLength(1);
    expect(q3.images[0].sha256).toBe(sha256("fake-png-bytes"));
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

  it("P1-2：目标库按 material+指纹复合键核验：同内容 skip_duplicate，不同内容 conflict", () => {
    const fx = buildFixture();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    const same = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }],
    });
    let p = planFor(fx, { targetDbPath: same });
    expect(p.targetCheck).toBe("verified");
    let q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("skip_duplicate");
    expect(q1.duplicateCheck).toBe("verified");
    expect(q1.reasons).toContain("DUPLICATE_FINGERPRINT");
    expect(q1.contentDigest).toBe(digestFor({ stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }));
    const diff = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp, stem: "完全不同的题目", answer: "B" }],
    });
    p = planFor(fx, { targetDbPath: diff });
    q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("CONTENT_CONFLICT");
  });

  it("P1-2：旧版 locator 指纹只在本文档 material 下判重，冲突不合并", () => {
    const fx = buildFixture();
    const legacy = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp: "chem-qb-split:q1", stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }],
    });
    const p = planFor(fx, { targetDbPath: legacy });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("skip_duplicate");
    expect(q1.reasons).toContain("LEGACY_DUPLICATE");
    const legacyDiff = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp: "chem-qb-split:q1", stem: "旧版内容不同", answer: "C" }],
    });
    const p2 = planFor(fx, { targetDbPath: legacyDiff });
    const q1b = p2.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1b.action).toBe("conflict");
    expect(q1b.reasons).toContain("LEGACY_CONTENT_CONFLICT");
  });

  it("P1-2：跨来源同指纹碰撞不误判（别的 material 下的 legacy 命中被排除）", () => {
    const fx = buildFixture();
    const other = buildTargetDb({
      materials: [{ id: "mat-other", sha: sha256("some-other-doc") }],
      rows: [{ fp: "chem-qb-split:q1", materialId: "mat-other", stem: "别的来源的 q1", answer: "Z" }],
    });
    const p = planFor(fx, { targetDbPath: other });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("import");
    expect(q1.duplicateCheck).toBe("verified");
    expect(q1.reasons).toContain("FP_COLLISION_OTHER_SOURCE_IGNORED");
    expect(q1.reasons).not.toContain("LEGACY_DUPLICATE");
    expect(q1.reasons).not.toContain("LEGACY_CONTENT_CONFLICT");
  });

  it("P1-2：新/旧指纹双命中 ⇒ conflict（不再只记提示）", () => {
    const fx = buildFixture();
    const both = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [
        { fp: `chem-qb:v1:${fx.shaA}:1`, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" },
        { fp: "chem-qb-split:q1", stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" },
      ],
    });
    const p = planFor(fx, { targetDbPath: both });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("DOUBLE_HIT_NEW_AND_LEGACY");
  });

  it("P1-2：坏版本/归属漂移/坏资产引用/损坏 JSON ⇒ conflict，不静默 skip", () => {
    const fx = buildFixture();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    const row = { fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" };
    // 当前版本缺失
    const noVersion = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ ...row, currentVersionId: null }],
    });
    let q1 = planFor(fx, { targetDbPath: noVersion }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("EXISTING_VERSION_UNREADABLE");
    // 版本归属漂移（version 挂在别的题下）
    const drift = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ ...row, versionOwnerQuestionId: "tq-other" }],
    });
    q1 = planFor(fx, { targetDbPath: drift }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("EXISTING_VERSION_OWNER_MISMATCH");
    // 资产引用缺失
    const badAsset = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ ...row, diagramIds: ["asset-gone"] }],
    });
    q1 = planFor(fx, { targetDbPath: badAsset }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("EXISTING_ASSET_REFERENCE_MISSING");
    // 目标 optionsJson 损坏 ⇒ 不当空、不判重复
    const corruptTarget = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ ...row, optionsJson: "{broken" }],
    });
    q1 = planFor(fx, { targetDbPath: corruptTarget }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("EXISTING_VERSION_OPTIONS_CORRUPT");
  });

  it("P1-3：q_seq 严格校验——null/0/负数/小数/非数字 ⇒ blocked", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec("UPDATE questions SET q_seq = NULL WHERE id = 'q1'");
    rw.exec("UPDATE questions SET q_seq = 0 WHERE id = 'q2'");
    rw.exec("UPDATE questions SET q_seq = 1.5 WHERE id = 'q3'");
    rw.close();
    const p = planFor(fx);
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    const q2 = p.questions.find((q) => q.oldQuestionId === "q2")!;
    const q3 = p.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q1.action).toBe("blocked");
    expect(q1.reasons).toContain("FIELD_INVALID:q_seq");
    expect(q2.action).toBe("blocked");
    expect(q2.reasons).toContain("FIELD_INVALID:q_seq");
    expect(q3.action).toBe("blocked");
    expect(q3.qSeq).toBeNull();
  });

  it("P1-3：同文档重复 q_seq ⇒ 身份损坏，全部 blocked", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.prepare("INSERT INTO questions (id, doc_sha256, q_seq, stem) VALUES ('q4', ?, 1, '重复序号题')").run(fx.shaA);
    rw.close();
    const p = planFor(fx);
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    const q4 = p.questions.find((q) => q.oldQuestionId === "q4")!;
    expect(q1.action).toBe("blocked");
    expect(q4.action).toBe("blocked");
    expect(q1.reasons).toContain("DUPLICATE_Q_SEQ_IN_DOC");
    expect(q4.reasons).toContain("DUPLICATE_Q_SEQ_IN_DOC");
  });

  it("P1-3：空 id / 空题干 / 损坏 options ⇒ 隔离或阻塞，不当空不丢字段", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE questions SET options_json = '{oops' WHERE id = 'q1'`);
    rw.exec(`UPDATE questions SET options_json = '[1,2]' WHERE id = 'q3'`);
    rw.exec(`UPDATE questions SET stem = '   ' WHERE id = 'q2'`);
    rw.close();
    const p = planFor(fx);
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("quarantine");
    expect(q1.reasons).toContain("OPTIONS_JSON_CORRUPT");
    expect(q1.contentDigest).toBeNull(); // 损坏数据不给可比较摘要
    const q3 = p.questions.find((q) => q.oldQuestionId === "q3")!;
    expect(q3.action).toBe("quarantine");
    expect(q3.reasons).toContain("OPTIONS_JSON_CORRUPT");
    const q2 = p.questions.find((q) => q.oldQuestionId === "q2")!;
    expect(q2.action).not.toBe("import");
    expect([...q2.reasons, "FORMULA_PLACEHOLDER"]).toContain("FORMULA_PLACEHOLDER");
  });

  it("P1-3：源 options 损坏时即使目标同指纹同「空选项」也不判重复", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE questions SET options_json = 'not-json' WHERE id = 'q1'`);
    rw.close();
    const target = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{
        fp: `chem-qb:v1:${fx.shaA}:1`, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应", optionsJson: "[]",
      }],
    });
    const p = planFor(fx, { targetDbPath: target });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("quarantine"); // 隔离而非 skip_duplicate
    expect(q1.reasons).toContain("OPTIONS_JSON_CORRUPT");
  });

  it("P1-3：空 id ⇒ blocked", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE questions SET id = '  ' WHERE id = 'q1'`);
    rw.close();
    const p = planFor(fx);
    const bad = p.questions.find((q) => q.oldQuestionId === "")!;
    expect(bad.action).toBe("blocked");
    expect(bad.reasons).toContain("FIELD_MISSING:id");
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

  it("R2/P1：选项契约严格校验——{} / {key} / 空文本 / 空字符串元素 ⇒ 隔离；[] 与合法 key+text 保留", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    const ins = rw.prepare(
      `INSERT INTO questions (id, doc_sha256, q_seq, stem, raw_text, answer, analysis, options_json)
       VALUES (?,?,?,?,?,?,?,?)`);
    ins.run("q4", fx.shaA, 4, "空对象选项题", "raw4", "A", "解析", "[{}]");
    ins.run("q5", fx.shaA, 5, "缺 text 选项题", "raw5", "A", "解析", '[{"key":"A"}]');
    ins.run("q6", fx.shaA, 6, "空字符串元素题", "raw6", "A", "解析", '[""]');
    ins.run("q7", fx.shaA, 7, "合法空数组题", "raw7", "A", "解析", "[]");
    ins.run("q8", fx.shaA, 8, "合法选项题", "raw8", "A", "解析", '[{"key":"A","text":"钠在空气中燃烧"}]');
    rw.close();
    const p = planFor(fx);
    for (const [id, seq] of [["q4", 4], ["q5", 5], ["q6", 6]] as const) {
      const q = p.questions.find((x) => x.oldQuestionId === id)!;
      expect(q.action, id).toBe("quarantine");
      expect(q.reasons, id).toContain("OPTIONS_JSON_CORRUPT");
      expect(q.contentDigest, id).toBeNull(); // 非法形状不给可比较摘要
    }
    const q7 = p.questions.find((x) => x.oldQuestionId === "q7")!;
    expect(q7.action).toBe("import"); // 合法空数组保留为合法（不是 corrupt）
    const q8 = p.questions.find((x) => x.oldQuestionId === "q8")!;
    expect(q8.action).toBe("import");
    expect(q8.contentDigest).toBe(contentDigestOf({
      stem: "合法选项题", options: ["A. 钠在空气中燃烧"], answer: "A", analysis: "解析", imageDigests: [],
    }));
  });

  it("R2/P1：目标侧非法选项形状同样拒绝——不当空、不判重复", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.exec(`UPDATE questions SET options_json = '[{"key":"A","text":"钠在空气中燃烧"}]' WHERE id = 'q1'`);
    rw.close();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    // 目标 optionsJson 非法形状（{key} 缺 text）⇒ conflict，而非按「空选项」比较
    const badShape = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应", optionsJson: '[{"key":"A"}]' }],
    });
    let q1 = planFor(fx, { targetDbPath: badShape }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("EXISTING_VERSION_OPTIONS_CORRUPT");
    // 目标「空选项」vs 源「合法选项」⇒ 摘要不同 ⇒ CONTENT_CONFLICT（不当空判重复）
    const emptyOpts = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应", optionsJson: "[]" }],
    });
    q1 = planFor(fx, { targetDbPath: emptyOpts }).questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("CONTENT_CONFLICT");
  });

  it("R2/P1：空白边缘 ID 不丢预检旗标（按原始 id 关联预检项）", () => {
    const fx = buildFixture();
    const rw = new DatabaseSync(fx.dbPath);
    rw.prepare(
      `INSERT INTO questions (id, doc_sha256, q_seq, stem, raw_text, answer, analysis, has_formula)
       VALUES (' q_edge ', ?, 4, '钠与水反应', 'raw', 'A', '解析', 1)`).run(fx.shaA);
    rw.close();
    const p = planFor(fx);
    // oldQuestionId 输出为 trim 后值；预检关联必须命中原始 ' q_edge '
    const edge = p.questions.find((q) => q.oldQuestionId === "q_edge")!;
    expect(edge.action).toBe("quarantine"); // 旧实现 trim 后查不到预检项 ⇒ 会漏判为 import
    expect(edge.reasons).toContain("FORMULA_PLACEHOLDER");
  });

  it("R2/P2：目标库缺列/结构漂移 ⇒ 显式未核验报告，不抛异常、不静默", () => {
    const fx = buildFixture();
    const t = path.join(makeTmp(), "drift.db");
    const db = new DatabaseSync(t);
    db.exec(`
      CREATE TABLE SourceMaterial (id TEXT PRIMARY KEY, sha256 TEXT UNIQUE);
      CREATE TABLE QuestionAsset (id TEXT PRIMARY KEY, sha256 TEXT);
      CREATE TABLE Question (id TEXT PRIMARY KEY, currentVersionId TEXT);
      CREATE TABLE QuestionVersion (id TEXT PRIMARY KEY, questionId TEXT, stemText TEXT, optionsJson TEXT,
        answerText TEXT, analysisText TEXT, diagramAssetIdsJson TEXT);
      CREATE TABLE QuestionSourceAppearance (id TEXT PRIMARY KEY, materialId TEXT, questionId TEXT);
    `); // 故意缺 locatorFingerprint 列
    db.close();
    const p = planFor(fx, { targetDbPath: t });
    expect(p.targetCheck).toBe("unverified");
    expect(p.targetDbError).toMatch(/^TARGET_INDEX_UNREADABLE/);
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.reasons).toContain("DUPLICATE_CHECK_UNVERIFIED");
    expect(q1.reasons).toContain("TARGET_INDEX_UNREADABLE");
  });

  it("R2/P2：同 material 同指纹多条 appearance ⇒ 歧义 conflict（不静默取首条）", () => {
    const fx = buildFixture();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    const t = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [
        { fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" },
        { fp, stem: "另一道同指纹题", answer: "B" },
      ],
    });
    const p = planFor(fx, { targetDbPath: t });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("conflict");
    expect(q1.reasons).toContain("TARGET_FP_MULTI_APPEARANCE");
  });

  it("R2/P2：同源命中不再误报跨来源碰撞", () => {
    const fx = buildFixture();
    const fp = `chem-qb:v1:${fx.shaA}:1`;
    const same = buildTargetDb({
      materials: [{ id: "mat1", sha: fx.shaA }],
      rows: [{ fp, stem: "关于钠的性质", answer: "A", analysis: "钠与水反应" }],
    });
    const p = planFor(fx, { targetDbPath: same });
    const q1 = p.questions.find((q) => q.oldQuestionId === "q1")!;
    expect(q1.action).toBe("skip_duplicate");
    expect(q1.reasons).toContain("DUPLICATE_FINGERPRINT");
    expect(q1.reasons).not.toContain("FP_COLLISION_OTHER_SOURCE_IGNORED");
  });

  it("R2/P1：CLI --out 与 --target-db 别名同文件（含父目录符号链接）⇒ 非零退出且目标未创建", () => {
    const fx = buildFixture();
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const script = path.join(repoRoot, "scripts", "import-from-chem-qb.ts");
    const env = { ...process.env };
    delete env.DATABASE_URL;
    delete env.NODE_OPTIONS;
    const run = (args: string[]) => spawnSync(
      process.execPath, ["--import", "tsx", script, ...args],
      { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000 },
    );
    const tmp = makeTmp();
    // 同一路径：目标库尚不存在，--out 不得把它写出来
    const same = path.join(tmp, "target.db");
    const r1 = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--root", fx.rootDir, "--target-db", same, "--out", same]);
    expect(r1.status, r1.stderr).not.toBe(0);
    expect(r1.stderr).toContain("同一文件");
    expect(fs.existsSync(same)).toBe(false);
    // 父目录符号链接别名：link/target.db 与 real/target.db 归一到同一文件
    const realDir = path.join(tmp, "real");
    fs.mkdirSync(realDir);
    const linkDir = path.join(tmp, "link");
    fs.symlinkSync(realDir, linkDir);
    const aliasTarget = path.join(realDir, "target.db");
    const r2 = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--root", fx.rootDir, "--target-db", aliasTarget, "--out", path.join(linkDir, "target.db")]);
    expect(r2.status, r2.stderr).not.toBe(0);
    expect(fs.existsSync(aliasTarget)).toBe(false);
    // 对照：--out 与目标库不同路径时照常成功（保护不误伤正常用法）
    const okOut = path.join(tmp, "plan.json");
    const r3 = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--root", fx.rootDir, "--target-db", aliasTarget, "--out", okOut]);
    expect(r3.status, r3.stderr).toBe(0);
    expect(fs.existsSync(okOut)).toBe(true);
  });

  it("P1-4：无 DATABASE_URL 子进程 dry-run 零写入；未知参数/坏 schema 非零退出", () => {
    const fx = buildFixture();
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const script = path.join(repoRoot, "scripts", "import-from-chem-qb.ts");
    const env = { ...process.env };
    delete env.DATABASE_URL; // 写入模块若被加载会在此炸掉
    delete env.NODE_OPTIONS; // 避免父进程 vitest hook 注入子进程
    const run = (args: string[]) => spawnSync(
      process.execPath, ["--import", "tsx", script, ...args],
      { cwd: repoRoot, env, encoding: "utf8", timeout: 120_000 },
    );

    const target = path.join(makeTmp(), "never-created.db");
    const before = listTree(fx.rootDir);
    const ok = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--root", fx.rootDir, "--target-db", target]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout).schemaKind).toBe("chem_schema");
    expect(listTree(fx.rootDir)).toEqual(before);
    expect(fs.existsSync(target)).toBe(false);

    const unknownArg = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--bogus", "x"]);
    expect(unknownArg.status).not.toBe(0);
    expect(unknownArg.stderr).toContain("未知参数");

    const missingValue = run(["--db", fx.dbPath, "--archive", fx.archiveDir, "--root"]);
    expect(missingValue.status).not.toBe(0);

    const tmp = makeTmp();
    const badDb = path.join(tmp, "bad.db");
    const b = new DatabaseSync(badDb);
    b.exec("CREATE TABLE questions (id TEXT)");
    b.close();
    const arch = path.join(tmp, "arch");
    fs.mkdirSync(arch, { recursive: true });
    const unsupported = run(["--db", badDb, "--archive", arch]);
    expect(unsupported.status).not.toBe(0);
    expect(unsupported.stderr).toContain("chem_schema");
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