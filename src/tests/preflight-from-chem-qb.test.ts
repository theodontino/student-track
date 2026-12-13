/**
 * src/tests/preflight-from-chem-qb.test.ts —— QB-01 迁移预检工具测试。
 *
 * 全部使用合成数据：临时目录里现造的迷你 chem_schema 库 + 假归档目录，
 * 不读取任何真实题库、不含真实试题或学生信息。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

import {
  answerExpectationOf,
  buildPreflightReport,
  locateDocument,
  resolveArchiveCandidate,
} from "../../scripts/preflight-from-chem-qb";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (p: string) => any;
};

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qb01-preflight-"));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

interface Fixture {
  dbPath: string;
  rootDir: string;
  archiveDir: string;
}

/** 造一个覆盖全部关键分支的最小 chem_schema 夹具。 */
function buildFixture(): Fixture {
  const tmp = makeTmp();
  const rootDir = path.join(tmp, "chemqb");
  const archiveDir = path.join(rootDir, "data");
  fs.mkdirSync(path.join(rootDir, "inbox"), { recursive: true });
  fs.mkdirSync(path.join(archiveDir, "assets", "deadbeef"), { recursive: true });

  // 文档 A：定位成功且哈希一致（解析版，应有答案）
  const contentA = "synthetic-doc-A";
  const shaA = sha256(contentA);
  fs.writeFileSync(path.join(rootDir, "inbox", "专题A（解析版）.docx"), contentA);
  // 文档 B：同名文件在但内容被改过 ⇒ SHA 不符（解析版）
  const shaB = sha256("synthetic-doc-B-original");
  fs.writeFileSync(path.join(rootDir, "inbox", "专题B（解析版）.docx"), "synthetic-doc-B-tampered");
  // 文档 C：库里有记录但磁盘文件不存在（解析版）
  const shaC = sha256("synthetic-doc-C-gone");
  // 文档 D：原卷版，本就无答案
  const contentD = "synthetic-doc-D";
  const shaD = sha256(contentD);
  fs.writeFileSync(path.join(rootDir, "inbox", "某市期末（原卷版）.pdf"), contentD);
  // 一张真实存在的切图 + 一条指向不存在文件的引用
  fs.writeFileSync(path.join(archiveDir, "assets", "deadbeef", "img_001.png"), "fake-png");

  const dbPath = path.join(tmp, "fixture.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE documents (
      sha256 TEXT PRIMARY KEY, name TEXT, rel_path TEXT, has_answer TEXT DEFAULT '未知');
    CREATE TABLE questions (
      id TEXT PRIMARY KEY, doc_sha256 TEXT, stem TEXT DEFAULT '', raw_text TEXT DEFAULT '',
      options_json TEXT DEFAULT '[]', answer TEXT DEFAULT '', analysis TEXT DEFAULT '',
      images_json TEXT DEFAULT '[]', has_formula INTEGER DEFAULT 0, split_status TEXT DEFAULT 'done');
  `);
  const insDoc = db.prepare("INSERT INTO documents VALUES (?,?,?,?)");
  insDoc.run(shaA, "专题A（解析版）.docx", "inbox/专题A（解析版）.docx", "是");
  insDoc.run(shaB, "专题B（解析版）.docx", "inbox/专题B（解析版）.docx", "是");
  insDoc.run(shaC, "专题C（解析版）.docx", "inbox/专题C（解析版）.docx", "是");
  insDoc.run(shaD, "某市期末（原卷版）.pdf", "inbox/某市期末（原卷版）.pdf", "否");

  const insQ = db.prepare(
    `INSERT INTO questions (id, doc_sha256, stem, raw_text, answer, analysis, images_json, has_formula, split_status)
     VALUES (?,?,?,?,?,?,?,?,?)`);
  // q1 干净题（解析版，答案解析齐全）→ 可迁移
  insQ.run("q1", shaA, "关于钠的性质的说法正确的是", "raw1", "A", "钠与水反应", "[]", 0, "done");
  // q2 公式占位 → 待修复
  insQ.run("q2", shaA, "[FORMULA]与盐酸反应", "raw2", "B", "解析", "[]", 1, "done");
  // q3 文档 SHA 不符 → 阻塞
  insQ.run("q3", shaB, "氯的性质", "raw3", "C", "解析", "[]", 0, "done");
  // q4 孤儿题（documents 里没有这条 sha）→ 阻塞
  insQ.run("q4", sha256("no-such-doc"), "铁的性质", "raw4", "D", "解析", "[]", 0, "done");
  // q5 解析版缺答案缺解析 → 待修复 + 疑丢失
  insQ.run("q5", shaA, "硫的性质", "raw5", "", "", "[]", 0, "done");
  // q6 原卷版缺答案 → 不算缺陷，可迁移，answerGap.originallyAbsent
  insQ.run("q6", shaD, "硅的性质", "raw6", "", "", "[]", 0, "done");
  // q7 拆题 fallback + 图片引用一条在一条丢 → 待修复
  insQ.run("q7", shaA, "铝的热电工", "raw7", "A", "解析",
    JSON.stringify(["assets/deadbeef/img_001.png", "assets/ffffeeee/img_404.png"]), 0, "fallback");
  // q8 空题干 → 阻塞
  insQ.run("q8", shaA, "", "", "A", "解析", "[]", 0, "done");
  db.close();
  return { dbPath, rootDir, archiveDir };
}

function runReport(fx: Fixture) {
  const db = new DatabaseSync(fx.dbPath, { readOnly: true });
  try {
    return buildPreflightReport(db, { dbPath: fx.dbPath, archiveDir: fx.archiveDir, rootDir: fx.rootDir });
  } finally {
    db.close();
  }
}

describe("preflight-from-chem-qb（合成数据）", () => {
  it("定位与哈希分开统计：SHA 不符判为不可用", () => {
    const r = runReport(buildFixture());
    expect(r.documents.total).toBe(4);
    expect(r.documents.located).toBe(3); // A、B(同名但内容不符)、D
    expect(r.documents.notFound).toBe(1); // C 文件缺失
    expect(r.documents.hashOk).toBe(2); // A、D
    expect(r.documents.hashMismatch).toBe(1); // B
    expect(r.documents.hashUnknown).toBe(1); // C 无从验证
  });

  it("SHA 不符文档下的题目一律阻塞，同名文件不算有效原件", () => {
    const r = runReport(buildFixture());
    const q3 = r.items.find((i) => i.id === "q3")!;
    expect(q3.readiness).toBe("blocked");
    expect(q3.reasons).toContain("SHA_MISMATCH");
  });

  it("就绪状态互斥且总数对账", () => {
    const r = runReport(buildFixture());
    const { migratable, needs_fix, blocked } = r.questions.readiness;
    expect(migratable + needs_fix + blocked).toBe(r.questions.total);
    expect(r.questions.total).toBe(8);
    // 可迁移：q1、q6；待修复：q2、q5、q7；阻塞：q3、q4、q8
    expect(migratable).toBe(2);
    expect(needs_fix).toBe(3);
    expect(blocked).toBe(3);
    const byId = Object.fromEntries(r.items.map((i) => [i.id, i.readiness]));
    expect(byId).toEqual({
      q1: "migratable", q2: "needs_fix", q3: "blocked", q4: "blocked",
      q5: "needs_fix", q6: "migratable", q7: "needs_fix", q8: "blocked",
    });
  });

  it("缺答案区分疑丢失 / 原卷本无 / 未知文档", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.missingAnswer).toBe(2); // q5、q6
    expect(r.questions.answerGap.suspectedLost).toBe(1); // q5（解析版）
    expect(r.questions.answerGap.originallyAbsent).toBe(1); // q6（原卷版）
    const q5 = r.items.find((i) => i.id === "q5")!;
    expect(q5.reasons).toContain("ANSWER_LOST_SUSPECTED");
    const q6 = r.items.find((i) => i.id === "q6")!;
    expect(q6.reasons).not.toContain("ANSWER_LOST_SUSPECTED");
  });

  it("质量旗标允许重叠：公式、缺图、拆题失败", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.formulaPlaceholder).toBe(1);
    expect(r.questions.flags.splitNotDone).toBe(1);
    expect(r.questions.flags.imageRefsTotal).toBe(2);
    expect(r.questions.flags.imageRefsMissing).toBe(1);
    expect(r.questions.flags.questionsWithMissingImage).toBe(1);
    expect(r.questions.orphan).toBe(1);
    expect(r.questions.linked).toBe(7);
  });

  it("answerExpectationOf 按文档名与 has_answer 推断", () => {
    expect(answerExpectationOf({ name: "x（解析版）.docx" })).toBe("expected");
    expect(answerExpectationOf({ name: "y（原卷版）.pdf" })).toBe("not_expected");
    expect(answerExpectationOf({ name: "z.pdf", has_answer: "是" })).toBe("expected");
    expect(answerExpectationOf({ name: "w.pdf" })).toBe("unknown");
  });

  it("locateDocument 支持 rel_path 与 archive 候选两条路", () => {
    const fx = buildFixture();
    const hit = locateDocument(
      { rel_path: "inbox/专题A（解析版）.docx", name: "专题A（解析版）.docx" },
      fx.rootDir, fx.archiveDir);
    expect(hit?.via).toBe("rel_path");
    // 没有 rel_path 时退回 basename 候选
    const hit2 = locateDocument({ name: "专题A（解析版）.docx" }, fx.rootDir, fx.archiveDir);
    expect(hit2).toBeNull(); // basename 在 root/archive 下都找不到 ⇒ 定位失败而非误判
    const hit3 = locateDocument({ rel_path: "assets/deadbeef/img_001.png" }, fx.archiveDir, fx.archiveDir);
    expect(hit3?.via).toBe("rel_path");
  });

  it("resolveArchiveCandidate 拒绝越界路径", () => {
    const fx = buildFixture();
    expect(resolveArchiveCandidate(fx.archiveDir, "../../etc/passwd")).toBeNull();
    expect(resolveArchiveCandidate(fx.archiveDir, "")).toBeNull();
  });
});