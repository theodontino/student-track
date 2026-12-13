/**
 * src/tests/preflight-from-chem-qb.test.ts —— QB-01/R1 迁移预检工具测试。
 *
 * 全部使用合成数据：临时目录里现造的迷你 chem_schema 库 + 假归档目录，
 * 不读取任何真实题库、不含真实试题或学生信息。
 * R1 新增覆盖：真实 has_answer 枚举、解析/仅答案预期、图片三方一致性、
 * --out 写入防护、--root 缺省推断。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";

import {
  buildPreflightReport,
  checkOutPath,
  docRoleOf,
  expectationsOf,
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

/** 造一个覆盖全部关键分支的最小 chem_schema 夹具（合成数据）。 */
function buildFixture(): Fixture {
  const tmp = makeTmp();
  const rootDir = path.join(tmp, "chemqb");
  const archiveDir = path.join(rootDir, "data");
  fs.mkdirSync(path.join(rootDir, "inbox"), { recursive: true });
  fs.mkdirSync(path.join(archiveDir, "assets", "deadbeef"), { recursive: true });

  // A：解析版（枚举），定位成功且哈希一致
  const shaA = sha256("synthetic-doc-A");
  fs.writeFileSync(path.join(rootDir, "inbox", "专题A（解析版）.docx"), "synthetic-doc-A");
  // B：同名文件在但内容被改过 ⇒ SHA 不符（解析版）
  const shaB = sha256("synthetic-doc-B-original");
  fs.writeFileSync(path.join(rootDir, "inbox", "专题B（解析版）.docx"), "synthetic-doc-B-tampered");
  // C：库里有记录但磁盘文件不存在（解析版）
  const shaC = sha256("synthetic-doc-C-gone");
  // D：原卷版（枚举），本就无答案
  const shaD = sha256("synthetic-doc-D");
  fs.writeFileSync(path.join(rootDir, "inbox", "某市期末（原卷版）.pdf"), "synthetic-doc-D");
  // E：仅答案（枚举），文件名中性，只有答案没有解析
  const shaE = sha256("synthetic-doc-E");
  fs.writeFileSync(path.join(rootDir, "inbox", "期末真题试卷答案.docx"), "synthetic-doc-E");
  // F：枚举「未知」且名字无线索 ⇒ 角色未知
  const shaF = sha256("synthetic-doc-F");
  fs.writeFileSync(path.join(rootDir, "inbox", "期末检测卷.docx"), "synthetic-doc-F");
  // G：枚举「未知」但名字含「原卷」⇒ 名字启发式兜底
  const shaG = sha256("synthetic-doc-G");
  fs.writeFileSync(path.join(rootDir, "inbox", "月考卷（原卷）.docx"), "synthetic-doc-G");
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
      images_json TEXT DEFAULT '[]', has_image INTEGER DEFAULT 0,
      has_formula INTEGER DEFAULT 0, split_status TEXT DEFAULT 'done');
  `);
  const insDoc = db.prepare("INSERT INTO documents VALUES (?,?,?,?)");
  insDoc.run(shaA, "专题A（解析版）.docx", "inbox/专题A（解析版）.docx", "解析版");
  insDoc.run(shaB, "专题B（解析版）.docx", "inbox/专题B（解析版）.docx", "解析版");
  insDoc.run(shaC, "专题C（解析版）.docx", "inbox/专题C（解析版）.docx", "解析版");
  insDoc.run(shaD, "某市期末（原卷版）.pdf", "inbox/某市期末（原卷版）.pdf", "原卷");
  insDoc.run(shaE, "期末真题试卷答案.docx", "inbox/期末真题试卷答案.docx", "仅答案");
  insDoc.run(shaF, "期末检测卷.docx", "inbox/期末检测卷.docx", "未知");
  insDoc.run(shaG, "月考卷（原卷）.docx", "inbox/月考卷（原卷）.docx", "未知");

  const insQ = db.prepare(
    `INSERT INTO questions (id, doc_sha256, stem, raw_text, answer, analysis, images_json, has_image, has_formula, split_status)
     VALUES (?,?,?,?,?,?,?,?,?,?)`);
  // q1 干净题（解析版，答案解析齐全）→ 可迁移
  insQ.run("q1", shaA, "关于钠的性质的说法正确的是", "raw1", "A", "钠与水反应", "[]", 0, 0, "done");
  // q2 公式占位 → 待修复
  insQ.run("q2", shaA, "[FORMULA]与盐酸反应", "raw2", "B", "解析", "[]", 0, 1, "done");
  // q3 文档 SHA 不符 → 阻塞
  insQ.run("q3", shaB, "氯的性质", "raw3", "C", "解析", "[]", 0, 0, "done");
  // q4 孤儿题（documents 里没有这条 sha）→ 阻塞
  insQ.run("q4", sha256("no-such-doc"), "铁的性质", "raw4", "D", "解析", "[]", 0, 0, "done");
  // q5 解析版缺答案缺解析 → 待修复 + 双双疑丢失
  insQ.run("q5", shaA, "硫的性质", "raw5", "", "", "[]", 0, 0, "done");
  // q6 原卷缺答案缺解析 → 不算缺陷，可迁移
  insQ.run("q6", shaD, "硅的性质", "raw6", "", "", "[]", 0, 0, "done");
  // q7 拆题 fallback + 图片清单两条一条丢；正文引用与清单一致 → 待修复
  insQ.run("q7", shaA, "铝的热电工 ![](assets/deadbeef/img_001.png) ![](assets/ffffeeee/img_404.png)", "raw7", "A", "解析",
    JSON.stringify(["assets/deadbeef/img_001.png", "assets/ffffeeee/img_404.png"]), 1, 0, "fallback");
  // q8 空题干 → 阻塞
  insQ.run("q8", shaA, "", "", "A", "解析", "[]", 0, 0, "done");
  // q9 解析版有答案但缺解析 → 待修复（ANALYSIS_LOST_SUSPECTED）
  insQ.run("q9", shaA, "磷的性质", "raw9", "A", "", "[]", 0, 0, "done");
  // q10 仅答案版：有答案、无解析 → 不算缺陷，可迁移
  insQ.run("q10", shaE, "氮的性质", "raw10", "B", "", "[]", 0, 0, "done");
  // q11 images_json 损坏（非法 JSON）→ 待修复，不静默吞掉
  insQ.run("q11", shaA, "钾的性质", "raw11", "A", "解析", '{"broken', 0, 0, "done");
  // q12 has_image=1 但清单为空 → 待修复（HAS_IMAGE_MISMATCH）
  insQ.run("q12", shaA, "钙的性质", "raw12", "A", "解析", "[]", 1, 0, "done");
  // q13 正文有图片引用但清单为空 → 待修复（IMAGE_REFS_MISMATCH）
  insQ.run("q13", shaA, "观察装置 ![](assets/deadbeef/img_001.png)", "raw13", "A", "解析", "[]", 0, 0, "done");
  // q14 角色未知文档缺答案解析 → 待修复（UNKNOWN_DOC 归因）
  insQ.run("q14", shaF, "钠的保存方法", "raw14", "", "", "[]", 0, 0, "done");
  db.close();
  return { dbPath, rootDir, archiveDir };
}

function runReport(fx: Fixture, withRoot = true) {
  const db = new DatabaseSync(fx.dbPath, { readOnly: true });
  try {
    return buildPreflightReport(db, {
      dbPath: fx.dbPath,
      archiveDir: fx.archiveDir,
      ...(withRoot ? { rootDir: fx.rootDir } : {}),
    });
  } finally {
    db.close();
  }
}

describe("preflight-from-chem-qb（合成数据，R1）", () => {
  it("定位与哈希分开统计：SHA 不符判为不可用", () => {
    const r = runReport(buildFixture());
    expect(r.documents.total).toBe(7);
    expect(r.documents.located).toBe(6); // A、B(同名但内容不符)、D、E、F、G
    expect(r.documents.notFound).toBe(1); // C 文件缺失
    expect(r.documents.hashOk).toBe(5); // A、D、E、F、G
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
    expect(r.questions.total).toBe(14);
    // 可迁移：q1、q6、q10；待修复：q2、q5、q7、q9、q11、q12、q13、q14；阻塞：q3、q4、q8
    expect(migratable).toBe(3);
    expect(needs_fix).toBe(8);
    expect(blocked).toBe(3);
    const byId = Object.fromEntries(r.items.map((i) => [i.id, i.readiness]));
    expect(byId).toEqual({
      q1: "migratable", q2: "needs_fix", q3: "blocked", q4: "blocked",
      q5: "needs_fix", q6: "migratable", q7: "needs_fix", q8: "blocked",
      q9: "needs_fix", q10: "migratable", q11: "needs_fix", q12: "needs_fix",
      q13: "needs_fix", q14: "needs_fix",
    });
  });

  it("缺答案按真实枚举区分：疑丢失 / 原卷本无 / 仅答案应有 / 未知文档", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.missingAnswer).toBe(3); // q5、q6、q14
    expect(r.questions.answerGap.suspectedLost).toBe(1); // q5（解析版）
    expect(r.questions.answerGap.originallyAbsent).toBe(1); // q6（原卷）
    expect(r.questions.answerGap.unknownDoc).toBe(1); // q14（未知）
    const q5 = r.items.find((i) => i.id === "q5")!;
    expect(q5.reasons).toContain("ANSWER_LOST_SUSPECTED");
    const q6 = r.items.find((i) => i.id === "q6")!;
    expect(q6.reasons).not.toContain("ANSWER_LOST_SUSPECTED");
    const q14 = r.items.find((i) => i.id === "q14")!;
    expect(q14.reasons).toContain("ANSWER_MISSING_UNKNOWN_DOC");
    // 仅答案版有答案 → 不算缺失
    expect(r.items.find((i) => i.id === "q10")!.reasons).not.toContain("ANSWER_LOST_SUSPECTED");
  });

  it("解析版缺解析计入待修复；仅答案版/原卷缺解析不算缺陷", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.missingAnalysis).toBe(5); // q5、q6、q9、q10、q14
    expect(r.questions.analysisGap.suspectedLost).toBe(2); // q5、q9（解析版）
    expect(r.questions.analysisGap.notExpected).toBe(2); // q6（原卷）、q10（仅答案）
    expect(r.questions.analysisGap.unknownDoc).toBe(1); // q14
    const q9 = r.items.find((i) => i.id === "q9")!;
    expect(q9.readiness).toBe("needs_fix");
    expect(q9.reasons).toContain("ANALYSIS_LOST_SUSPECTED");
    const q10 = r.items.find((i) => i.id === "q10")!;
    expect(q10.readiness).toBe("migratable");
    expect(q10.reasons).not.toContain("ANALYSIS_LOST_SUSPECTED");
  });

  it("images_json 损坏、清单与正文引用不一致、has_image 不一致均标待修复", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.imagesJsonCorrupt).toBe(1); // q11
    expect(r.questions.flags.imageRefsMismatch).toBe(1); // q13
    expect(r.questions.flags.hasImageMismatch).toBe(1); // q12
    const q11 = r.items.find((i) => i.id === "q11")!;
    expect(q11.reasons).toContain("IMAGES_JSON_CORRUPT");
    const q12 = r.items.find((i) => i.id === "q12")!;
    expect(q12.reasons).toContain("HAS_IMAGE_MISMATCH");
    const q13 = r.items.find((i) => i.id === "q13")!;
    expect(q13.reasons).toContain("IMAGE_REFS_MISMATCH");
    // q7 正文引用与清单完全一致 → 不触发一致性旗标（但磁盘缺图仍在）
    const q7 = r.items.find((i) => i.id === "q7")!;
    expect(q7.reasons).not.toContain("IMAGE_REFS_MISMATCH");
    expect(q7.reasons).toContain("IMAGE_MISSING");
  });

  it("质量旗标允许重叠：公式、缺图、拆题失败", () => {
    const r = runReport(buildFixture());
    expect(r.questions.flags.formulaPlaceholder).toBe(1);
    expect(r.questions.flags.splitNotDone).toBe(1);
    expect(r.questions.flags.imageRefsTotal).toBe(3); // q7 两条 + q13 一条
    expect(r.questions.flags.imageRefsMissing).toBe(1);
    expect(r.questions.flags.questionsWithMissingImage).toBe(1);
    expect(r.questions.orphan).toBe(1);
    expect(r.questions.linked).toBe(13);
  });

  it("docRoleOf：枚举优先，「未知」才走名字启发式", () => {
    // 真实枚举
    expect(docRoleOf({ has_answer: "解析版" }).role).toBe("analysis");
    expect(docRoleOf({ has_answer: "原卷" }).role).toBe("original");
    expect(docRoleOf({ has_answer: "仅答案" }).role).toBe("answer_only");
    expect(docRoleOf({ has_answer: "原卷", name: "x（解析版）.pdf" }).role).toBe("original"); // 枚举压过名字
    expect(docRoleOf({ has_answer: "解析版" }).from).toBe("enum");
    // 名字启发式（仅当枚举缺失或「未知」）
    expect(docRoleOf({ has_answer: "未知", name: "y（解析版）.docx" })).toEqual({ role: "analysis", from: "name" });
    expect(docRoleOf({ name: "z（原卷版）.pdf" })).toEqual({ role: "original", from: "name" });
    expect(docRoleOf({ name: "w答案.docx" })).toEqual({ role: "answer_only", from: "name" });
    expect(docRoleOf({ name: "v.docx", has_answer: "未知" })).toEqual({ role: "unknown", from: "unknown" });
    // 预期表
    expect(expectationsOf("analysis")).toEqual({ answer: true, analysis: true, known: true });
    expect(expectationsOf("original")).toEqual({ answer: false, analysis: false, known: true });
    expect(expectationsOf("answer_only")).toEqual({ answer: true, analysis: false, known: true });
    expect(expectationsOf("unknown").known).toBe(false);
  });

  it("locateDocument 支持 rel_path 与 archive 候选两条路", () => {
    const fx = buildFixture();
    const hit = locateDocument(
      { rel_path: "inbox/专题A（解析版）.docx", name: "专题A（解析版）.docx" },
      [fx.rootDir, fx.archiveDir], fx.archiveDir);
    expect(hit?.via).toBe("rel_path");
    // 没有 rel_path 时退回 basename 候选（只查 archiveDir）
    const hit2 = locateDocument({ name: "专题A（解析版）.docx" }, [fx.rootDir, fx.archiveDir], fx.archiveDir);
    expect(hit2).toBeNull(); // basename 在 archive 下找不到 ⇒ 定位失败而非误判
    const hit3 = locateDocument({ rel_path: "assets/deadbeef/img_001.png" }, [fx.archiveDir], fx.archiveDir);
    expect(hit3?.via).toBe("rel_path");
  });

  it("未提供 --root 时默认取归档根上一级，rel_path 仍可定位", () => {
    const fx = buildFixture();
    const r = runReport(fx, false); // 不传 rootDir
    expect(r.documents.located).toBe(6);
    expect(r.documents.hashOk).toBe(5);
  });

  it("resolveArchiveCandidate 拒绝越界路径", () => {
    const fx = buildFixture();
    expect(resolveArchiveCandidate(fx.archiveDir, "../../etc/passwd")).toBeNull();
    expect(resolveArchiveCandidate(fx.archiveDir, "")).toBeNull();
  });

  it("checkOutPath：拒绝覆盖已有文件、拒绝写入受保护路径", () => {
    const fx = buildFixture();
    const tmp = path.dirname(fx.dbPath);
    const ok = path.join(tmp, "fresh-report.json");
    expect(checkOutPath(ok, fx)).toEqual([]);
    fs.writeFileSync(ok, "{}");
    const errs = checkOutPath(ok, fx);
    expect(errs.some((e) => e.includes("拒绝覆盖"))).toBe(true);
    // 受保护：归档目录内 / 库文件本身 / chem-qb 根内
    for (const target of [
      path.join(fx.archiveDir, "report.json"),
      path.join(fx.rootDir, "report.json"),
      fx.dbPath,
    ]) {
      expect(checkOutPath(target, fx).some((e) => e.includes("受保护"))).toBe(true);
    }
  });
});