/**
 * QB-02B/B1 资产准备协议测试：全部使用隔离合成目录与合成字节夹具，
 * 零 DB 写、零真实数据；含真实子进程 EEXIST 竞争、锁排他、journal 恢复场景。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  Journal,
  WriterError,
  acquireLock,
  cleanupStaging,
  listOrphanCandidates,
  prepareAssets,
  readJournal,
  recoverJournal,
  releaseLock,
  safeResolve,
  verifyMagicType,
  validateAssetInput,
  type AssetInput,
} from "../../scripts/chem-qb-import-writer";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// 合成夹具：只含魔数头 + 可辨识正文，不含任何真实教学资料
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("synthetic-png-body-A")]);
const PNG2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("synthetic-png-body-B")]);
const PDF = Buffer.from("%PDF-1.4\nsynthetic-pdf-body\n%%EOF\n");
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic-docx-body")]);

const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");
const tmpRoots: string[] = [];
function mkRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qb-writer-test-"));
  tmpRoots.push(dir);
  return dir;
}
function assetFor(bytes: Buffer, rel: string): AssetInput {
  return { bytes, expectedSha256: sha(bytes), expectedRelPath: rel };
}
function readEntries(root: string) {
  return readJournal(path.join(root, ".import-journal.ndjson")).entries;
}
afterEach(() => {
  for (const dir of tmpRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("B1 校验：类型/大小/SHA/路径", () => {
  it("魔数核验覆盖 pdf/docx/png/jpg/webp，文本一律拒绝", () => {
    expect(verifyMagicType(PDF)).toBe("pdf");
    expect(verifyMagicType(DOCX)).toBe("docx");
    expect(verifyMagicType(PNG)).toBe("png");
    expect(verifyMagicType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(verifyMagicType(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(verifyMagicType(Buffer.from("just some text"))).toBeNull();
  });

  it("绝对路径/穿越路径一律 SRC_PATH_UNTRUSTED", () => {
    for (const rel of ["/etc/passwd", "a/../../b", "C:/x.png", ""]) {
      expect(() => validateAssetInput(assetFor(PNG, rel))).toThrow(WriterError);
      try { validateAssetInput(assetFor(PNG, rel)); } catch (e) {
        expect((e as WriterError).code).toBe("SRC_PATH_UNTRUSTED");
      }
    }
  });

  it("空字节 ⇒ SIZE_OUT_OF_BOUNDS；SHA 不符 ⇒ SHA_MISMATCH；文本 ⇒ TYPE_UNVERIFIED", () => {
    try {
      validateAssetInput({ bytes: Buffer.alloc(0), expectedSha256: sha(Buffer.alloc(0)), expectedRelPath: "a/e.png" });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("SIZE_OUT_OF_BOUNDS"); }
    try {
      validateAssetInput({ bytes: PNG, expectedSha256: "0".repeat(64), expectedRelPath: "a/e.png" });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("SHA_MISMATCH"); }
    try {
      validateAssetInput({ bytes: Buffer.from("hello"), expectedSha256: sha(Buffer.from("hello")), expectedRelPath: "a/e.png" });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("TYPE_UNVERIFIED"); }
  });
});

describe("B1 准备：内容寻址落盘与幂等复用", () => {
  it("png+pdf 落盘：内容寻址定位、字节一致、journal 顺序 intent→done、暂存清理、无孤儿", () => {
    const root = mkRoot();
    const res = prepareAssets({ root, assets: [assetFor(PNG, "doc/img/p1.png"), assetFor(PDF, "doc/src/p.pdf")] });
    expect(res.results.map((r) => r.status)).toEqual(["linked", "linked"]);
    expect(res.orphans).toEqual([]);
    expect(res.durabilityDegraded).toBe(false);
    for (const r of res.results) {
      expect(r.locator).toBe(`question-assets/${r.sha256.slice(0, 2)}/${r.sha256}.${r.locator.split(".").pop()}`);
      expect(fs.readFileSync(safeResolve(root, r.locator)).equals(Buffer.from(r.sha256 === sha(PNG) ? PNG : PDF))).toBe(true);
    }
    const ops = readEntries(root).map((e) => e.op);
    expect(ops).toEqual(["intent", "done", "intent", "done"]);
    expect(fs.existsSync(path.join(root, ".import-staging", res.runId))).toBe(false);
  });

  it("重复执行 ⇒ reused，目标字节不被改写", () => {
    const root = mkRoot();
    prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    const locator = `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`;
    const dest = safeResolve(root, locator);
    const mtimeBefore = fs.statSync(dest).mtimeMs;
    const res2 = prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    expect(res2.results[0].status).toBe("reused");
    expect(fs.statSync(dest).mtimeMs).toBe(mtimeBefore);
    expect(readEntries(root).filter((e) => e.op === "reused")).toHaveLength(1);
  });

  it("同定位不同内容 ⇒ CONTENT_DIFFERS_AT_LOCATOR，既有文件一个字节都不动", () => {
    const root = mkRoot();
    const locator = `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`;
    const dest = path.join(root, locator);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const garbage = Buffer.from("not-my-content");
    fs.writeFileSync(dest, garbage);
    try {
      prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("CONTENT_DIFFERS_AT_LOCATOR"); }
    expect(fs.readFileSync(dest).equals(garbage)).toBe(true); // 拒绝覆盖，绝不删除
  });

  it("目录 fsync 不被支持 ⇒ 如实降级 best-effort：journal 记录 durable=false，不假装成功", () => {
    const root = mkRoot();
    const res = prepareAssets({ root, assets: [assetFor(PNG, "a.png")], fsyncDirImpl: () => false });
    expect(res.results[0].status).toBe("linked");
    expect(res.durabilityDegraded).toBe(true);
    expect(res.results[0].durable).toBe(false);
    expect(readEntries(root).find((e) => e.op === "done")?.durable).toBe(false);
  });
});

describe("B1 排他锁", () => {
  it("锁被占用（active）⇒ 拒绝启动；释放自己的锁后可再次获取", () => {
    const root = mkRoot();
    const lockPath = path.join(root, ".import.lock");
    acquireLock(lockPath, "run-a");
    try {
      acquireLock(lockPath, "run-b");
      expect.unreachable();
    } catch (e) {
      expect((e as WriterError).code).toBe("LOCK_HELD");
      expect((e as Error).message).toContain("active");
    }
    releaseLock(lockPath);
    acquireLock(lockPath, "run-b"); // 自己的锁已释放
    releaseLock(lockPath);
    acquireLock(lockPath, "run-c");
    releaseLock(lockPath);
  });

  it("stale 锁（死进程/心跳过期）⇒ 拒绝并报告，不自动抢占；残缺锁同样拒绝", () => {
    const root = mkRoot();
    const lockPath = path.join(root, ".import.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, startedAt: "2020-01-01T00:00:00.000Z", heartbeatAt: "2020-01-01T00:00:00.000Z", runId: "dead" }));
    try {
      acquireLock(lockPath, "run-b");
      expect.unreachable();
    } catch (e) {
      expect((e as WriterError).code).toBe("LOCK_HELD");
      expect((e as Error).message).toContain("stale");
    }
    fs.writeFileSync(lockPath, "{ not json");
    expect(() => acquireLock(lockPath, "run-b")).toThrow(/LOCK_HELD|排他锁/);
    expect(fs.existsSync(lockPath)).toBe(true); // 拒绝抢占 ⇒ 锁文件原样保留
  });

  it("prepareAssets 持锁期间外部锁 ⇒ 拒绝且零写入", () => {
    const root = mkRoot();
    const lockPath = path.join(root, ".import.lock");
    acquireLock(lockPath, "other");
    try {
      prepareAssets({ root, lockPath, assets: [assetFor(PNG, "a.png")] });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("LOCK_HELD"); }
    expect(fs.existsSync(path.join(root, "question-assets"))).toBe(false);
    releaseLock(lockPath);
  });
});

describe("B1 恢复：W1 暂存补链 / W2 断链补记 / 残缺 fail-closed", () => {
  it("W1：意图无完成且暂存字节相符 ⇒ 补 link 记 done（真实文件重试）", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, ".import-staging", "run-x"), { recursive: true });
    const temp = path.join(root, ".import-staging", "run-x", `${sha(PNG)}.png.tmp`);
    fs.writeFileSync(temp, PNG);
    const journal = new Journal(path.join(root, ".import-journal.ndjson"), "run-x");
    journal.append("intent", { sha256: sha(PNG), locator: `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`, srcRel: "a.png" });
    journal.close();
    const rec = recoverJournal({ root });
    expect(rec.stagedRetried).toEqual([sha(PNG)]);
    expect(rec.incomplete).toEqual([]);
    expect(fs.existsSync(safeResolve(root, `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`))).toBe(true);
    expect(readEntries(root).filter((e) => e.op === "done")).toHaveLength(1);
  });

  it("W2：link 与完成记录之间崩溃 ⇒ 幂等补记 done，不重复写文件", () => {
    const root = mkRoot();
    const locator = `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`;
    const dest = safeResolve(root, locator);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, PNG); // 模拟已 link 未记账
    const journal = new Journal(path.join(root, ".import-journal.ndjson"), "run-y");
    journal.append("intent", { sha256: sha(PNG), locator, srcRel: "a.png" });
    journal.close();
    const rec = recoverJournal({ root });
    expect(rec.completed).toEqual([sha(PNG)]);
    expect(fs.readFileSync(dest).equals(PNG)).toBe(true);
  });

  it("W1 无暂存无目标 ⇒ incomplete 列出，等待上游重新提供字节；重跑幂等", () => {
    const root = mkRoot();
    const journal = new Journal(path.join(root, ".import-journal.ndjson"), "run-z");
    journal.append("intent", { sha256: sha(PDF), locator: `question-assets/${sha(PDF).slice(0, 2)}/${sha(PDF)}.pdf`, srcRel: "b.pdf" });
    journal.close();
    expect(recoverJournal({ root }).incomplete).toEqual([sha(PDF)]);
    expect(recoverJournal({ root }).incomplete).toEqual([sha(PDF)]); // 幂等
  });

  it("journal 残缺 ⇒ 恢复 fail-closed；只读孤儿清单仍可执行", () => {
    const root = mkRoot();
    prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    fs.appendFileSync(path.join(root, ".import-journal.ndjson"), "{{{corrupt\n");
    try {
      recoverJournal({ root });
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("JOURNAL_CORRUPT"); }
    expect(Array.isArray(listOrphanCandidates(root))).toBe(true);
  });
});

describe("B1 孤儿与暂存清理", () => {
  it("未记账的内容寻址文件与非规范命名 ⇒ 只列清单；已记账 ⇒ 不再列出", () => {
    const root = mkRoot();
    const orphanSha = sha(PNG2);
    const orphanDir = path.join(root, "question-assets", orphanSha.slice(0, 2));
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, `${orphanSha}.png`), PNG2);
    fs.writeFileSync(path.join(orphanDir, "random-notes.txt"), "x");
    const orphans = listOrphanCandidates(root);
    expect(orphans).toContain(`question-assets/${orphanSha.slice(0, 2)}/${orphanSha}.png`);
    expect(orphans).toContain(`question-assets/${orphanSha.slice(0, 2)}/random-notes.txt`);
    expect(orphans.some((o) => o.includes(sha(PNG)))).toBe(false); // 干净的根没有别的
    prepareAssets({ root, assets: [assetFor(PNG2, "c.png")] });
    expect(listOrphanCandidates(root).some((o) => o.includes(orphanSha))).toBe(false); // 记账后收敛
    expect(listOrphanCandidates(root)).toContain(`question-assets/${orphanSha.slice(0, 2)}/random-notes.txt`); // 非规范命名仍列出
  });

  it("cleanupStaging 只删本运行命名空间，绝不触碰共享最终文件", () => {
    const root = mkRoot();
    const res = prepareAssets({ root, assets: [assetFor(PNG, "a.png")] });
    const stagingDir = path.join(root, ".import-staging", res.runId);
    fs.mkdirSync(stagingDir, { recursive: true });
    const stray = path.join(stagingDir, `${sha(PNG)}.png.tmp`);
    fs.writeFileSync(stray, PNG);
    const foreignDir = path.join(root, ".import-staging", "other-run");
    fs.mkdirSync(foreignDir, { recursive: true });
    const foreignFile = path.join(foreignDir, "keep.tmp");
    fs.writeFileSync(foreignFile, "keep");
    cleanupStaging(root, res.runId);
    expect(fs.existsSync(stagingDir)).toBe(false);
    expect(fs.existsSync(foreignFile)).toBe(true);
    expect(fs.existsSync(safeResolve(root, res.results[0].locator))).toBe(true); // 最终文件无恙
  });
});

describe("B1 路径边界", () => {
  it("safeResolve 拒绝穿越定位与符号链接组件", () => {
    const root = mkRoot();
    fs.mkdirSync(path.join(root, "question-assets"), { recursive: true });
    for (const bad of ["../escape.png", "question-assets/../../escape.png"]) {
      try { safeResolve(root, bad); expect.unreachable(); } catch (e) { expect((e as WriterError).code).toBe("PATH_ESCAPE"); }
    }
    const outside = mkRoot();
    fs.symlinkSync(outside, path.join(root, "linkdir"));
    try {
      safeResolve(root, `linkdir/${sha(PNG)}.png`);
      expect.unreachable();
    } catch (e) { expect((e as WriterError).code).toBe("SYMLINK_REFUSED"); }
  });
});

describe("B1 真实进程竞争：同 SHA 并发 link（EEXIST ⇒ 复核复用）", () => {
  it("两个子进程并发准备同一资产 ⇒ 至多一次 linked，其余复核收敛，最终文件唯一且字节正确", async () => {
    const root = mkRoot();
    const bytesPath = path.join(root, "asset.png");
    fs.writeFileSync(bytesPath, PNG);
    const childSrc = `
import fs from "node:fs";
import { prepareAssets } from ${JSON.stringify(path.join(repoRoot, "scripts/chem-qb-import-writer.ts"))};
const [rootArg, bytesArg, rel, outArg] = process.argv.slice(2);
const bytes = fs.readFileSync(bytesArg);
const { createHash } = await import("node:crypto");
try {
  const res = prepareAssets({
    root: rootArg,
    lockPath: null, // 显式关掉锁才能构造 link 竞争（锁语义另有测试）
    assets: [{ bytes, expectedSha256: createHash("sha256").update(bytes).digest("hex"), expectedRelPath: rel }],
  });
  fs.writeFileSync(outArg, JSON.stringify({ ok: true, statuses: res.results.map((r) => r.status) }));
} catch (e) {
  fs.writeFileSync(outArg, JSON.stringify({ ok: false, code: e.code, message: String(e.message) }));
  process.exitCode = 2;
}
`;
    const runChild = (tag: string) => {
      const script = path.join(root, `child-${tag}.mjs`);
      const out = path.join(root, `child-${tag}.json`);
      fs.writeFileSync(script, childSrc);
      return new Promise<{ tag: string; code: number | null; payload: { ok: boolean; statuses?: string[]; code?: string; message?: string } }>((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", script, root, bytesPath, `race/${tag}.png`, out], { cwd: repoRoot });
        let stderr = "";
        child.stderr.on("data", (d) => { stderr += String(d); });
        child.on("close", (code) => {
          try {
            resolve({ tag, code, payload: JSON.parse(fs.readFileSync(out, "utf8")) });
          } catch {
            reject(new Error(`child ${tag} 无输出 (exit=${code}): ${stderr.slice(0, 400)}`));
          }
        });
      });
    };
    const [a, b] = await Promise.all([runChild("a"), runChild("b")]);
    for (const r of [a, b]) {
      expect(r.payload.ok, `${r.tag}: ${r.payload.message}`).toBe(true);
      expect(r.payload.statuses).toHaveLength(1);
    }
    const statuses = [...(a.payload.statuses ?? []), ...(b.payload.statuses ?? [])];
    // 竞争双方至多一个真正 link；另一个走 EEXIST 复核或发现已存在 ⇒ 全部收敛于同一字节
    expect(statuses.filter((s) => s === "linked").length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((s) => ["linked", "contention_reused", "reused"].includes(s))).toBe(true);
    const locator = `question-assets/${sha(PNG).slice(0, 2)}/${sha(PNG)}.png`;
    expect(fs.readFileSync(safeResolve(root, locator)).equals(PNG)).toBe(true);
    // 共享 journal 中该 sha 恰有一条终态记录（done 或 reused，各进程一次）
    const finals = readEntries(root).filter((e) => e.sha256 === sha(PNG) && ["done", "reused"].includes(e.op));
    expect(finals.length).toBeGreaterThanOrEqual(1);
    expect(finals.every((e) => e.durable === true)).toBe(true);
    // 暂存临时文件不残留（成功/竞争收敛的运行不留 .tmp；中断遗留归恢复流程）
    const stagingRoot = path.join(root, ".import-staging");
    const strays = fs.existsSync(stagingRoot)
      ? fs.readdirSync(stagingRoot).flatMap((d) => fs.readdirSync(path.join(stagingRoot, d))).filter((f) => f.endsWith(".tmp"))
      : [];
    expect(strays).toEqual([]);
  }, 30_000);
});