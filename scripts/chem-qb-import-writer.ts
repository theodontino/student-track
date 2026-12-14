/**
 * scripts/chem-qb-import-writer.ts —— QB-02B/B1 资产准备协议（零 DB 写）。
 *
 * 设计依据：Issue theodontino/chem-qb#1 的 [PLAN] QB-02B-R3（PLAN PASS）与 B1 验收条款。
 * 职责边界（B1）：
 * - 仅文件资产协议：从经校验的同一字节缓冲区准备原件/图片，内容寻址落盘；
 * - 绝不连接/创建任何数据库，不 import prisma / 现有资产服务 / student-media-storage；
 * - 不接 CLI；schema/core/现有资产服务零改动。B2 才联通 source 事务。
 *
 * 核心保证：
 * - no-clobber：同 SHA 目标已存在 ⇒ 实读字节复核后复用；内容不同 ⇒ 拒绝，绝不覆盖/删除；
 * - 原子创建：暂存（wx+0600+fsync+读回校验）→ fs.link 到最终位置；EEXIST ⇒ 复核复用；
 * - journal 顺序固定：意图(flush) → link → 完成记录(flush)；link 后对父目录 fsync；
 *   目录 fsync 不被平台支持时如实降级为 best-effort 并在 journal 记录 durabilityDegraded，
 *   不宣称断电耐久保证；
 * - 排他锁：含 PID/心跳；无论 active 还是 stale 一律拒绝启动并报告（stale 不自动抢占，
 *   由人工/USER 裁决）；锁仅约束共享此锁的协作参与者，不宣称全局并发安全；
 * - 孤儿候选只列清单（最终引用核查留 B2），绝不自动回收；清理仅限本运行命名空间的暂存文件，
 *   绝不把共享最终文件当临时文件删除。
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ASSET_SUBDIR = "question-assets";
const MAX_ASSET_BYTES = 100 * 1024 * 1024; // 与现有 question-asset-storage 一致
const STAGING_SUBDIR = ".import-staging";
const DEFAULT_STALE_MS = 10 * 60 * 1000;

export class WriterError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WriterError";
    this.code = code;
  }
}

export interface AssetInput {
  /** 经上游校验读取的同一字节缓冲区（B1 由调用方提供；B2 起来自冻结快照） */
  bytes: Uint8Array;
  /** 期望 SHA-256（与计划比对；不符 ⇒ 拒绝） */
  expectedSha256: string;
  /** 来源相对路径（仅记录追溯；必须为相对路径，拒绝绝对/穿越） */
  expectedRelPath: string;
  /** 允许的扩展名集合由魔数核验决定，此处仅作记录 */
  kind?: string;
}

export type AssetStatus = "linked" | "reused" | "contention_reused";

export interface AssetResult {
  sha256: string;
  locator: string; // 内容寻址 relativeLocator（与 ST question-assets 约定一致）
  status: AssetStatus;
  durable: boolean; // 目录 fsync 是否成功（false = best-effort 降级）
}

export interface JournalEntry {
  ts: string;
  runId: string;
  op: "intent" | "done" | "reused" | "abort" | "note";
  sha256?: string;
  locator?: string;
  srcRel?: string;
  durable?: boolean;
  detail?: string;
}

interface LockInfo {
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  runId: string;
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** 魔数类型核验：返回核验通过的扩展名；不匹配允许类型 ⇒ 拒绝。 */
export function verifyMagicType(bytes: Uint8Array): "pdf" | "docx" | "png" | "jpg" | "webp" | null {
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length >= 12 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "docx"; // zip 容器（docx）
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  return null;
}

/** 严格校验单个输入：相对路径、大小、SHA、魔数类型；全部通过才允许落盘。 */
export function validateAssetInput(a: AssetInput): { sha256: string; ext: string; locator: string } {
  const rel = String(a.expectedRelPath ?? "").replace(/\\/g, "/");
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:\//.test(rel) || rel.split("/").includes("..")) {
    throw new WriterError("SRC_PATH_UNTRUSTED", `来源路径不可信: ${String(a.expectedRelPath).slice(0, 120)}`);
  }
  if (!a.bytes || a.bytes.byteLength < 1 || a.bytes.byteLength > MAX_ASSET_BYTES) {
    throw new WriterError("SIZE_OUT_OF_BOUNDS", `资产大小越界: ${rel}`);
  }
  const sha = createHash("sha256").update(a.bytes).digest("hex");
  if (!/^[0-9a-f]{64}$/.test(String(a.expectedSha256)) || sha !== a.expectedSha256) {
    throw new WriterError("SHA_MISMATCH", `实读字节与计划 SHA 不符: ${rel}`);
  }
  const ext = verifyMagicType(a.bytes);
  if (!ext) throw new WriterError("TYPE_UNVERIFIED", `魔数类型不在允许清单: ${rel}`);
  return { sha256: sha, ext, locator: `${ASSET_SUBDIR}/${sha.slice(0, 2)}/${sha}.${ext}` };
}

/** 内容寻址定位（与 ST question-assets/xx/<sha>.<ext> 约定一致）；根边界+符号链接拒绝。 */
export function safeResolve(root: string, locator: string): string {
  const realRoot = fs.realpathSync(path.resolve(root));
  const dest = path.resolve(realRoot, ...locator.split("/"));
  const rel = path.relative(realRoot, dest);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new WriterError("PATH_ESCAPE", `定位越出资产根: ${locator}`);
  }
  // 已存在的每一层组件拒绝符号链接（含最终文件）
  let probe = realRoot;
  for (const seg of rel.split(path.sep)) {
    probe = path.join(probe, seg);
    const st = fs.lstatSync(probe, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `路径含符号链接: ${locator}`);
  }
  return dest;
}

// ---------------------------------------------------------------------------
// 排他锁（仅约束共享此锁的协作参与者；-wal/-journal 存在与否不据此判断静默）
// ---------------------------------------------------------------------------

export function acquireLock(lockPath: string, runId: string, opts: { staleMs?: number } = {}): void {
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const info: LockInfo = { pid: process.pid, startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), runId };
  try {
    fs.writeFileSync(lockPath, JSON.stringify(info), { flag: "wx", mode: 0o600 });
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  // 锁已存在：无论 active 还是 stale 一律拒绝启动并报告，不自动抢占（R3 条款）
  let raw = "";
  try {
    raw = fs.readFileSync(lockPath, "utf8");
  } catch { /* 竞态删除：仍按拒绝处理（fail-closed） */ }
  let parsed: LockInfo | null = null;
  try { parsed = JSON.parse(raw) as LockInfo; } catch { /* 残缺锁同样拒绝 */ }
  let state = "unparsable";
  if (parsed && typeof parsed.pid === "number") {
    const alive = (() => { try { process.kill(parsed!.pid, 0); return true; } catch { return false; } })();
    const fresh = Date.now() - Date.parse(parsed.heartbeatAt || "1970") < staleMs;
    state = alive && fresh ? "active" : "stale";
  }
  throw new WriterError("LOCK_HELD",
    `排他锁被占用（${state}），拒绝启动；stale 锁不自动抢占，须人工/USER 裁决: ${lockPath}`);
}

export function releaseLock(lockPath: string): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as LockInfo;
    if (parsed.pid === process.pid) fs.unlinkSync(lockPath); // 只释放自己的锁
  } catch { /* 已不存在或不可读：无需释放 */ }
}

// ---------------------------------------------------------------------------
// Journal（意图先于 link；完成记录在文件+目录持久化后；残缺 ⇒ 恢复 fail-closed）
// ---------------------------------------------------------------------------

function fsyncFile(fd: number): void {
  try { fs.fsyncSync(fd); } catch { /* 平台不支持文件 fsync：由目录/完成记录兜底，journal 注明 */ }
}

/** 目录 fsync；平台不支持时如实返回 false（best-effort 降级，不宣称断电保证）。 */
export function fsyncDirBestEffort(dir: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

export class Journal {
  private fd: number;
  readonly path: string;
  constructor(filePath: string, private readonly runId: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    this.path = filePath;
    this.fd = fs.openSync(filePath, "a");
  }
  append(op: JournalEntry["op"], fields: Partial<JournalEntry> = {}): void {
    const entry: JournalEntry = { ts: new Date().toISOString(), runId: this.runId, op, ...fields };
    fs.writeSync(this.fd, `${JSON.stringify(entry)}\n`);
    fsyncFile(this.fd);
  }
  close(): void {
    try { fs.closeSync(this.fd); } catch { /* ignore */ }
  }
}

export interface JournalRead {
  entries: JournalEntry[];
  corruptLines: number;
}

export function readJournal(journalPath: string): JournalRead {
  const entries: JournalEntry[] = [];
  let corruptLines = 0;
  let raw = "";
  try { raw = fs.readFileSync(journalPath, "utf8"); } catch { return { entries, corruptLines }; }
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line) as JournalEntry); } catch { corruptLines += 1; }
  }
  return { entries, corruptLines };
}

// ---------------------------------------------------------------------------
// 资产准备（no-clobber + link 原子创建 + 固定 journal 顺序）
// ---------------------------------------------------------------------------

export interface PrepareAssetsOptions {
  /** 资产根目录（B1 测试为合成目录；B2 接入 ST media root） */
  root: string;
  /** 排他锁路径；null = 不加锁（仅测试单进程顺序场景） */
  lockPath?: string | null;
  /** journal 路径；null = 默认 <root>/.import-journal.ndjson */
  journalPath?: string | null;
  assets: AssetInput[];
  /** 测试注入口：目录 fsync 实现（默认 best-effort 真实现） */
  fsyncDirImpl?: (dir: string) => boolean;
}

export interface PrepareAssetsResult {
  runId: string;
  results: AssetResult[];
  orphans: string[]; // 只列清单，不回收（最终引用核查留 B2）
  durabilityDegraded: boolean;
}

function verifyDestBytes(dest: string, sha: string): "match" | "differ" | "missing" {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(dest); } catch { return "missing"; }
  return createHash("sha256").update(bytes).digest("hex") === sha ? "match" : "differ";
}

export function prepareAssets(opts: PrepareAssetsOptions): PrepareAssetsResult {
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const root = path.resolve(opts.root);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const lockPath = opts.lockPath === undefined ? path.join(root, ".import.lock") : opts.lockPath;
  const journalPath = opts.journalPath ?? path.join(root, ".import-journal.ndjson");
  const fsyncDir = opts.fsyncDirImpl ?? fsyncDirBestEffort;

  if (lockPath) acquireLock(lockPath, runId);
  const journal = new Journal(journalPath, runId);
  const results: AssetResult[] = [];
  let durabilityDegraded = false;
  try {
    for (const asset of opts.assets) {
      const { sha256, ext, locator } = validateAssetInput(asset);
      const dest = safeResolve(root, locator);
      // 1) 已存在：实读复核；相同⇒复用，不同⇒拒绝（绝不覆盖）
      const existing = verifyDestBytes(dest, sha256);
      if (existing === "differ") {
        journal.append("abort", { sha256, locator, srcRel: asset.expectedRelPath, detail: "CONTENT_DIFFERS_AT_LOCATOR" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `内容寻址位置已有不同内容，拒绝覆盖: ${locator}`);
      }
      if (existing === "match") {
        const durable = fsyncDir(path.dirname(dest));
        durabilityDegraded = durabilityDegraded || !durable;
        journal.append("reused", { sha256, locator, srcRel: asset.expectedRelPath, durable });
        results.push({ sha256, locator, status: "reused", durable });
        continue;
      }
      // 2) 意图先持久化（link 之前）
      journal.append("intent", { sha256, locator, srcRel: asset.expectedRelPath });
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const stagingDir = path.join(root, STAGING_SUBDIR, runId);
      fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
      const tempPath = path.join(stagingDir, `${sha256}.${ext}.tmp`);
      const fd = fs.openSync(tempPath, "wx", 0o600); // 本运行命名空间独占
      try {
        fs.writeSync(fd, asset.bytes);
        fsyncFile(fd);
      } finally {
        fs.closeSync(fd);
      }
      // 读回校验（落盘字节 = 计划字节）
      const readBack = verifyDestBytes(tempPath, sha256);
      if (readBack !== "match") {
        journal.append("abort", { sha256, locator, detail: "STAGING_READBACK_MISMATCH" });
        throw new WriterError("STAGING_READBACK_MISMATCH", `暂存读回校验失败: ${locator}`);
      }
      // 3) link 原子创建；EEXIST ⇒ 复核复用（并发写入者收敛于同一字节）
      let linked = false;
      try {
        fs.linkSync(tempPath, dest);
        linked = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      const afterState = verifyDestBytes(dest, sha256);
      if (afterState !== "match") { // differ 或不可读（如被目录占位）⇒ 一律拒绝，绝不覆盖
        journal.append("abort", { sha256, locator, detail: `CONTENT_UNVERIFIED_AFTER_LINK_RACE:${afterState}` });
        try { fs.unlinkSync(tempPath); } catch { /* 竞态已清 */ }
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `并发创建后内容无法核验，拒绝: ${locator}`);
      }
      // 4) 完成记录在文件+目录持久化之后
      const durable = fsyncDir(path.dirname(dest));
      durabilityDegraded = durabilityDegraded || !durable;
      journal.append(linked ? "done" : "reused", { sha256, locator, srcRel: asset.expectedRelPath, durable, detail: linked ? undefined : "EEXIST_CONTENTION" });
      // 5) 只清理本运行命名空间的暂存文件，绝不触碰共享最终文件
      try { fs.unlinkSync(tempPath); } catch { /* 竞态已清 */ }
      results.push({ sha256, locator, status: linked ? "linked" : "contention_reused", durable });
    }
    // 成功路径收尾：清掉本运行的空暂存目录（中断运行留下的暂存文件不动，供 W1 恢复）
    try { fs.rmdirSync(path.join(root, STAGING_SUBDIR, runId)); } catch { /* 非空或不存在 */ }
    return { runId, results, orphans: listOrphanCandidates(root, journalPath), durabilityDegraded };
  } catch (e) {
    journal.append("abort", { detail: (e as Error).message?.slice(0, 200) });
    throw e;
  } finally {
    journal.close();
    if (lockPath) releaseLock(lockPath);
  }
}

// ---------------------------------------------------------------------------
// 恢复与孤儿清单（W1/W2；只列清单不回收，删除需无引用正面证明 + USER 逐次批准）
// ---------------------------------------------------------------------------

/** journal 残缺（不可解析行）⇒ 恢复操作 fail-closed；仅清单查询可继续。 */
function requireCleanJournal(journalPath: string): JournalRead {
  const read = readJournal(journalPath);
  if (read.corruptLines > 0) {
    throw new WriterError("JOURNAL_CORRUPT", `journal 含 ${read.corruptLines} 行不可解析记录，恢复操作拒绝执行（fail-closed）: ${journalPath}`);
  }
  return read;
}

export interface RecoveryResult {
  completed: string[]; // 意图无完成记录但目标已就位/暂存可补链 ⇒ 已补记 done
  stagedRetried: string[]; // 暂存在且 SHA 相符 ⇒ 补 link 后记 done
  incomplete: string[]; // 意图无完成、目标与暂存均缺失 ⇒ 需上游重新提供字节（重试）
  orphans: string[];
}

export function recoverJournal(opts: { root: string; journalPath?: string }): RecoveryResult {
  const root = path.resolve(opts.root);
  const journalPath = opts.journalPath ?? path.join(root, ".import-journal.ndjson");
  const { entries } = requireCleanJournal(journalPath);
  const journal = new Journal(journalPath, `recover-${Date.now()}`);
  const out: RecoveryResult = { completed: [], stagedRetried: [], incomplete: [], orphans: [] };
  try {
    const doneShas = new Set(entries.filter((e) => e.op === "done" || e.op === "reused").map((e) => e.sha256));
    const intents = entries.filter((e) => e.op === "intent" && e.sha256 && e.locator);
    for (const intent of intents) {
      const sha = intent.sha256!;
      if (doneShas.has(sha)) continue;
      const dest = safeResolve(root, intent.locator!);
      const state = verifyDestBytes(dest, sha);
      if (state === "match") { // W2：link 与完成记录之间崩溃 ⇒ 幂等补记
        journal.append("done", { sha256: sha, locator: intent.locator, durable: true, detail: "RECOVERED_AFTER_LINK_CRASH" });
        doneShas.add(sha);
        out.completed.push(sha);
        continue;
      }
      if (state === "differ") {
        journal.append("abort", { sha256: sha, locator: intent.locator, detail: "RECOVERY_CONTENT_DIFFERS" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `恢复发现不同内容，拒绝: ${intent.locator}`);
      }
      // W1：找本运行命名空间暂存；SHA 相符 ⇒ 补 link（重试）
      const stagingRoot = path.join(root, STAGING_SUBDIR);
      let tempFound: string | null = null;
      if (fs.existsSync(stagingRoot)) {
        for (const runDir of fs.readdirSync(stagingRoot)) {
          for (const f of fs.readdirSync(path.join(stagingRoot, runDir))) {
            if (!f.startsWith(`${sha}.`)) continue; // 暂存命名：`<sha>.<ext>.tmp`
            const cand = path.join(stagingRoot, runDir, f);
            if (verifyDestBytes(cand, sha) === "match") { tempFound = cand; break; }
          }
          if (tempFound) break;
        }
      }
      if (tempFound) {
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        try {
          fs.linkSync(tempFound, dest);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST" || verifyDestBytes(dest, sha) !== "match") throw e;
        }
        journal.append("done", { sha256: sha, locator: intent.locator, durable: true, detail: "RECOVERED_STAGED_RETRY" });
        doneShas.add(sha);
        out.stagedRetried.push(sha);
      } else {
        out.incomplete.push(sha); // 需上游重新提供经校验字节（B2 冻结快照重放）
      }
    }
    out.orphans = listOrphanCandidates(root, journalPath);
    return out;
  } finally {
    journal.close();
  }
}

/** 孤儿候选：内容寻址目录下存在、但 journal 无 done/reused 记录的文件。只列清单。 */
export function listOrphanCandidates(root: string, journalPath?: string): string[] {
  const realRoot = path.resolve(root);
  const jp = journalPath ?? path.join(realRoot, ".import-journal.ndjson");
  const { entries } = readJournal(jp);
  const recorded = new Set(entries.filter((e) => e.op === "done" || e.op === "reused").map((e) => e.sha256));
  const orphans: string[] = [];
  const base = path.join(realRoot, ASSET_SUBDIR);
  if (!fs.existsSync(base)) return orphans;
  for (const dir of fs.readdirSync(base)) {
    const dirPath = path.join(base, dir);
    if (!fs.statSync(dirPath).isDirectory()) continue;
    for (const f of fs.readdirSync(dirPath)) {
      const m = /^([0-9a-f]{64})\.[A-Za-z0-9]+$/.exec(f);
      if (!m) { orphans.push(`${ASSET_SUBDIR}/${dir}/${f}`); continue; } // 非内容寻址命名 ⇒ 可疑，列清单
      if (!recorded.has(m[1])) orphans.push(`${ASSET_SUBDIR}/${dir}/${f}`);
    }
  }
  return orphans.sort();
}

/** 中止清理：只删本运行命名空间暂存文件；绝不触碰共享最终文件。 */
export function cleanupStaging(root: string, runId: string): void {
  const dir = path.join(path.resolve(root), STAGING_SUBDIR, runId);
  fs.rmSync(dir, { recursive: true, force: true }); // 仅 <root>/.import-staging/<runId>
}