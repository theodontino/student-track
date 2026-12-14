/**
 * scripts/chem-qb-import-writer.ts —— QB-02B/B1 资产准备协议（零 DB 写）。
 *
 * 设计依据：Issue theodontino/chem-qb#1 的 [PLAN] QB-02B-R3（PLAN PASS）、
 * B1 验收条款与 [REVIEW] QB-02B-B1 REVISE（P1-1 路径/清理、P1-2 journal/恢复、
 * P1-3 耐久性、P1/P2-4 类型与证据）之修复要求。
 *
 * 职责边界（B1）：仅文件资产协议；绝不连接/创建数据库，不 import prisma/现有资产服务；
 * 不接 CLI；schema/core/现有资产服务零改动。
 *
 * 核心保证（B1-R1）：
 * - 可信根约束：所有读写路径（资产、journal、lock、暂存）统一解析到真实根内，
 *   拒绝穿越、符号链接组件与非普通文件；调用方自定义 journalDir/lockPath 不得越出根；
 * - no-clobber：同 SHA 目标已存在 ⇒ 实读复核后复用；不同/不可核验 ⇒ 拒绝，绝不覆盖删除；
 * - 原子创建：暂存（wx+0600+fsync+读回校验）→ fs.link；EEXIST ⇒ 复核收敛；
 * - 持久化协议：意图记录成功 flush 后才 link；新建目录链逐级持久化；最终文件祖先目录与
 *   journal 按序同步；平台明确不支持 fsync 才允许标记降级（durable=false），真实 I/O
 *   错误（EIO/ENOSPC 等）一律拒绝成功，绝不伪造 durable=true；
 * - journal：每运行独占新建（wx+0600），ndjson，严格记录 schema（op/runId/sha/locator
 *   推导一致性），区分不存在/不可读/残缺；恢复 fail-closed；
 * - 恢复：必须持协作锁；locator 从 SHA+类型重新推导校验；按 runId+sha+locator 关联
 *   意图与完成（历史 done 不掩盖新 intent）；完成记录同样实读核验字节，不把缺失报为完成；
 *   仅扫描本运行命名空间暂存且不跟随符号链接；确证死锁（持有进程不存在）可被恢复流程
 *   回收并如实报告；活锁/心跳过期锁一律拒绝；
 * - 类型核验为签名级（魔数+最低结构，拒绝截断/明显错误类型）；未做完整格式解析，
 *   签名级通过不构成 B2 可写许可，B2 入库前须另行完整核验；
 * - 未记账清单只列「未记账文件/待核查候选」，不据此宣称无孤儿（journal done ≠ DB 引用，
 *   最终核查留 B2 查库）；绝不自动回收；清理仅限本运行命名空间暂存。
 *
 * 已知限制（如实承认）：锁与路径校验只约束合作参与者；不合作进程可并发改路径/删文件，
 * 本协议不宣称对该情形安全。
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ASSET_SUBDIR = "question-assets";
const STAGING_SUBDIR = ".import-staging";
const JOURNAL_SUBDIR = ".import-journal";
const LOCK_BASENAME = ".import.lock";
const MAX_ASSET_BYTES = 100 * 1024 * 1024; // 与现有 question-asset-storage 一致
const DEFAULT_STALE_MS = 10 * 60 * 1000;
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const LOCATOR_RE = /^question-assets\/([0-9a-f]{2})\/([0-9a-f]{64})\.(pdf|docx|png|jpg|webp)$/;
// 平台明确不支持 fsync 的错误码 ⇒ 允许降级；其余（EIO/ENOSPC 等）⇒ 拒绝成功
const FSYNC_UNSUPPORTED_CODES = new Set(["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM"]);

export class WriterError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WriterError";
    this.code = code;
  }
}

export interface AssetInput {
  /** 经上游校验读取的同一字节缓冲区（B1 由调用方提供；B2 来自冻结快照） */
  bytes: Uint8Array;
  /** 期望 SHA-256（与计划比对；不符 ⇒ 拒绝） */
  expectedSha256: string;
  /** 来源相对路径（仅记录追溯；必须为相对路径，拒绝绝对/穿越） */
  expectedRelPath: string;
  kind?: string;
}

export type AssetStatus = "linked" | "reused" | "contention_reused";

export interface AssetResult {
  sha256: string;
  locator: string;
  status: AssetStatus;
  durable: boolean; // 目录 fsync 是否真实成功（false = 平台不支持降级，如实记录）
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
  runId: string;
  token: string;
  startedAt: string;
  heartbeatAt: string;
}

/** 故障注入（仅合成测试）：返回 false = 平台不支持（降级）；throw = 真实失败（拒绝成功）。 */
export interface IoFaultInjection {
  fsyncDir?: (dir: string) => boolean;
  fsyncFile?: (fd: number, filePath: string) => boolean;
}

export interface PrepareHooks {
  /** link 前回调（暂存已持久化并读回校验）：测试用于构造真实进程中断/确定性竞争窗口 */
  beforeLink?: (ctx: { tempPath: string; sha256: string; locator: string }) => void;
}

// ---------------------------------------------------------------------------
// 类型核验（签名级：魔数 + 最低结构；拒绝截断与明显错误类型。完整格式解析留后续，
// 签名级通过不构成 B2 可写许可。）
// ---------------------------------------------------------------------------

function hasBytes(b: Uint8Array, offset: number, sig: number[]): boolean {
  if (offset < 0 || offset + sig.length > b.length) return false;
  return sig.every((v, i) => b[offset + i] === v);
}

function containsAscii(b: Uint8Array, text: string, from = 0, to?: number): boolean {
  const hay = Buffer.from(b.subarray(from, to ?? b.length));
  return hay.indexOf(Buffer.from(text, "latin1")) !== -1;
}

/** 签名级类型核验；返回扩展名或 null（明确错误/截断 ⇒ null ⇒ 拒绝）。 */
export function verifyMagicType(bytes: Uint8Array): "pdf" | "docx" | "png" | "jpg" | "webp" | null {
  if (bytes.length < 4) return null;
  // PNG：8 字节签名 + IHDR 块 + 结尾 IEND（截断图无 IEND ⇒ 拒绝）
  if (hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    && hasBytes(bytes, 12, [0x49, 0x44, 0x52]) // IHDR
    && hasBytes(bytes, bytes.length - 12, [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])) return "png";
  // JPEG：FFD8FF 起始 + 末尾 FFD9（截断无 EOI ⇒ 拒绝）
  if (hasBytes(bytes, 0, [0xff, 0xd8, 0xff]) && hasBytes(bytes, bytes.length - 2, [0xff, 0xd9])) return "jpg";
  // PDF：%PDF- 头 + 尾部 1KB 内 %%EOF
  if (hasBytes(bytes, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])
    && containsAscii(bytes, "%%EOF", Math.max(0, bytes.length - 1024))) return "pdf";
  // DOCX（ZIP 容器）：本地文件头 + EOCD 中央目录结尾 + 必需 word/document.xml 条目
  if (hasBytes(bytes, 0, [0x50, 0x4b, 0x03, 0x04])
    && containsAscii(bytes, "PK\x05\x06")
    && containsAscii(bytes, "word/document.xml")) return "docx";
  // WEBP：RIFF<长度4B@4>WEBP，声明长度（RIFF 块体大小）不得超过文件剩余
  if (hasBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && hasBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50]) && bytes.length >= 12) {
    const declared = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16)) + (bytes[7] << 24);
    if (declared >= 0 && declared + 8 <= bytes.length) return "webp";
  }
  return null;
}

export function locatorFor(sha256: string, ext: string): string {
  return `${ASSET_SUBDIR}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
}

/** 严格校验单个输入：相对路径、大小、SHA、签名级类型；全部通过才允许落盘。 */
export function validateAssetInput(a: AssetInput): { sha256: string; ext: string; locator: string } {
  const rel = String(a.expectedRelPath ?? "").replace(/\\/g, "/");
  if (!rel || rel.startsWith("/") || /^[A-Za-z]:\//.test(rel) || rel.split("/").includes("..")) {
    throw new WriterError("SRC_PATH_UNTRUSTED", `来源路径不可信: ${rel.slice(0, 120)}`);
  }
  if (!a.bytes || a.bytes.byteLength < 1 || a.bytes.byteLength > MAX_ASSET_BYTES) {
    throw new WriterError("SIZE_OUT_OF_BOUNDS", `资产大小越界: ${rel}`);
  }
  const sha = createHash("sha256").update(a.bytes).digest("hex");
  if (!SHA_RE.test(String(a.expectedSha256)) || sha !== a.expectedSha256) {
    throw new WriterError("SHA_MISMATCH", `实读字节与计划 SHA 不符: ${rel}`);
  }
  const ext = verifyMagicType(a.bytes);
  if (!ext) throw new WriterError("TYPE_UNVERIFIED", `签名级类型核验未通过（截断/未知类型拒绝）: ${rel}`);
  return { sha256: sha, ext, locator: locatorFor(sha, ext) };
}

// ---------------------------------------------------------------------------
// 可信根与路径约束
// ---------------------------------------------------------------------------

function requireSingleSegment(name: string, what: string): string {
  if (typeof name !== "string" || !RUN_ID_RE.test(name)) {
    throw new WriterError("ARG_UNSAFE", `${what} 非法（须为单段安全名）: ${String(name).slice(0, 80)}`);
  }
  return name;
}

function assertInsideRoot(realRoot: string, target: string, what: string): void {
  const rel = path.relative(realRoot, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new WriterError("PATH_ESCAPE", `${what} 越出可信根: ${target}`);
  }
}

function rejectSymlinkAncestors(from: string, downTo: string): void {
  // 自 from 向下至 downTo 的每个已存在组件拒绝符号链接
  let probe = from;
  const rel = path.relative(from, downTo);
  if (!rel) return;
  for (const seg of rel.split(path.sep)) {
    probe = path.join(probe, seg);
    const st = fs.lstatSync(probe, { throwIfNoEntry: false });
    if (!st) return; // 尚未存在的尾部组件无链接风险
    if (st.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `路径含符号链接: ${downTo}`);
  }
}

/** 内容寻址定位解析：根边界 + 符号链接拒绝 + 目标存在时必须为普通文件。 */
export function safeResolve(root: string, locator: string): string {
  if (typeof locator !== "string" || locator.includes("..")) throw new WriterError("PATH_ESCAPE", `定位非法: ${String(locator).slice(0, 120)}`);
  const realRoot = fs.realpathSync(path.resolve(root));
  const dest = path.resolve(realRoot, ...locator.split("/"));
  assertInsideRoot(realRoot, dest, "定位");
  rejectSymlinkAncestors(realRoot, dest);
  const st = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new WriterError("PATH_UNSAFE", `目标存在但非普通文件（目录/链接占位拒绝）: ${locator}`);
  return dest;
}

/** 自定义路径（journalDir/lockPath）必须落在可信根内且不含符号链接；lock 允许普通文件，目录项不允许。 */
function resolveInsideRoot(rootReal: string, p: string | undefined, fallbackName: string, what: string, allowFile = false): string {
  const target = p === undefined || p === null ? path.join(rootReal, fallbackName) : path.resolve(p);
  assertInsideRoot(rootReal, target, what);
  rejectSymlinkAncestors(rootReal, target);
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (st && (allowFile ? !st.isFile() : !st.isDirectory())) {
    throw new WriterError("PATH_UNSAFE", `${what} 已存在但类型不符: ${target}`);
  }
  return target;
}

// ---------------------------------------------------------------------------
// 持久化原语：平台不支持 ⇒ 降级；真实 I/O 错误 ⇒ 抛出（拒绝成功）
// ---------------------------------------------------------------------------

interface DurabilityCtx { degraded: boolean }

function syncErrorIsUnsupported(e: unknown): boolean {
  return FSYNC_UNSUPPORTED_CODES.has((e as NodeJS.ErrnoException)?.code ?? "");
}

function defaultFsyncDir(dir: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
    return true;
  } catch (e) {
    if (syncErrorIsUnsupported(e)) return false;
    throw e; // EIO/ENOSPC 等真实错误 ⇒ 拒绝成功
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function syncFdWith(fd: number, filePath: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): boolean {
  try {
    const ok = injection?.fsyncFile ? injection.fsyncFile(fd, filePath) : (fs.fsyncSync(fd), true);
    if (!ok) ctx.degraded = true;
    return ok;
  } catch (e) {
    if (syncErrorIsUnsupported(e)) { ctx.degraded = true; return false; }
    throw e;
  }
}

function fsyncDirWith(dir: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): boolean {
  try {
    const ok = injection?.fsyncDir ? injection.fsyncDir(dir) : defaultFsyncDir(dir);
    if (!ok) ctx.degraded = true;
    return ok;
  } catch (e) {
    if (syncErrorIsUnsupported(e)) { ctx.degraded = true; return false; }
    throw e;
  }
}

/** 逐级创建缺失目录并持久化每一级在父目录中的新条目（目录链 durability）。 */
function mkdirTracked(dir: string, rootReal: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): void {
  assertInsideRoot(rootReal, dir, "目录");
  const rel = path.relative(rootReal, dir);
  if (!rel) return;
  let probe = rootReal;
  for (const seg of rel.split(path.sep)) {
    probe = path.join(probe, seg);
    const st = fs.lstatSync(probe, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `目录链含符号链接: ${probe}`);
    if (!st) {
      try {
        fs.mkdirSync(probe, { mode: 0o700 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; // 并发合作者已建 ⇒ 继续
      }
      fsyncDirWith(path.dirname(probe), injection, ctx); // 持久化本级在父目录中的条目
    }
  }
}

// ---------------------------------------------------------------------------
// 排他锁（PID+runId+token；只释放自己的锁；死锁回收仅限恢复流程且如实报告）
// ---------------------------------------------------------------------------

export function acquireLock(lockPath: string, runId: string, opts: { staleMs?: number; reclaimIfDead?: boolean } = {}): { token: string; reclaimed: boolean } {
  requireSingleSegment(runId, "runId");
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const token = randomUUID();
  const info: LockInfo = { pid: process.pid, runId, token, startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() };
  try {
    fs.writeFileSync(lockPath, JSON.stringify(info), { flag: "wx", mode: 0o600 });
    return { token, reclaimed: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  let raw = "";
  try { raw = fs.readFileSync(lockPath, "utf8"); } catch { /* 竞态删除：仍拒绝（fail-closed） */ }
  let parsed: LockInfo | null = null;
  try { parsed = JSON.parse(raw) as LockInfo; } catch { /* 残缺锁同样拒绝 */ }
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let state = "unparsable";
  if (parsed && typeof parsed.pid === "number" && typeof parsed.token === "string") {
    const alive = pidAlive(parsed.pid);
    const fresh = Date.now() - Date.parse(parsed.heartbeatAt || "1970") < staleMs;
    state = alive && fresh ? "active" : alive ? "heartbeat-stale" : "dead";
    // 仅当持有进程确证死亡（pid 不存在）且调用方为恢复流程时允许回收；其余一律拒绝
    if (opts.reclaimIfDead && state === "dead") {
      try {
        fs.unlinkSync(lockPath);
        fs.writeFileSync(lockPath, JSON.stringify(info), { flag: "wx", mode: 0o600 });
        return { token, reclaimed: true };
      } catch { /* 回收竞态：落回拒绝 */ }
    }
  }
  throw new WriterError("LOCK_HELD",
    `排他锁被占用（${state}），拒绝启动；不自动抢占活锁/心跳过期锁，死锁回收仅限恢复流程: ${lockPath}`);
}

/** 释放锁：核验 runId+token+pid（而非仅 PID），不匹配绝不删除。 */
export function releaseLock(lockPath: string, runId: string, token: string): void {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as LockInfo;
    if (parsed.runId === runId && parsed.token === token && parsed.pid === process.pid) fs.unlinkSync(lockPath);
  } catch { /* 已不存在或不可读：无需释放 */ }
}

// ---------------------------------------------------------------------------
// Journal：每运行独占新建（wx+0600），严格 schema，区分不存在/不可读/残缺
// ---------------------------------------------------------------------------

class RunJournal {
  private fd: number;
  readonly filePath: string;
  constructor(
    readonly runId: string,
    filePath: string,
    private readonly injection: IoFaultInjection | undefined,
    private readonly ctx: DurabilityCtx,
  ) {
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, "wx", 0o600); // 独占新建，绝不覆盖既有 journal
    syncFdWith(this.fd, filePath, injection, ctx);
  }
  append(op: JournalEntry["op"], fields: Partial<JournalEntry> = {}): void {
    const entry: JournalEntry = { ts: new Date().toISOString(), runId: this.runId, op, ...fields };
    const issue = entrySchemaIssue(entry);
    if (issue) throw new WriterError("JOURNAL_SCHEMA", `内部 journal 记录不合 schema: ${issue}`);
    fs.writeSync(this.fd, `${JSON.stringify(entry)}\n`);
    syncFdWith(this.fd, this.filePath, this.injection, this.ctx); // 意图必须先成功 flush
  }
  close(): void {
    try { fs.closeSync(this.fd); } catch { /* ignore */ }
  }
}

const ENTRY_ALLOWED_KEYS = new Set(["ts", "runId", "op", "sha256", "locator", "srcRel", "durable", "detail"]);
const ENTRY_OPS = new Set(["intent", "done", "reused", "abort", "note"]);

/** 严格记录 schema 校验；返回问题描述或 null。locator 必须与 sha+类型推导一致。 */
export function entrySchemaIssue(e: unknown, expectRunId?: string): string | null {
  if (!e || typeof e !== "object" || Array.isArray(e)) return "not-object";
  const o = e as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!ENTRY_ALLOWED_KEYS.has(k)) return `unknown-key:${k}`;
  if (typeof o.op !== "string" || !ENTRY_OPS.has(o.op)) return "bad-op";
  if (typeof o.runId !== "string" || !RUN_ID_RE.test(o.runId)) return "bad-runId";
  if (typeof o.ts !== "string" || Number.isNaN(Date.parse(o.ts))) return "bad-ts";
  if (expectRunId !== undefined && o.runId !== expectRunId) return "runId-mismatch";
  if (o.sha256 !== undefined && (typeof o.sha256 !== "string" || !SHA_RE.test(o.sha256))) return "bad-sha";
  if (o.locator !== undefined) {
    if (typeof o.locator !== "string") return "bad-locator";
    const m = LOCATOR_RE.exec(o.locator);
    if (!m || (o.sha256 !== undefined && (m[2] !== o.sha256 || m[1] !== o.sha256.slice(0, 2)))) return "locator-not-derived";
  }
  if (o.durable !== undefined && typeof o.durable !== "boolean") return "bad-durable";
  if (o.srcRel !== undefined && typeof o.srcRel !== "string") return "bad-srcRel";
  if (o.detail !== undefined && typeof o.detail !== "string") return "bad-detail";
  if (o.op === "intent" || o.op === "done" || o.op === "reused") {
    if (typeof o.sha256 !== "string" || !SHA_RE.test(o.sha256)) return "missing-sha";
    if (typeof o.locator !== "string" || !LOCATOR_RE.test(o.locator)) return "missing-locator";
  }
  return null;
}

export interface JournalAudit {
  entries: JournalEntry[]; // 仅合法记录
  corruptFiles: { file: string; lines: number }[];
  unreadableFiles: { file: string; error: string }[];
  suspiciousFiles: string[]; // 文件名不合 runId 规范
}

/** 读取 journalDir 下全部运行 journal：不存在⇒空；不可读/残缺分别归因，不互相吞掉。 */
export function auditJournals(journalDir: string): JournalAudit {
  const audit: JournalAudit = { entries: [], corruptFiles: [], unreadableFiles: [], suspiciousFiles: [] };
  let names: string[] = [];
  try { names = fs.readdirSync(journalDir); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return audit; // 不存在 ≠ 错误
    audit.unreadableFiles.push({ file: journalDir, error: String((e as Error).message) });
    return audit;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".ndjson")) { audit.suspiciousFiles.push(name); continue; }
    const runId = name.slice(0, -".ndjson".length);
    if (!RUN_ID_RE.test(runId)) { audit.suspiciousFiles.push(name); continue; }
    const file = path.join(journalDir, name);
    let raw: string;
    try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
      audit.unreadableFiles.push({ file, error: String((e as Error).message) });
      continue;
    }
    let corrupt = 0;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { corrupt += 1; continue; }
      if (entrySchemaIssue(parsed, runId)) { corrupt += 1; continue; }
      audit.entries.push(parsed as JournalEntry);
    }
    if (corrupt > 0) audit.corruptFiles.push({ file, lines: corrupt });
  }
  return audit;
}

function requireCleanJournals(audit: JournalAudit): void {
  if (audit.corruptFiles.length > 0) {
    throw new WriterError("JOURNAL_CORRUPT", `journal 含不可解析/不合 schema 记录（${audit.corruptFiles.length} 个文件），恢复拒绝执行（fail-closed）`);
  }
  if (audit.unreadableFiles.length > 0) {
    throw new WriterError("JOURNAL_UNREADABLE", `journal 不可读（${audit.unreadableFiles.length} 个），无法核验，恢复拒绝执行（fail-closed）`);
  }
}

// ---------------------------------------------------------------------------
// 资产准备
// ---------------------------------------------------------------------------

export interface PrepareAssetsOptions {
  root: string;
  /** 锁路径；必须位于根内；null = 不加锁（仅合成测试构造竞争窗口） */
  lockPath?: string | null;
  /** journal 目录；必须位于根内；默认 <root>/.import-journal */
  journalDir?: string | null;
  assets: AssetInput[];
  io?: IoFaultInjection;
  hooks?: PrepareHooks;
}

export interface PrepareAssetsResult {
  runId: string;
  results: AssetResult[];
  unrecorded: UnrecordedReport; // 未记账文件/待核查候选（≠ 孤儿证明；DB 引用核查留 B2）
  durabilityDegraded: boolean;
}

function verifyDestBytes(dest: string, sha: string): "match" | "differ" | "missing" {
  let bytes: Buffer;
  try { bytes = fs.readFileSync(dest); } catch { return "missing"; }
  return createHash("sha256").update(bytes).digest("hex") === sha ? "match" : "differ";
}

export function prepareAssets(opts: PrepareAssetsOptions): PrepareAssetsResult {
  const root = path.resolve(String(opts.root ?? ""));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const rootReal = fs.realpathSync(root);
  // root 本身由调用方给定（测试为合成目录）；以下所有派生路径强制约束在 rootReal 内。
  const lockPath = opts.lockPath === null ? null : resolveInsideRoot(rootReal, opts.lockPath ?? undefined, LOCK_BASENAME, "锁路径", true);
  const journalDir = resolveInsideRoot(rootReal, opts.journalDir ?? undefined, JOURNAL_SUBDIR, "journal 目录");
  const io = opts.io;
  const ctx: DurabilityCtx = { degraded: false };
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;

  let lockToken = "";
  if (lockPath) lockToken = acquireLock(lockPath, runId).token;
  let journal: RunJournal | null = null;
  const results: AssetResult[] = [];
  try {
    // journal 构造失败（如目录被普通文件占位）也要走 finally 释放本次锁
    mkdirTracked(journalDir, rootReal, io, ctx);
    journal = new RunJournal(runId, path.join(journalDir, `${runId}.ndjson`), io, ctx);
    const stagingRunDir = path.join(rootReal, STAGING_SUBDIR, runId);
    for (const asset of opts.assets) {
      const { sha256, ext, locator } = validateAssetInput(asset);
      const dest = safeResolve(rootReal, locator);
      const existing = verifyDestBytes(dest, sha256);
      if (existing === "differ") {
        journal.append("abort", { sha256, locator, srcRel: asset.expectedRelPath, detail: "CONTENT_DIFFERS_AT_LOCATOR" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `内容寻址位置已有不同内容，拒绝覆盖: ${locator}`);
      }
      if (existing === "match") { // 复用：真实同步并如实反馈耐久
        const durable = fsyncDirWith(path.dirname(dest), io, ctx);
        journal.append("reused", { sha256, locator, srcRel: asset.expectedRelPath, durable });
        results.push({ sha256, locator, status: "reused", durable });
        continue;
      }
      journal.append("intent", { sha256, locator, srcRel: asset.expectedRelPath }); // 意图先成功 flush
      mkdirTracked(path.dirname(dest), rootReal, io, ctx); // 目录链逐级持久化
      mkdirTracked(stagingRunDir, rootReal, io, ctx);
      const tempPath = path.join(stagingRunDir, `${sha256}.${ext}.tmp`);
      const fd = fs.openSync(tempPath, "wx", 0o600); // 本运行命名空间独占
      try {
        fs.writeSync(fd, asset.bytes);
        syncFdWith(fd, tempPath, io, ctx); // 真实 I/O 错误 ⇒ 抛出拒绝；不支持 ⇒ 降级记录
      } finally {
        fs.closeSync(fd);
      }
      if (verifyDestBytes(tempPath, sha256) !== "match") {
        journal.append("abort", { sha256, locator, detail: "STAGING_READBACK_MISMATCH" });
        throw new WriterError("STAGING_READBACK_MISMATCH", `暂存读回校验失败: ${locator}`);
      }
      opts.hooks?.beforeLink?.({ tempPath, sha256, locator }); // 测试中断/竞争窗口
      let linked = false;
      try {
        fs.linkSync(tempPath, dest);
        linked = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      if (verifyDestBytes(dest, sha256) !== "match") { // differ/不可核验一律拒绝
        journal.append("abort", { sha256, locator, detail: "CONTENT_UNVERIFIED_AFTER_LINK_RACE" });
        try { fs.unlinkSync(tempPath); } catch { /* 竞态已清 */ }
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `并发创建后内容无法核验，拒绝: ${locator}`);
      }
      const durable = fsyncDirWith(path.dirname(dest), io, ctx);
      journal.append(linked ? "done" : "reused", {
        sha256, locator, srcRel: asset.expectedRelPath, durable,
        detail: linked ? undefined : "EEXIST_CONTENTION",
      });
      try { fs.unlinkSync(tempPath); } catch { /* 竞态已清 */ }
      results.push({ sha256, locator, status: linked ? "linked" : "contention_reused", durable });
    }
    try { fs.rmdirSync(path.join(rootReal, STAGING_SUBDIR, runId)); } catch { /* 非空或不存在 */ }
    return {
      runId,
      results,
      unrecorded: listUnrecordedFiles(rootReal, journalDir),
      durabilityDegraded: ctx.degraded,
    };
  } catch (e) {
    try { journal?.append("abort", { detail: (e as Error).message?.slice(0, 200) }); } catch { /* journal 已不可写 */ }
    throw e;
  } finally {
    journal?.close();
    if (lockPath && lockToken) releaseLock(lockPath, runId, lockToken); // 构造失败也释放本次锁
  }
}

// ---------------------------------------------------------------------------
// 未记账清单（只列「未记账文件/待核查候选」；journal done ≠ DB 引用，不据此宣称无孤儿）
// ---------------------------------------------------------------------------

export interface UnrecordedReport {
  unrecorded: string[]; // 内容寻址命名但无任何终态记录 ⇒ 待核查候选
  suspicious: string[]; // 非规范命名/符号链接/非普通文件/journal 异常 ⇒ 待核查候选
}

export function listUnrecordedFiles(root: string, journalDir?: string): UnrecordedReport {
  const rootReal = fs.realpathSync(path.resolve(root));
  const jd = journalDir ?? path.join(rootReal, JOURNAL_SUBDIR);
  const audit = auditJournals(jd); // 只读：残缺/不可读不阻断清单，但计入 suspicious 归因
  const recorded = new Set(
    audit.entries.filter((e) => e.op === "done" || e.op === "reused").map((e) => e.sha256!.toLowerCase()),
  );
  const report: UnrecordedReport = { unrecorded: [], suspicious: audit.suspiciousFiles.map((f) => `journal:${f}`) };
  if (audit.corruptFiles.length > 0 || audit.unreadableFiles.length > 0) {
    report.suspicious.push(`journal-audit:corrupt=${audit.corruptFiles.length},unreadable=${audit.unreadableFiles.length}`);
  }
  const base = path.join(rootReal, ASSET_SUBDIR);
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(base); } catch { return report; }
  for (const dir of dirs) {
    const dirPath = path.join(base, dir);
    const dst = fs.lstatSync(dirPath, { throwIfNoEntry: false });
    if (!dst) continue;
    if (dst.isSymbolicLink() || !dst.isDirectory()) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}`); continue; }
    for (const f of fs.readdirSync(dirPath)) {
      const m = /^([0-9a-fA-F]{64})\.([A-Za-z0-9]+)$/.exec(f);
      if (!m) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}/${f}`); continue; }
      const fp = path.join(dirPath, f);
      const fst = fs.lstatSync(fp, { throwIfNoEntry: false });
      if (!fst?.isFile()) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}/${f}`); continue; } // 链接/目录不 stat 穿透
      const sha = m[1].toLowerCase(); // 大小写别名归一：不与已记账 SHA 重复计数
      if (!recorded.has(sha)) report.unrecorded.push(`${ASSET_SUBDIR}/${dir}/${f}`);
    }
  }
  report.unrecorded.sort();
  report.suspicious.sort();
  return report;
}

// ---------------------------------------------------------------------------
// 恢复（W1/W2）：持协作锁；locator 重新推导校验；runId+sha+locator 关联；完成须实读核验
// ---------------------------------------------------------------------------

export interface RecoveryOutcome { runId: string; sha256: string; locator: string }

export interface RecoveryResult {
  completed: RecoveryOutcome[]; // 已 link 未记账，实读核验后补记 done
  stagedRetried: RecoveryOutcome[]; // 本运行暂存字节相符 ⇒ 补 link 后记 done
  incomplete: RecoveryOutcome[]; // 目标与暂存均缺失 ⇒ 待上游重新提供字节
  staleLockReclaimed: boolean; // 恢复流程回收了确证死锁（如实报告）
  unrecorded: UnrecordedReport;
}

function appendBestEffort(journalDir: string, runId: string, op: JournalEntry["op"], fields: Partial<JournalEntry>): void {
  // 恢复补记写入原运行自己的 journal（归属保持 runId）
  const file = path.join(journalDir, `${requireSingleSegment(runId, "runId")}.ndjson`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "a");
    const entry: JournalEntry = { ts: new Date().toISOString(), runId, op, ...fields };
    const issue = entrySchemaIssue(entry);
    if (issue) throw new WriterError("JOURNAL_SCHEMA", `恢复记录不合 schema: ${issue}`);
    fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
    try { fs.fsyncSync(fd); } catch (e) {
      if (!syncErrorIsUnsupported(e)) throw e; // 真实 I/O 错误不吞
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new WriterError("JOURNAL_UNREADABLE", `原运行 journal 缺失，无法归属补记: ${file}`);
    }
    throw e;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function findValidStagedTemp(stagingRunDir: string, rootReal: string, sha: string): string | null {
  // 只在本运行命名空间内查找；拒绝符号链接；只认普通文件；字节须与 SHA 相符
  const st = fs.lstatSync(stagingRunDir, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  assertInsideRoot(rootReal, stagingRunDir, "暂存目录");
  let files: string[] = [];
  try { files = fs.readdirSync(stagingRunDir); } catch { return null; }
  for (const f of files) {
    if (!f.startsWith(`${sha}.`) || !f.endsWith(".tmp")) continue;
    const cand = path.join(stagingRunDir, f);
    const cst = fs.lstatSync(cand, { throwIfNoEntry: false });
    if (!cst?.isFile()) continue;
    if (verifyDestBytes(cand, sha) === "match") return cand;
  }
  return null;
}

export function recoverJournal(opts: { root: string; journalDir?: string | null; io?: IoFaultInjection }): RecoveryResult {
  const rootReal = fs.realpathSync(path.resolve(String(opts.root)));
  const journalDir = resolveInsideRoot(rootReal, opts.journalDir ?? undefined, JOURNAL_SUBDIR, "journal 目录");
  const lockPath = path.join(rootReal, LOCK_BASENAME);
  const runId = `recover-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const { token, reclaimed } = acquireLock(lockPath, runId, { reclaimIfDead: true }); // 恢复必须持协作锁
  const ctx: DurabilityCtx = { degraded: false };
  const out: RecoveryResult = { completed: [], stagedRetried: [], incomplete: [], staleLockReclaimed: reclaimed, unrecorded: { unrecorded: [], suspicious: [] } };
  try {
    const audit = auditJournals(journalDir);
    requireCleanJournals(audit); // 残缺/不可读 ⇒ fail-closed
    const terminalKeys = new Set(
      audit.entries.filter((e) => e.op === "done" || e.op === "reused").map((e) => `${e.runId}|${e.sha256}|${e.locator}`),
    );
    for (const intent of audit.entries.filter((e) => e.op === "intent")) {
      const key = `${intent.runId}|${intent.sha256}|${intent.locator}`;
      if (terminalKeys.has(key)) continue; // 终态按 runId+sha+locator 关联；历史 done 不掩盖新 intent
      // locator 已经 schema 校验为 SHA+类型推导一致，再经 safeResolve 约束可信根
      const dest = safeResolve(rootReal, intent.locator!);
      const state = verifyDestBytes(dest, intent.sha256!);
      const outcome: RecoveryOutcome = { runId: intent.runId, sha256: intent.sha256!, locator: intent.locator! };
      if (state === "differ") {
        appendBestEffort(journalDir, intent.runId, "abort", { ...outcome, detail: "RECOVERY_CONTENT_DIFFERS" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `恢复发现不同内容，拒绝: ${intent.locator}`);
      }
      if (state === "match") { // W2：实读核验通过才补记，不把缺失报为完成
        const durable = fsyncDirWith(path.dirname(dest), opts.io, ctx);
        appendBestEffort(journalDir, intent.runId, "done", { ...outcome, durable, detail: "RECOVERED_AFTER_LINK_CRASH" });
        terminalKeys.add(key);
        out.completed.push(outcome);
        continue;
      }
      // W1：仅扫描本运行命名空间暂存，不跟随符号链接
      const tempFound = findValidStagedTemp(path.join(rootReal, STAGING_SUBDIR, intent.runId), rootReal, intent.sha256!);
      if (tempFound) {
        mkdirTracked(path.dirname(dest), rootReal, opts.io, ctx);
        try {
          fs.linkSync(tempFound, dest);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST" || verifyDestBytes(dest, intent.sha256!) !== "match") throw e;
        }
        const durable = fsyncDirWith(path.dirname(dest), opts.io, ctx);
        appendBestEffort(journalDir, intent.runId, "done", { ...outcome, durable, detail: "RECOVERED_STAGED_RETRY" });
        terminalKeys.add(key);
        out.stagedRetried.push(outcome);
      } else {
        out.incomplete.push(outcome); // 需上游重新提供经校验字节（B2 冻结快照重放）
      }
    }
    out.unrecorded = listUnrecordedFiles(rootReal, journalDir);
    return out;
  } finally {
    releaseLock(lockPath, runId, token);
  }
}

// ---------------------------------------------------------------------------
// 暂存清理：严格单段 runId、根边界、拒绝符号链接；绝不触碰共享最终文件
// ---------------------------------------------------------------------------

export function cleanupStaging(root: string, runId: string): void {
  requireSingleSegment(runId, "runId");
  const rootReal = fs.realpathSync(path.resolve(root));
  const stagingRoot = path.join(rootReal, STAGING_SUBDIR);
  const stRoot = fs.lstatSync(stagingRoot, { throwIfNoEntry: false });
  if (stRoot?.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `暂存根为符号链接: ${stagingRoot}`);
  const dir = path.join(stagingRoot, runId);
  assertInsideRoot(rootReal, dir, "暂存目录");
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `暂存目录为符号链接: ${dir}`);
  if (!st.isDirectory()) throw new WriterError("PATH_UNSAFE", `暂存路径非目录: ${dir}`);
  fs.rmSync(dir, { recursive: true, force: true }); // 仅 <root>/.import-staging/<单段runId>
}