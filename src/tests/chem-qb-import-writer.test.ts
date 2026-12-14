/**
 * QB-02B/B1-R1 资产准备协议测试：全部使用隔离合成目录与合成字节夹具，
 * 零 DB 写、零真实数据。覆盖 REVISE 四条 P1：
 * 恶意 runId / symlink 攻击面 / 外部哨兵不变、journal 严格 schema 与恢复关联、
 * 持久化降级与真实 I/O 错误拒绝、签名级类型核验（截断拒绝）、
 * 真实子进程 SIGKILL 中断与确定性竞争（与人工构造状态明确区分）。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireLock,
  auditJournals,
  cleanupStaging,
  listUnrecordedFiles,
  locatorFor,
  prepareAssets,
  recoverJournal,
  releaseLock,
  safeResolve,
  verifyMagicType,
  validateAssetInput,
  WriterError,
  type AssetInput,
} from "../../scripts/chem-qb-import-writer";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const writerPath = path.join(repoRoot, "scripts/chem-qb-import-writer.ts");

// ---- 合成夹具（签名级有效；不含任何真实教学资料） ----
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND_TAIL = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
function mkPng(body: string): Buffer {
  return Buffer.concat([PNG_SIG, Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x52, 0x48]), Buffer.from(body), IEND_TAIL]);
}
const PNG = mkPng("synthetic-png-body-A");
const PNG_TRUNCATED = Buffer.concat([PNG_SIG, Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x52, 0x48]), Buffer.from("no-iend-here")]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x11, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0xff, 0xd9]);
const JPG_TRUNCATED = JPG.subarray(0, JPG.length - 2);
const PDF = Buffer.from("%PDF-1.4\nsynthetic-pdf-body\ntrailer\n%%EOF\n");
const PDF_NO_EOF = Buffer.from("%PDF-1.4\nsynthetic truncated body, no eof marker");
const DOCX = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from("synthetic-local-file-header word/document.xml more-bytes"),
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.alloc(18),
]);
const PLAIN_ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("random.zip.entry"), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
const WEBP = (() => {
  const b = Buffer.alloc(20);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(12, 4); // 声明长度 = 20-8
  b.write("WEBP", 8, "latin1");
  return b;
})();
const WEBP_BAD_SIZE = (() => { const b = Buffer.from(WEBP); b.writeUInt32LE(99999, 4); return b; })();

const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const errCode = (e: unknown) => (e as WriterError).code ?? String(e);
const tmpRoots: string[] = [];
function mkRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-writer-test-"));
  tmpRoots.push(dir);
  return fs.realpathSync(dir); // macOS /var ⇒ /private/var：统一可信根为真实路径
}
function assetFor(bytes: Buffer, rel: string): AssetInput {
  return { bytes, expectedSha256: sha(bytes), expectedRelPath: rel };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`等待超时: ${what}`);
    await sleep(40);
  }
}
function journalDirOf(root: string): string { return path.join(root, ".import-journal"); }
function writeJournal(root: string, runId: string, entries: unknown[]): void {
  fs.mkdirSync(journalDirOf(root), { recursive: true });
  fs.writeFileSync(path.join(journalDirOf(root), `${runId}.ndjson`), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}
function mkEntry(runId: string, op: string, shaHex: string, locator?: string, extra: Record<string, unknown> = {}) {
  return { ts: new Date().toISOString(), runId, op, sha256: shaHex, locator: locator ?? locatorFor(shaHex, "png"), ...extra };
}
function allJournalEntries(root: string) { return auditJournals(journalDirOf(root)).entries; }
function lockPathOf(root: string): string { return path.join(root, ".import.lock"); }

afterEach(() => {
  for (const dir of tmpRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 子进程夹具：真实中断 / 确定性竞争窗口 ----
const CHILD_SRC = `
import fs from "node:fs";
import { createHash } from "node:crypto";
import { prepareAssets } from ${JSON.stringify(writerPath)};
const [root, bytesPath, rel, mode, barrierPath, outPath] = process.argv.slice(2);
const bytes = fs.readFileSync(bytesPath);
const hooks = {};
if (mode === "kill") hooks.beforeLink = () => process.kill(process.pid, "SIGKILL");
if (mode === "barrier") hooks.beforeLink = () => {
  const t0 = Date.now();
  while (!fs.existsSync(barrierPath)) {
    if (Date.now() - t0 > 25000) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
  }
};
try {
  const res = prepareAssets({
    root,
    lockPath: mode === "kill" ? undefined : null, // kill 模式必须持默认锁（验证死锁回收）；竞争模式关掉锁构造 link 竞争
    hooks,
    assets: [{ bytes, expectedSha256: createHash("sha256").update(bytes).digest("hex"), expectedRelPath: rel }],
  });
  fs.writeFileSync(outPath, JSON.stringify({ ok: true, statuses: res.results.map((r) => r.status) }));
} catch (e) {
  fs.writeFileSync(outPath, JSON.stringify({ ok: false, code: e.code, message: String(e.message) }));
  process.exitCode = 2;
}
`;
function runChild(root: string, tag: string, mode: "kill" | "barrier" | "plain", barrierPath?: string) {
  const bytesPath = path.join(root, `asset-${tag}.png`);
  fs.writeFileSync(bytesPath, PNG);
  const script = path.join(root, `child-${tag}.mjs`);
  const out = path.join(root, `child-${tag}.json`);
  fs.writeFileSync(script, CHILD_SRC);
  fs.rmSync(out, { force: true });
  const child = spawn(process.execPath, ["--import", "tsx", script, root, bytesPath, `race/${tag}.png`, mode, barrierPath ?? "", out], { cwd: repoRoot });
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += String(d); });
  return new Promise<{ code: number | null; signal: string | null; payload: { ok: boolean; statuses?: string[]; code?: string; message?: string } }>((resolve, reject) => {
    child.on("close", (code, signal) => {
      let payload: { ok: boolean; statuses?: string[]; code?: string; message?: string };
      try {
        payload = JSON.parse(fs.readFileSync(out, "utf8"));
      } catch {
        if (signal) { resolve({ code, signal, payload: { ok: false, message: "killed-before-output" } }); return; } // 真实中断：本就不应写输出
        reject(new Error(`child ${tag} 无输出 (code=${code}, signal=${signal}): ${stderr.slice(0, 300)}`));
        return;
      }
      resolve({ code, signal, payload });
    });
  });
}

// ===========================================================================
describe("B1-R1 类型核验（签名级，拒绝截断/任意 ZIP）", () => {
  it("有效夹具通过：png/jpg/pdf/docx/webp", () => {
    expect(verifyMagicType(PNG)).toBe("png");
    expect(verifyMagicType(JPG)).toBe("jpg");
    expect(verifyMagicType(PDF)).toBe("pdf");
    expect(verifyMagicType(DOCX)).toBe("docx");
    expect(verifyMagicType(WEBP)).toBe("webp");
  });

  it("截断与错误结构一律拒绝：无 IEND 的 PNG、无 EOI 的 JPEG、无 %%EOF 的 PDF、无 document.xml 的任意 ZIP、声明长度越界的 WEBP", () => {
    expect(verifyMagicType(PNG_TRUNCATED)).toBeNull();
    expect(verifyMagicType(JPG_TRUNCATED)).toBeNull();
    expect(verifyMagicType(PDF_NO_EOF)).toBeNull();
    expect(verifyMagicType(PLAIN_ZIP)).toBeNull();
    expect(verifyMagicType(WEBP_BAD_SIZE)).toBeNull();
    expect(verifyMagicType(Buffer.from("just some text"))).toBeNull();
  });

  it("validateAssetInput：不可信路径/空字节/SHA 不符/类型未核验", () => {
    for (const rel of ["/etc/passwd", "a/../../b", "C:/x.png", ""]) {
      try { validateAssetInput(assetFor(PNG, rel)); expect.unreachable(); } catch (e) { expect(errCode(e)).toBe("SRC_PATH_UNTRUSTED"); }
    }
    try {
      validateAssetInput({ bytes: Buffer.alloc(0), expectedSha256: sha(Buffer.alloc(0)), expectedRelPath: "a/e.png" });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SIZE_OUT_OF_BOUNDS"); }
    try {
      validateAssetInput({ bytes: PNG, expectedSha256: "0".repeat(64), expectedRelPath: "a/e.png" });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SHA_MISMATCH"); }
    try {
      validateAssetInput({ bytes: PLAIN_ZIP, expectedSha256: sha(PLAIN_ZIP), expectedRelPath: "a/e.bin" });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("TYPE_UNVERIFIED"); }
  });
});

// ===========================================================================
describe("B1-R1 准备：内容寻址、每运行 journal、no-clobber、幂等", () => {
  it("png+pdf 落盘：每运行独占 journal（wx+0600）、intent→done、暂存清理、未记账清单为空", () => {
    const root = mkRoot();
    const res = prepareAssets({ root, assets: [assetFor(PNG, "doc/img/p1.png"), assetFor(PDF, "doc/src/p.pdf")] });
    expect(res.results.map((r) => r.status)).toEqual(["linked", "linked"]);
    expect(res.durabilityDegraded).toBe(false);
    expect(res.unrecorded.unrecorded).toEqual([]);
    expect(res.unrecorded.suspicious).toEqual([]);
    for (const r of res.results) {
      expect(r.locator).toMatch(/^question-assets\/[0-9a-f]{2}\/[0-9a-f]{64}\.(png|pdf)$/);
      expect(fs.readFileSync(safeResolve(root, r.locator))).toEqual(Buffer.from(r.sha256 === sha(PNG) ? PNG : PDF));
    }
    const jf = path.join(journalDirOf(root), `${res.runId}.ndjson`);
    expect(fs.existsSync(jf)).toBe(true);
    expect((fs.statSync(jf).mode & 0o777)).toBe(0o600); // 安全权限
    expect(allJournalEntries(root).map((e) => e.op)).toEqual(["intent", "done", "intent", "done"]);
    expect(allJournalEntries(root).every((e) => e.runId === res.runId)).toBe(true);
    expect(fs.existsSync(path.join(root, ".import-staging", res.runId))).toBe(false);
  });

  it("重复执行 ⇒ reused 且目标字节/ mtime 不变；新运行独立 journal 记录 reused", () => {
    const root = mkRoot();
    prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    const dest = safeResolve(root, locatorFor(sha(PNG), "png"));
    const mtime = fs.statSync(dest).mtimeMs;
    const res2 = prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    expect(res2.results[0].status).toBe("reused");
    expect(fs.statSync(dest).mtimeMs).toBe(mtime);
    const run2 = allJournalEntries(root).filter((e) => e.runId === res2.runId);
    expect(run2.map((e) => e.op)).toEqual(["reused"]);
  });

  it("同定位不同内容 ⇒ CONTENT_DIFFERS_AT_LOCATOR，既有文件一个字节都不动", () => {
    const root = mkRoot();
    const dest = path.join(root, locatorFor(sha(PNG), "png"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const garbage = Buffer.from("not-my-content");
    fs.writeFileSync(dest, garbage);
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("CONTENT_DIFFERS_AT_LOCATOR"); }
    expect(fs.readFileSync(dest)).toEqual(garbage);
  });

  it("目标被目录占位 ⇒ PATH_UNSAFE 拒绝（不可核验绝不静默通过）", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, locatorFor(sha(PNG), "png")), { recursive: true });
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("PATH_UNSAFE"); }
  });
});

// ===========================================================================
describe("B1-R1 持久化协议：降级如实、真实 I/O 错误拒绝、目录链同步", () => {
  it("目录 fsync 平台不支持（false）⇒ 如实降级：durabilityDegraded=true、done.durable=false", () => {
    const root = mkRoot();
    const res = prepareAssets({ root, assets: [assetFor(PNG, "a.png")], io: { fsyncDir: () => false } });
    expect(res.results[0].status).toBe("linked");
    expect(res.durabilityDegraded).toBe(true);
    expect(res.results[0].durable).toBe(false);
    expect(allJournalEntries(root).find((e) => e.op === "done")?.durable).toBe(false);
  });

  it("目录 fsync 真实错误 EIO ⇒ 拒绝成功（抛出），且本次锁被释放、资产未创建", () => {
    const root = mkRoot();
    let threw: unknown = null;
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")], io: { fsyncDir: () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); } } });
    } catch (e) { threw = e; }
    expect((threw as NodeJS.ErrnoException)?.code).toBe("EIO");
    expect(fs.existsSync(lockPathOf(root))).toBe(false); // 构造失败也释放本次锁
    expect(fs.existsSync(path.join(root, "question-assets"))).toBe(false);
  });

  it("文件 fsync 真实错误 EIO ⇒ journal 构造失败即拒绝，锁被释放", () => {
    const root = mkRoot();
    let threw: unknown = null;
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")], io: { fsyncFile: () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); } } });
    } catch (e) { threw = e; }
    expect((threw as NodeJS.ErrnoException)?.code).toBe("EIO");
    expect(fs.existsSync(lockPathOf(root))).toBe(false);
    expect(fs.existsSync(path.join(root, "question-assets"))).toBe(false);
  });

  it("目录链持久化：新建 question-assets 链每一级都在其父目录上执行了 fsync", () => {
    const root = mkRoot();
    const synced: string[] = [];
    prepareAssets({ root, assets: [assetFor(PNG, "a.png")], io: { fsyncDir: (d) => { synced.push(d); return true; } } });
    const xx = path.join(root, "question-assets", sha(PNG).slice(0, 2));
    expect(synced).toContain(root);
    expect(synced).toContain(path.join(root, "question-assets"));
    expect(synced).toContain(xx); // 最终文件祖先目录同步
  });
});

// ===========================================================================
describe("B1-R1 排他锁：token 归属、死锁拒绝、路径约束", () => {
  it("active 锁拒绝第二个获取者；releaseLock 核验 runId+token，不匹配绝不删除", () => {
    const root = mkRoot();
    const lockPath = lockPathOf(root);
    const a = acquireLock(lockPath, "run-a");
    try {
      acquireLock(lockPath, "run-b");
      expect.unreachable();
    } catch (e) {
      expect(errCode(e)).toBe("LOCK_HELD");
      expect((e as Error).message).toContain("active");
    }
    releaseLock(lockPath, "run-b", "wrong-token"); // token/runId 不符 ⇒ 不删除
    expect(fs.existsSync(lockPath)).toBe(true);
    releaseLock(lockPath, "run-a", a.token);
    expect(fs.existsSync(lockPath)).toBe(false);
    const c = acquireLock(lockPath, "run-c");
    releaseLock(lockPath, "run-c", c.token);
  });

  it("死进程锁对 prepareAssets 仍拒绝（不自动抢占）；恶意 runId 直接 ARG_UNSAFE", () => {
    const root = mkRoot();
    const lockPath = lockPathOf(root);
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, runId: "dead-run", token: "t", startedAt: "2020-01-01T00:00:00.000Z", heartbeatAt: "2020-01-01T00:00:00.000Z" }));
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("LOCK_HELD"); }
    for (const bad of ["../x", "a/b", "..", "", "/abs", "run;rm"]) {
      try { acquireLock(lockPath, bad); expect.unreachable(); } catch (e) { expect(errCode(e)).toBe("ARG_UNSAFE"); }
    }
    expect(fs.existsSync(lockPath)).toBe(true); // 拒绝抢占 ⇒ 锁文件原样保留
  });

  it("锁/journal 路径 symlink 或越出根 ⇒ 拒绝；外部哨兵不变", () => {
    const root = mkRoot();
    const outside = mkRoot();
    const sentinel = path.join(outside, "sentinel.txt");
    fs.writeFileSync(sentinel, "keep");
    fs.symlinkSync(sentinel, path.join(root, ".import.lock"));
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SYMLINK_REFUSED"); }
    fs.unlinkSync(path.join(root, ".import.lock"));
    fs.symlinkSync(outside, path.join(root, ".import-journal"));
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SYMLINK_REFUSED"); }
    try {
      prepareAssets({ root, journalDir: path.join(outside, "jd"), assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("PATH_ESCAPE"); }
    expect(fs.readFileSync(sentinel, "utf8")).toBe("keep"); // 外部哨兵不变
    expect(fs.existsSync(path.join(root, "question-assets"))).toBe(false);
  });

  it("prepareAssets 期间外部持锁 ⇒ 拒绝且零写入", () => {
    const root = mkRoot();
    const lockPath = lockPathOf(root);
    acquireLock(lockPath, "other");
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("LOCK_HELD"); }
    expect(fs.existsSync(path.join(root, "question-assets"))).toBe(false);
    releaseLock(lockPath, "other", "unknown-token"); // 不动他人锁，手动清理
    fs.rmSync(lockPath, { force: true });
  });
});

// ===========================================================================
describe("B1-R1 journal 严格性与恢复：runId+sha+locator 关联、fail-closed", () => {
  it("W1 人工构造：意图+本运行暂存字节相符 ⇒ 补 link 记 done（与真实中断测试区分）", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, ".import-staging", "run-x"), { recursive: true });
    fs.writeFileSync(path.join(root, ".import-staging", "run-x", `${sha(PNG)}.png.tmp`), PNG);
    writeJournal(root, "run-x", [mkEntry("run-x", "intent", sha(PNG), undefined, { srcRel: "a.png" })]);
    const rec = recoverJournal({ root });
    expect(rec.stagedRetried).toEqual([{ runId: "run-x", sha256: sha(PNG), locator: locatorFor(sha(PNG), "png") }]);
    expect(fs.readFileSync(safeResolve(root, locatorFor(sha(PNG), "png")))).toEqual(PNG);
    const done = allJournalEntries(root).find((e) => e.runId === "run-x" && e.op === "done");
    expect(done?.detail).toBe("RECOVERED_STAGED_RETRY");
    expect(done?.durable).toBe(true); // 真实 fsync，不伪造
  });

  it("W2 人工构造：已 link 未记账且字节核验通过 ⇒ 补记 done；字节不符 ⇒ 拒绝", () => {
    const root = mkRoot();
    const dest = safeResolve(root, locatorFor(sha(PNG), "png"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, PNG);
    writeJournal(root, "run-y", [mkEntry("run-y", "intent", sha(PNG))]);
    const rec = recoverJournal({ root });
    expect(rec.completed).toEqual([{ runId: "run-y", sha256: sha(PNG), locator: locatorFor(sha(PNG), "png") }]);
    expect(allJournalEntries(root).find((e) => e.op === "done")?.detail).toBe("RECOVERED_AFTER_LINK_CRASH");
  });

  it("历史 done 不掩盖新 intent：新运行 intent 且文件缺失 ⇒ incomplete（不被旧 done 吞掉）", () => {
    const root = mkRoot();
    fs.mkdirSync(journalDirOf(root), { recursive: true });
    const jdir = journalDirOf(root);
    fs.writeFileSync(path.join(jdir, "run-old.ndjson"), JSON.stringify(mkEntry("run-old", "done", sha(PNG))) + "\n");
    fs.writeFileSync(path.join(jdir, "run-new.ndjson"), JSON.stringify(mkEntry("run-new", "intent", sha(PNG))) + "\n");
    const rec = recoverJournal({ root });
    expect(rec.completed).toEqual([]);
    expect(rec.incomplete).toEqual([{ runId: "run-new", sha256: sha(PNG), locator: locatorFor(sha(PNG), "png") }]);
    // 同 sha 新 intent 且文件在位 ⇒ 正常补记（关联按 runId 独立）
    const dest = safeResolve(root, locatorFor(sha(PNG), "png"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, PNG);
    const rec2 = recoverJournal({ root });
    expect(rec2.completed).toEqual([{ runId: "run-new", sha256: sha(PNG), locator: locatorFor(sha(PNG), "png") }]);
  });

  it("W1 暂存字节不符 ⇒ 不认领先、不删除，报 incomplete", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, ".import-staging", "run-w"), { recursive: true });
    const temp = path.join(root, ".import-staging", "run-w", `${sha(PNG)}.png.tmp`);
    fs.writeFileSync(temp, Buffer.from("wrong-bytes"));
    writeJournal(root, "run-w", [mkEntry("run-w", "intent", sha(PNG))]);
    const rec = recoverJournal({ root });
    expect(rec.incomplete).toHaveLength(1);
    expect(fs.readFileSync(temp, "utf8")).toBe("wrong-bytes"); // 不删他人字节
  });

  it("残缺/不可解析/合 JSON 但不合 schema/locator 未由 SHA 推导 ⇒ 一律 JOURNAL_CORRUPT fail-closed", () => {
    const cases: { name: string; lines: string[] }[] = [
      { name: "裸垃圾行", lines: ["{{{not json"] },
      { name: "未知键", lines: [JSON.stringify({ ...mkEntry("run-a", "done", sha(PNG)), evil: 1 })] },
      { name: "locator 与 SHA 不一致", lines: [JSON.stringify(mkEntry("run-a", "intent", sha(PNG), locatorFor(sha(PDF), "pdf")))] },
      { name: "runId 与文件名不符", lines: [JSON.stringify(mkEntry("other-run", "intent", sha(PNG)))] },
      { name: "intent 缺 sha", lines: [JSON.stringify({ ts: new Date().toISOString(), runId: "run-a", op: "intent" })] },
    ];
    for (const c of cases) {
      const root = mkRoot();
      fs.mkdirSync(journalDirOf(root), { recursive: true });
      fs.writeFileSync(path.join(journalDirOf(root), "run-a.ndjson"), c.lines.join("\n") + "\n");
      try {
        recoverJournal({ root });
        expect.unreachable();
      } catch (e) { expect(errCode(e)).toBe("JOURNAL_CORRUPT"); }
    }
  });

  it("journal 文件不可读 ⇒ JOURNAL_UNREADABLE（与不存在/残缺区分）；不存在 ⇒ 空审计", () => {
    const root = mkRoot();
    fs.mkdirSync(journalDirOf(root), { recursive: true });
    const jf = path.join(journalDirOf(root), "run-u.ndjson");
    fs.writeFileSync(jf, JSON.stringify(mkEntry("run-u", "intent", sha(PNG))) + "\n");
    fs.chmodSync(jf, 0o000);
    try {
      expect(auditJournals(journalDirOf(root)).unreadableFiles).toHaveLength(1);
      try {
        recoverJournal({ root });
        expect.unreachable();
      } catch (e) { expect(errCode(e)).toBe("JOURNAL_UNREADABLE"); }
    } finally {
      fs.chmodSync(jf, 0o600);
    }
    const emptyRoot = mkRoot();
    const audit = auditJournals(journalDirOf(emptyRoot)); // 不存在 ≠ 错误
    expect(audit.entries).toEqual([]);
    expect(audit.corruptFiles).toEqual([]);
    expect(audit.unreadableFiles).toEqual([]);
  });

  it("恢复必须持协作锁：外部 active 锁 ⇒ LOCK_HELD", () => {
    const root = mkRoot();
    writeJournal(root, "run-l", [mkEntry("run-l", "intent", sha(PNG))]);
    const held = acquireLock(lockPathOf(root), "holder");
    try {
      expect(() => recoverJournal({ root })).toThrow(/LOCK_HELD|排他锁/);
    } finally {
      releaseLock(lockPathOf(root), "holder", held.token);
    }
  });
});

// ===========================================================================
describe("B1-R1 真实子进程：SIGKILL 中断窗口与确定性竞争", () => {
  it("真实中断（link 前 SIGKILL）⇒ 锁为死锁被恢复流程回收并如实报告；W1 补链成功", async () => {
    const root = mkRoot();
    const r = await runChild(root, "kill", "kill");
    expect(r.signal).toBe("SIGKILL"); // 真实进程被杀，非人工构造状态
    expect(fs.existsSync(safeResolve(root, locatorFor(sha(PNG), "png")))).toBe(false); // 中断发生在 link 前
    const rec = recoverJournal({ root });
    expect(rec.staleLockReclaimed).toBe(true); // 死锁回收如实报告
    expect(rec.stagedRetried).toHaveLength(1);
    expect(rec.stagedRetried[0].sha256).toBe(sha(PNG));
    expect(fs.readFileSync(safeResolve(root, locatorFor(sha(PNG), "png")))).toEqual(PNG);
    const detail = allJournalEntries(root).find((e) => e.op === "done")?.detail;
    expect(detail).toBe("RECOVERED_STAGED_RETRY");
    expect(fs.existsSync(lockPathOf(root))).toBe(false); // 恢复流程释放自己的锁
  }, 30_000);

  it("确定性竞争：A 在 link 前被屏障挂起，B 完整落盘后 A 恢复 ⇒ 恰一次 linked + 恰一次 EEXIST 复核收敛", async () => {
    const root = mkRoot();
    const barrier = path.join(root, "barrier");
    const pa = runChild(root, "a", "barrier", barrier);
    // 等 A 写下 intent（说明已过暂存与读回校验，正停在 link 前窗口）
    await waitFor(() => allJournalEntries(root).some((e) => e.op === "intent"), "A 的 intent");
    const rb = await runChild(root, "b", "plain");
    expect(rb.payload.ok).toBe(true);
    expect(rb.payload.statuses).toEqual(["linked"]); // B 先完成 ⇒ 唯一 linked
    fs.writeFileSync(barrier, "go"); // 放行 A
    const ra = await pa;
    expect(ra.payload.ok).toBe(true);
    expect(ra.payload.statuses).toEqual(["contention_reused"]); // A 遇 EEXIST ⇒ 复核收敛
    const entries = allJournalEntries(root);
    expect(entries.filter((e) => e.op === "done" && e.sha256 === sha(PNG))).toHaveLength(1);
    expect(entries.filter((e) => e.op === "reused" && e.sha256 === sha(PNG))).toHaveLength(1);
    expect(entries.find((e) => e.op === "reused")?.detail).toBe("EEXIST_CONTENTION");
    expect(fs.readFileSync(safeResolve(root, locatorFor(sha(PNG), "png")))).toEqual(PNG); // 最终文件唯一且字节正确
    const staging = path.join(root, ".import-staging");
    const strays = fs.existsSync(staging)
      ? fs.readdirSync(staging).flatMap((d) => fs.readdirSync(path.join(staging, d))).filter((f) => f.endsWith(".tmp"))
      : [];
    expect(strays).toEqual([]);
  }, 60_000);
});

// ===========================================================================
describe("B1-R1 未记账清单与清理边界", () => {
  it("未记账内容寻址文件 ⇒ 待核查候选；记账后收敛；非规范命名/symlink ⇒ suspicious 且不穿透", () => {
    const root = mkRoot();
    const outside = mkRoot();
    const linkSha = sha(PNG); // 以 PNG 的 SHA 命名一个指向根外的 symlink（非普通文件 ⇒ suspicious）
    const other = mkPng("synthetic-png-body-B");
    const otherSha = sha(other);
    const dir = path.join(root, "question-assets", otherSha.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${otherSha}.png`), other);
    fs.writeFileSync(path.join(dir, "random-notes.txt"), "x");
    fs.symlinkSync(outside, path.join(dir, `${linkSha}.png`));
    const rep = listUnrecordedFiles(root);
    expect(rep.unrecorded).toContain(`question-assets/${otherSha.slice(0, 2)}/${otherSha}.png`);
    expect(rep.suspicious.some((s) => s.endsWith("random-notes.txt"))).toBe(true);
    expect(rep.suspicious.some((s) => s.endsWith(`${linkSha}.png`))).toBe(true); // symlink ⇒ suspicious，不 stat 穿透
    expect(fs.readdirSync(outside)).toEqual([]); // 未穿透读外部
    prepareAssets({ root, assets: [assetFor(other, "c.png")] });
    const rep2 = listUnrecordedFiles(root);
    expect(rep2.unrecorded.some((u) => u.includes(otherSha))).toBe(false); // 记账后收敛
    expect(rep2.unrecorded.some((u) => u.includes(linkSha))).toBe(false); // symlink 不计入 unrecorded
  });

  it("大小写别名归一：大写 hex 文件名与已记账 SHA 不重复计数", () => {
    const root = mkRoot();
    const dir = path.join(root, "question-assets", sha(PNG).slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${sha(PNG).toUpperCase()}.png`), PNG);
    writeJournal(root, "run-c", [mkEntry("run-c", "done", sha(PNG))]);
    const rep = listUnrecordedFiles(root);
    expect(rep.unrecorded).toEqual([]); // 大小写别名不重复报
  });

  it("journal 残缺不阻断只读清单，但计入 suspicious 归因", () => {
    const root = mkRoot();
    prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    const jf = path.join(journalDirOf(root), fs.readdirSync(journalDirOf(root))[0]);
    fs.appendFileSync(jf, "{{{corrupt\n");
    const rep = listUnrecordedFiles(root);
    expect(rep.unrecorded).toEqual([]);
    expect(rep.suspicious.some((s) => s.startsWith("journal-audit:"))).toBe(true);
  });

  it("cleanupStaging：恶意 runId 一律 ARG_UNSAFE；symlink 拒绝；仅删本运行命名空间，最终文件与外部哨兵不变", () => {
    const root = mkRoot();
    const outside = mkRoot();
    const sentinel = path.join(outside, "sentinel");
    fs.writeFileSync(sentinel, "keep");
    const res = prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    for (const bad of ["../x", "a/b", "..", "", "/abs", "."]) {
      try { cleanupStaging(root, bad); expect.unreachable(); } catch (e) { expect(errCode(e)).toBe("ARG_UNSAFE"); }
    }
    const stagingDir = path.join(root, ".import-staging", res.runId);
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(path.join(stagingDir, `${sha(PNG)}.png.tmp`), PNG);
    const foreignDir = path.join(root, ".import-staging", "other-run");
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(path.join(foreignDir, "keep.tmp"), "keep");
    cleanupStaging(root, res.runId);
    expect(fs.existsSync(stagingDir)).toBe(false);
    expect(fs.existsSync(path.join(foreignDir, "keep.tmp"))).toBe(true);
    expect(fs.readFileSync(safeResolve(root, res.results[0].locator))).toEqual(PNG); // 共享最终文件无恙
    expect(fs.readFileSync(sentinel, "utf8")).toBe("keep");
    // symlink 暂存目录 ⇒ 拒绝
    fs.symlinkSync(outside, path.join(root, ".import-staging", "link-run"));
    try {
      cleanupStaging(root, "link-run");
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SYMLINK_REFUSED"); }
    expect(fs.readdirSync(outside)).toEqual(["sentinel"]); // 未删外部内容
  });
});

// ===========================================================================
describe("B1-R1 路径边界", () => {
  it("safeResolve：穿越 ⇒ PATH_ESCAPE；symlink 组件 ⇒ SYMLINK_REFUSED", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, "question-assets"), { recursive: true });
    for (const bad of ["../escape.png", "question-assets/../../escape.png"]) {
      try { safeResolve(root, bad); expect.unreachable(); } catch (e) { expect(errCode(e)).toBe("PATH_ESCAPE"); }
    }
    const outside = mkRoot();
    fs.symlinkSync(outside, path.join(root, "linkdir"));
    try {
      safeResolve(root, `linkdir/${sha(PNG)}.png`);
      expect.unreachable();
    } catch (e) { expect(errCode(e)).toBe("SYMLINK_REFUSED"); }
  });

  it("自定义 journalDir 位于根内 ⇒ 正常工作", () => {
    const root = mkRoot();
    const jd = path.join(root, "custom-jd");
    const res = prepareAssets({ root, journalDir: jd, assets: [assetFor(PNG, "a.png")] });
    expect(res.results[0].status).toBe("linked");
    expect(fs.readdirSync(jd)).toEqual([`${res.runId}.ndjson`]);
    expect(listUnrecordedFiles(root, jd).unrecorded).toEqual([]);
  });
});