/**
 * scripts/chem-qb-import-writer.ts —— QB-02B/B1 资产准备协议（零 DB 写）。
 *
 * 设计依据：Issue theodontino/chem-qb#1 的 [PLAN] QB-02B-R3（PLAN PASS）、B1 验收条款、
 * [REVIEW] B1 REVISE 与 [REVIEW] B1-R1 REVISE（最小安全收尾）之修复要求。
 *
 * 职责边界（B1）：仅文件资产协议；绝不连接/创建数据库，不 import prisma/现有资产服务；
 * 不接 CLI；schema/core/现有资产服务零改动。
 *
 * 核心保证（B1-R2）：
 * - 统一可信 canonical root：root 显式 realpath 规范化（允许系统别名如 /var⇒/private/var，
 *   拒绝其他根重定向）；锁与 journal 固定为根内规范路径（root/.import.lock、
 *   root/.import-journal/），prepare 与 recovery 共用同一锁域；无自定义路径注入面；
 * - 每一层 lstat/文件类型检查：资产定位、journal 文件、journal 目录、锁文件、暂存目录
 *   （含 .import-staging 祖先）逐组件拒绝符号链接与非普通文件；journal 补记只打开
 *   已验证的现存普通文件（无 O_CREAT），错误不静默吞；
 * - no-clobber：同 SHA 目标已存在 ⇒ 实读复核后复用；不同/不可核验 ⇒ 拒绝，绝不覆盖删除；
 * - 原子创建：暂存（wx+0600+fsync+读回校验）→ fs.link；EEXIST ⇒ 复核收敛；
 * - 统一持久化协议（正常/复用/恢复共用 helper）：意图记录必须真实持久化成功才允许 link
 *   （降级/失败 ⇒ INTENT_NOT_DURABLE 停止，不得作为写入许可）；新建目录链逐级持久化；
 *   link/补链后对最终文件与完整祖先链同步；durable 取值涵盖本资产全部必要同步
 *   （任何一环降级/失败都不得报告 durable=true）；平台明确不支持 fsync
 *   （EINVAL/ENOSYS/EOPNOTSUPP）⇒ 如实降级；EPERM（权限错误）与真实 I/O 错误
 *   （EIO/ENOSPC 等）⇒ 拒绝成功，不当作平台不支持；
 * - journal：每运行独占新建（wx+0600），ndjson，严格记录 schema，区分不存在/不可读/
 *   symlink/残缺；恢复对残缺与不可读 fail-closed；恢复按 runId+sha+locator 关联，
 *   已有终态也重新实读核验（缺失 ⇒ incomplete，不符 ⇒ conflict），不把历史终态当恢复许可；
 * - 锁：PID+runId+token；kill(pid,0) 的 EPERM 不代表死亡（视为在生/未知，保守拒绝）；
 *   无论 active/heartbeat-stale/dead 一律拒绝启动并报告，无任何自动抢占路径
 *   （死锁也 BLOCKED，由人工/管理员裁决清理——协议不批准 reclaimIfDead）；
 *   锁仅约束合作参与者，不宣称防御不合作进程（含 TOCTOU）；
 * - 失败暂存保留待人工处理：冲突/失败路径不自动删除暂存；无导出的通用清理入口；
 * - 类型核验为签名级（魔数+最低结构，拒绝截断/明显错误类型）；未做完整格式解析，
 *   签名级通过不构成 B2 可写许可（完整格式/MIME/用途验证留 B2）；
 * - 未记账清单只列「未记账文件/待核查候选」；journal done ≠ DB 引用，不据此宣称无孤儿
 *   （最终核查留 B2 查库）；绝不自动删除最终资产。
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
// 平台明确不支持 fsync 的错误码 ⇒ 允许如实降级；EPERM（权限错误）与 EIO/ENOSPC 等 ⇒ 拒绝成功
const FSYNC_UNSUPPORTED_CODES = new Set(["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"]);

export class WriterError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WriterError";
    this.code = code;
  }
}

export interface AssetInput {
  bytes: Uint8Array;
  expectedSha256: string;
  expectedRelPath: string;
  kind?: string;
}

export type AssetStatus = "linked" | "reused" | "contention_reused";

export interface AssetResult {
  sha256: string;
  locator: string;
  status: AssetStatus;
  durable: boolean; // 本资产全部必要同步均真实成功才为 true（任何降级 ⇒ false）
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

/** 故障注入（仅合成测试）：返回 false = 平台明确不支持（如实降级）；throw = 真实失败（拒绝成功）。 */
export interface IoFaultInjection {
  fsyncDir?: (dir: string) => boolean;
  fsyncFile?: (fd: number, filePath: string) => boolean;
}

export interface PrepareHooks {
  /** link 前回调（暂存已持久化并读回校验）：测试构造可控故障窗口 */
  beforeLink?: (ctx: { tempPath: string; sha256: string; locator: string }) => void;
  /** link 成功后、完成记录前回调：测试构造真实 link 后中断窗口 */
  afterLink?: (ctx: { tempPath: string; sha256: string; locator: string }) => void;
}

// ---------------------------------------------------------------------------
// 类型核验（签名级：魔数 + 最低结构；完整格式解析留 B2，此处通过不构成 B2 写许可）
// ---------------------------------------------------------------------------

function hasBytes(b: Uint8Array, offset: number, sig: number[]): boolean {
  if (offset < 0 || offset + sig.length > b.length) return false;
  return sig.every((v, i) => b[offset + i] === v);
}

function containsAscii(b: Uint8Array, text: string, from = 0, to?: number): boolean {
  const hay = Buffer.from(b.subarray(from, to ?? b.length));
  return hay.indexOf(Buffer.from(text, "latin1")) !== -1;
}

export function verifyMagicType(bytes: Uint8Array): "pdf" | "docx" | "png" | "jpg" | "webp" | null {
  if (bytes.length < 4) return null;
  // PNG：8 字节签名 + IHDR + 结尾 IEND（截断图无 IEND ⇒ 拒绝）
  if (hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    && hasBytes(bytes, 12, [0x49, 0x44, 0x52])
    && hasBytes(bytes, bytes.length - 12, [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])) return "png";
  // JPEG：FFD8FF 起始 + 末尾 FFD9（截断无 EOI ⇒ 拒绝）
  if (hasBytes(bytes, 0, [0xff, 0xd8, 0xff]) && hasBytes(bytes, bytes.length - 2, [0xff, 0xd9])) return "jpg";
  // PDF：%PDF- 头 + 尾部 1KB 内 %%EOF
  if (hasBytes(bytes, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])
    && containsAscii(bytes, "%%EOF", Math.max(0, bytes.length - 1024))) return "pdf";
  // DOCX（ZIP 容器）：本地文件头 + EOCD + 必需 word/document.xml（任意 ZIP ⇒ 拒绝）
  if (hasBytes(bytes, 0, [0x50, 0x4b, 0x03, 0x04])
    && containsAscii(bytes, "PK\x05\x06")
    && containsAscii(bytes, "word/document.xml")) return "docx";
  // WEBP：RIFF<长度@4>WEBP，声明长度不得越界
  if (hasBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && hasBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50]) && bytes.length >= 12) {
    const declared = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16)) + (bytes[7] << 24);
    if (declared >= 0 && declared + 8 <= bytes.length) return "webp";
  }
  return null;
}

export function locatorFor(sha256: string, ext: string): string {
  return `${ASSET_SUBDIR}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
}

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
// 可信 canonical root 与逐层路径检查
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

/** 内容寻址定位解析：根边界 + 逐组件 symlink 拒绝 + 目标存在时必须为普通文件。 */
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

/** 规范目录（journalDir 等）：固定为根内路径，存在则必须是真目录，逐组件拒绝 symlink。 */
function resolveCanonicalDir(rootReal: string, basename: string, what: string): string {
  const target = path.join(rootReal, basename);
  rejectSymlinkAncestors(rootReal, target);
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new WriterError("PATH_UNSAFE", `${what} 已存在但非目录: ${target}`);
  return target;
}

/** 规范锁文件：固定为根内路径，存在则必须是普通文件（拒绝 symlink/目录占位）。 */
function resolveCanonicalLock(rootReal: string): string {
  const target = path.join(rootReal, LOCK_BASENAME);
  rejectSymlinkAncestors(rootReal, target);
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new WriterError("PATH_UNSAFE", `锁路径已存在但非普通文件: ${target}`);
  return target;
}

// ---------------------------------------------------------------------------
// 统一持久化 helper：平台明确不支持 ⇒ 如实降级；EPERM/真实 I/O 错误 ⇒ 抛出拒绝成功
// ---------------------------------------------------------------------------

interface DurabilityCtx { degraded: boolean }

function syncErrorIsUnsupported(e: unknown): boolean {
  return FSYNC_UNSUPPORTED_CODES.has((e as NodeJS.ErrnoException)?.code ?? "");
}

function syncFdWith(fd: number, filePath: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): boolean {
  try {
    const ok = injection?.fsyncFile ? injection.fsyncFile(fd, filePath) : (fs.fsyncSync(fd), true);
    if (!ok) ctx.degraded = true;
    return ok;
  } catch (e) {
    if (syncErrorIsUnsupported(e)) { ctx.degraded = true; return false; }
    throw e; // EPERM（权限错误）与 EIO/ENOSPC 等真实错误 ⇒ 拒绝成功
  }
}

function fsyncDirWith(dir: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): boolean {
  try {
    let ok: boolean;
    if (injection?.fsyncDir) {
      ok = injection.fsyncDir(dir);
    } else {
      let fd: number | null = null;
      try {
        fd = fs.openSync(dir, fs.constants.O_RDONLY);
        fs.fsyncSync(fd);
        ok = true;
      } finally {
        if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ }
      }
    }
    if (!ok) ctx.degraded = true;
    return ok;
  } catch (e) {
    if (syncErrorIsUnsupported(e)) { ctx.degraded = true; return false; }
    throw e;
  }
}

/** 对已存在文件做只读 fsync（持久化其内容；恢复/补链路径使用）。 */
function syncFileReadOnly(filePath: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): void {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY);
  try {
    syncFdWith(fd, filePath, injection, ctx);
  } finally {
    fs.closeSync(fd);
  }
}

/** 完整祖先链同步：自 dir 逐级向上直至 canonical root（每一级都持久化其目录项）。 */
function syncAncestorChain(dir: string, rootReal: string, injection: IoFaultInjection | undefined, ctx: DurabilityCtx): void {
  let probe = dir;
  while (true) {
    fsyncDirWith(probe, injection, ctx);
    if (probe === rootReal) break;
    const parent = path.dirname(probe);
    if (parent === probe || !probe.startsWith(rootReal)) break; // 防御：不越界向上
    probe = parent;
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
      fsyncDirWith(path.dirname(probe), injection, ctx);
    }
  }
}

// ---------------------------------------------------------------------------
// 排他锁：无任何自动抢占路径；死锁也 BLOCKED，人工/管理员裁决清理
// ---------------------------------------------------------------------------

type PidState = "alive" | "dead" | "unknown";

/** ESRCH ⇒ 确证死亡；EPERM ⇒ 存在但无权限（绝不当作死亡）；其他错误 ⇒ 未知（保守视为在生）。 */
function pidState(pid: number): PidState {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "dead";
    return "unknown"; // EPERM 等
  }
}

export function acquireLock(lockPath: string, runId: string, opts: { staleMs?: number } = {}): { token: string } {
  requireSingleSegment(runId, "runId");
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const token = randomUUID();
  const info: LockInfo = { pid: process.pid, runId, token, startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() };
  try {
    fs.writeFileSync(lockPath, JSON.stringify(info), { flag: "wx", mode: 0o600 });
    return { token };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  // 锁已存在：无论 active/heartbeat-stale/dead/unparsable 一律拒绝并报告（BLOCKED 语义），
  // 协议不批准任何自动抢占；死锁由人工/管理员裁决后清理。
  let raw = "";
  try { raw = fs.readFileSync(lockPath, "utf8"); } catch { /* 竞态删除：仍拒绝（fail-closed） */ }
  let parsed: LockInfo | null = null;
  try { parsed = JSON.parse(raw) as LockInfo; } catch { /* 残缺锁同样拒绝 */ }
  let state = "unparsable";
  if (parsed && typeof parsed.pid === "number" && typeof parsed.token === "string") {
    const alive = pidState(parsed.pid) !== "dead"; // unknown（EPERM 等）保守视为在生
    const fresh = Date.now() - Date.parse(parsed.heartbeatAt || "1970") < staleMs;
    state = alive && fresh ? "active" : alive ? "heartbeat-stale" : "dead";
  }
  const advice = state === "dead"
    ? "持有进程确证死亡，亦不自动抢占（BLOCKED）：须人工/管理员裁决清理锁后重试"
    : "不自动抢占；活锁与心跳过期锁一律拒绝";
  throw new WriterError("LOCK_HELD", `排他锁被占用（${state}），拒绝启动；${advice}: ${lockPath}`);
}

/** 释放锁：核验 runId+token+pid（而非仅 PID），不匹配绝不删除。 */
export function releaseLock(lockPath: string, runId: string, token: string): void {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as LockInfo;
    if (parsed.runId === runId && parsed.token === token && parsed.pid === process.pid) fs.unlinkSync(lockPath);
  } catch { /* 已不存在或不可读：无需释放 */ }
}

// ---------------------------------------------------------------------------
// Journal：每运行独占新建（wx+0600），严格 schema，区分不存在/不可读/symlink/残缺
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
    try {
      syncFdWith(this.fd, filePath, injection, ctx);
    } catch (e) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ } // 真实 I/O 错误：不泄漏 fd
      throw e;
    }
  }
  /** 普通追加：降级如实计入 ctx（完成/中止记录允许非耐久，但如实标注）。 */
  append(op: JournalEntry["op"], fields: Partial<JournalEntry> = {}): void {
    this.write(op, fields);
  }
  /** 耐久追加（意图）：同步降级或失败 ⇒ 抛出，调用方必须停止 link。 */
  appendDurably(op: JournalEntry["op"], fields: Partial<JournalEntry> = {}): void {
    this.write(op, fields);
    if (!this.lastSyncOk) {
      throw new WriterError("INTENT_NOT_DURABLE", `意图记录无法可靠持久化，停止 link（不得作为写入许可）: ${this.filePath}`);
    }
  }
  private lastSyncOk = true;
  private write(op: JournalEntry["op"], fields: Partial<JournalEntry>): void {
    const entry: JournalEntry = { ts: new Date().toISOString(), runId: this.runId, op, ...fields };
    const issue = entrySchemaIssue(entry);
    if (issue) throw new WriterError("JOURNAL_SCHEMA", `内部 journal 记录不合 schema: ${issue}`);
    fs.writeSync(this.fd, `${JSON.stringify(entry)}\n`);
    this.lastSyncOk = syncFdWith(this.fd, this.filePath, this.injection, this.ctx);
  }
  close(): void {
    try { fs.closeSync(this.fd); } catch { /* ignore */ }
  }
}

const ENTRY_ALLOWED_KEYS = new Set(["ts", "runId", "op", "sha256", "locator", "srcRel", "durable", "detail"]);
const ENTRY_OPS = new Set(["intent", "done", "reused", "abort", "note"]);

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
  unreadableFiles: { file: string; error: string }[]; // 含不存在/无权限/symlink/非普通文件
  suspiciousFiles: string[]; // 文件名不合 runId 规范
}

/** 读取规范 journalDir 下全部运行 journal：逐文件 lstat，symlink/非普通文件绝不读取穿透。 */
export function auditJournals(journalDir: string): JournalAudit {
  const audit: JournalAudit = { entries: [], corruptFiles: [], unreadableFiles: [], suspiciousFiles: [] };
  const dirSt = fs.lstatSync(journalDir, { throwIfNoEntry: false });
  if (!dirSt) return audit; // 不存在 ≠ 错误
  if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
    audit.unreadableFiles.push({ file: journalDir, error: dirSt.isSymbolicLink() ? "symlink-dir" : "non-directory" });
    return audit;
  }
  let names: string[] = [];
  try { names = fs.readdirSync(journalDir); } catch (e) {
    audit.unreadableFiles.push({ file: journalDir, error: String((e as Error).message) });
    return audit;
  }
  for (const name of names.sort()) {
    if (!name.endsWith(".ndjson")) { audit.suspiciousFiles.push(name); continue; }
    const runId = name.slice(0, -".ndjson".length);
    if (!RUN_ID_RE.test(runId)) { audit.suspiciousFiles.push(name); continue; }
    const file = path.join(journalDir, name);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st) { audit.unreadableFiles.push({ file, error: "vanished" }); continue; }
    if (st.isSymbolicLink()) { audit.unreadableFiles.push({ file, error: "symlink" }); continue; }
    if (!st.isFile()) { audit.unreadableFiles.push({ file, error: "non-regular" }); continue; }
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
    throw new WriterError("JOURNAL_UNREADABLE", `journal 不可读/异常（${audit.unreadableFiles.length} 个），无法核验，恢复拒绝执行（fail-closed）`);
  }
}

/** 恢复补记：只打开已验证的现存普通 journal（无 O_CREAT、拒绝 symlink），错误不静默吞。 */
function appendRecoveryRecord(journalDir: string, runId: string, op: JournalEntry["op"], fields: Partial<JournalEntry>, ctx: DurabilityCtx): void {
  const file = path.join(journalDir, `${requireSingleSegment(runId, "runId")}.ndjson`);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) throw new WriterError("JOURNAL_UNREADABLE", `原运行 journal 缺失，无法归属补记: ${file}`);
  if (st.isSymbolicLink()) throw new WriterError("SYMLINK_REFUSED", `原运行 journal 为符号链接，拒绝补记: ${file}`);
  if (!st.isFile()) throw new WriterError("PATH_UNSAFE", `原运行 journal 非普通文件，拒绝补记: ${file}`);
  const entry: JournalEntry = { ts: new Date().toISOString(), runId, op, ...fields };
  const issue = entrySchemaIssue(entry);
  if (issue) throw new WriterError("JOURNAL_SCHEMA", `恢复记录不合 schema: ${issue}`);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND); // 无 O_CREAT：绝不新建
  try {
    fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
    syncFdWith(fd, file, undefined, ctx); // 降级如实计入 ctx（恢复结果反馈）
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// 资产准备（锁域固定：rootReal/.import.lock；journal 域固定：rootReal/.import-journal/）
// ---------------------------------------------------------------------------

export interface PrepareAssetsOptions {
  root: string;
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
  const rootReal = fs.realpathSync(root); // 显式 canonical 化（系统别名允许，根重定向拒绝）
  const lockPath = resolveCanonicalLock(rootReal);
  const journalDir = resolveCanonicalDir(rootReal, JOURNAL_SUBDIR, "journal 目录");
  const io = opts.io;
  const ctx: DurabilityCtx = { degraded: false };
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;

  const lockToken = acquireLock(lockPath, runId).token; // prepare 与 recovery 共用同一锁域
  let journal: RunJournal | null = null;
  const results: AssetResult[] = [];
  try {
    mkdirTracked(journalDir, rootReal, io, ctx);
    journal = new RunJournal(runId, path.join(journalDir, `${runId}.ndjson`), io, ctx);
    fsyncDirWith(journalDir, io, ctx); // 持久化新 journal 文件在父目录中的目录项
    // 基线：journal 域建立完成后仍无任何降级，才可能报告资产 durable=true；
    // 任何基线降级（如 journal 目录项无法同步）都会让本运行所有资产 durable=false（如实）。
    const setupClean = !ctx.degraded;
    const stagingRunDir = path.join(rootReal, STAGING_SUBDIR, runId);
    for (const asset of opts.assets) {
      const { sha256, ext, locator } = validateAssetInput(asset);
      const dest = safeResolve(rootReal, locator);
      const assetSnap = ctx.degraded; // 本资产 durable 判定基准：任何一环降级都 ⇒ false
      const existing = verifyDestBytes(dest, sha256);
      if (existing === "differ") {
        journal.append("abort", { sha256, locator, srcRel: asset.expectedRelPath, detail: "CONTENT_DIFFERS_AT_LOCATOR" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `内容寻址位置已有不同内容，拒绝覆盖: ${locator}`);
      }
      if (existing === "match") { // 复用：完整祖先链同步，如实反馈耐久
        syncAncestorChain(path.dirname(dest), rootReal, io, ctx);
        const durable = setupClean && ctx.degraded === assetSnap;
        journal.append("reused", { sha256, locator, srcRel: asset.expectedRelPath, durable });
        results.push({ sha256, locator, status: "reused", durable });
        continue;
      }
      // 意图必须真实持久化成功才允许 link（降级/失败 ⇒ INTENT_NOT_DURABLE 停止）
      journal.appendDurably("intent", { sha256, locator, srcRel: asset.expectedRelPath });
      mkdirTracked(path.dirname(dest), rootReal, io, ctx); // 目录链逐级持久化
      mkdirTracked(stagingRunDir, rootReal, io, ctx);
      const tempPath = path.join(stagingRunDir, `${sha256}.${ext}.tmp`);
      const fd = fs.openSync(tempPath, "wx", 0o600); // 本运行命名空间独占
      try {
        fs.writeSync(fd, asset.bytes);
        syncFdWith(fd, tempPath, io, ctx);
      } finally {
        fs.closeSync(fd);
      }
      if (verifyDestBytes(tempPath, sha256) !== "match") {
        journal.append("abort", { sha256, locator, detail: "STAGING_READBACK_MISMATCH" });
        throw new WriterError("STAGING_READBACK_MISMATCH", `暂存读回校验失败: ${locator}`);
      }
      opts.hooks?.beforeLink?.({ tempPath, sha256, locator }); // 测试可控故障窗口
      let linked = false;
      try {
        fs.linkSync(tempPath, dest);
        linked = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      if (linked) opts.hooks?.afterLink?.({ tempPath, sha256, locator }); // 真实 link 后中断窗口
      if (verifyDestBytes(dest, sha256) !== "match") { // differ/不可核验一律拒绝；暂存保留待人工
        journal.append("abort", { sha256, locator, detail: "CONTENT_UNVERIFIED_AFTER_LINK_RACE" });
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `并发创建后内容无法核验，拒绝: ${locator}`);
      }
      syncAncestorChain(path.dirname(dest), rootReal, io, ctx); // 最终文件+完整祖先链
      const durable = setupClean && ctx.degraded === assetSnap;
      journal.append(linked ? "done" : "reused", {
        sha256, locator, srcRel: asset.expectedRelPath, durable,
        detail: linked ? undefined : "EEXIST_CONTENTION",
      });
      // 目标字节已核验一致（无论本运行 link 还是竞争收敛），本运行暂存可安全清理；
      // 失败/未核验路径（上方 throw）绝不自动删除，保留待人工处理。
      try { fs.unlinkSync(tempPath); } catch { /* 竞态已清：仅本运行命名空间暂存 */ }
      results.push({ sha256, locator, status: linked ? "linked" : "contention_reused", durable });
    }
    try { fs.rmdirSync(stagingRunDir); } catch { /* 非空或不存在：失败暂存保留待人工 */ }
    return {
      runId,
      results,
      unrecorded: listUnrecordedFiles(rootReal),
      durabilityDegraded: ctx.degraded,
    };
  } catch (e) {
    try { journal?.append("abort", { detail: (e as Error).message?.slice(0, 200) }); } catch { /* journal 已不可写 */ }
    throw e;
  } finally {
    journal?.close();
    if (lockToken) releaseLock(lockPath, runId, lockToken); // 任何失败路径都释放本次锁
  }
}

// ---------------------------------------------------------------------------
// 未记账清单（只列「未记账文件/待核查候选」；journal done ≠ DB 引用，不据此宣称无孤儿）
// ---------------------------------------------------------------------------

export interface UnrecordedReport {
  unrecorded: string[];
  suspicious: string[]; // 非规范命名/符号链接/非普通文件/journal 异常
}

export function listUnrecordedFiles(root: string): UnrecordedReport {
  const rootReal = fs.realpathSync(path.resolve(root));
  const jd = path.join(rootReal, JOURNAL_SUBDIR);
  const audit = auditJournals(jd); // 只读：残缺/不可读不阻断清单，但计入 suspicious 归因
  const recorded = new Set(
    audit.entries.filter((e) => e.op === "done" || e.op === "reused").map((e) => e.sha256!.toLowerCase()),
  );
  const report: UnrecordedReport = { unrecorded: [], suspicious: audit.suspiciousFiles.map((f) => `journal:${f}`) };
  if (audit.corruptFiles.length > 0 || audit.unreadableFiles.length > 0) {
    report.suspicious.push(`journal-audit:corrupt=${audit.corruptFiles.length},unreadable=${audit.unreadableFiles.length}`);
  }
  const base = path.join(rootReal, ASSET_SUBDIR);
  const baseSt = fs.lstatSync(base, { throwIfNoEntry: false });
  if (baseSt?.isSymbolicLink() || (baseSt && !baseSt.isDirectory())) {
    report.suspicious.push(ASSET_SUBDIR); // 根不穿透：symlink/非目录整体归 suspicious
    return report;
  }
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(base); } catch { return report; }
  for (const dir of dirs) {
    const dirPath = path.join(base, dir);
    const dst = fs.lstatSync(dirPath, { throwIfNoEntry: false });
    if (!dst) continue;
    if (dst.isSymbolicLink() || !dst.isDirectory()) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}`); continue; }
    for (const f of fs.readdirSync(dirPath)) {
      const m = /^([0-9a-fA-F]{64})\.([A-Za-z0-9]{1,10})$/.exec(f);
      if (!m || !m[2]) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}/${f}`); continue; }
      const fp = path.join(dirPath, f);
      const fst = fs.lstatSync(fp, { throwIfNoEntry: false });
      if (!fst?.isFile()) { report.suspicious.push(`${ASSET_SUBDIR}/${dir}/${f}`); continue; }
      const sha = m[1].toLowerCase(); // 大小写别名归一
      if (!recorded.has(sha)) report.unrecorded.push(`${ASSET_SUBDIR}/${dir}/${f}`);
    }
  }
  report.unrecorded.sort();
  report.suspicious.sort();
  return report;
}

// ---------------------------------------------------------------------------
// 恢复（W1/W2）：同一锁域持锁；locator 重新推导校验；runId+sha+locator 关联；
// 已有终态也重新实读核验；统一持久化 helper；错误不静默吞
// ---------------------------------------------------------------------------

export interface RecoveryOutcome { runId: string; sha256: string; locator: string; detail?: string }

export interface RecoveryResult {
  completed: RecoveryOutcome[]; // 已 link 未记账：实读核验+真实同步后补记 done
  stagedRetried: RecoveryOutcome[]; // 本运行暂存字节相符 ⇒ 补 link 后记 done
  incomplete: RecoveryOutcome[]; // 目标与暂存均缺失，或终态记录而文件已丢失
  conflicts: RecoveryOutcome[]; // 终态/恢复核验发现不同内容：只报告，不改动
  durabilityDegraded: boolean; // 恢复过程任何必要同步降级 ⇒ true（如实反馈）
  unrecorded: UnrecordedReport;
}

function findValidStagedTemp(stagingRunDir: string, rootReal: string, sha: string): string | null {
  // 逐组件拒绝 symlink（含 .import-staging 祖先）；只认普通文件；字节须与 SHA 相符
  rejectSymlinkAncestors(rootReal, stagingRunDir);
  const st = fs.lstatSync(stagingRunDir, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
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

export function recoverJournal(opts: { root: string; io?: IoFaultInjection }): RecoveryResult {
  const rootReal = fs.realpathSync(path.resolve(String(opts.root)));
  const journalDir = resolveCanonicalDir(rootReal, JOURNAL_SUBDIR, "journal 目录");
  const lockPath = resolveCanonicalLock(rootReal); // 与 prepare 同一锁域，且拒绝 symlink 锁
  const runId = `recover-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const { token } = acquireLock(lockPath, runId); // 无自动抢占：死锁同样 BLOCKED
  const ctx: DurabilityCtx = { degraded: false };
  const io = opts.io;
  const out: RecoveryResult = { completed: [], stagedRetried: [], incomplete: [], conflicts: [], durabilityDegraded: false, unrecorded: { unrecorded: [], suspicious: [] } };
  try {
    const audit = auditJournals(journalDir);
    requireCleanJournals(audit); // 残缺/不可读/symlink ⇒ fail-closed
    const terminalOf = (e: JournalEntry) => `${e.runId}|${e.sha256}|${e.locator}`;
    const terminalKeys = new Set(
      audit.entries.filter((e) => e.op === "done" || e.op === "reused").map(terminalOf),
    );
    for (const intent of audit.entries.filter((e) => e.op === "intent")) {
      const key = terminalOf(intent);
      const dest = safeResolve(rootReal, intent.locator!); // locator 已经 schema 推导校验+根约束
      const state = verifyDestBytes(dest, intent.sha256!); // 无论有无终态都实读核验
      const outcome: RecoveryOutcome = { runId: intent.runId, sha256: intent.sha256!, locator: intent.locator! };
      if (terminalKeys.has(key)) {
        // 已有终态：重新核验实存/字节；不把历史终态当恢复许可，不重复补记
        if (state === "match") continue;
        if (state === "missing") { out.incomplete.push({ ...outcome, detail: "TERMINAL_FILE_MISSING" }); continue; }
        out.conflicts.push({ ...outcome, detail: "TERMINAL_CONTENT_DIFFERS" });
        continue;
      }
      if (state === "differ") {
        appendRecoveryRecord(journalDir, intent.runId, "abort", { ...outcome, detail: "RECOVERY_CONTENT_DIFFERS" }, ctx);
        throw new WriterError("CONTENT_DIFFERS_AT_LOCATOR", `恢复发现不同内容，拒绝: ${intent.locator}`);
      }
      const snap = ctx.degraded;
      if (state === "match") { // W2：真实同步文件+完整祖先链后补记
        syncFileReadOnly(dest, io, ctx);
        syncAncestorChain(path.dirname(dest), rootReal, io, ctx);
        const durable = ctx.degraded === snap;
        appendRecoveryRecord(journalDir, intent.runId, "done", { ...outcome, durable, detail: "RECOVERED_AFTER_LINK_CRASH" }, ctx);
        out.completed.push(outcome);
        continue;
      }
      // W1：仅本运行命名空间暂存；真实同步暂存文件+完整祖先链
      const tempFound = findValidStagedTemp(path.join(rootReal, STAGING_SUBDIR, intent.runId), rootReal, intent.sha256!);
      if (tempFound) {
        syncFileReadOnly(tempFound, io, ctx);
        mkdirTracked(path.dirname(dest), rootReal, io, ctx);
        try {
          fs.linkSync(tempFound, dest);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST" || verifyDestBytes(dest, intent.sha256!) !== "match") throw e;
        }
        syncAncestorChain(path.dirname(dest), rootReal, io, ctx);
        const durable = ctx.degraded === snap;
        appendRecoveryRecord(journalDir, intent.runId, "done", { ...outcome, durable, detail: "RECOVERED_STAGED_RETRY" }, ctx);
        out.stagedRetried.push(outcome);
        try { fs.unlinkSync(tempFound); } catch { /* 仅本运行命名空间暂存 */ }
      } else {
        out.incomplete.push({ ...outcome, detail: "SOURCE_BYTES_REQUIRED" });
      }
    }
    out.durabilityDegraded = ctx.degraded;
    out.unrecorded = listUnrecordedFiles(rootReal);
    return out;
  } finally {
    releaseLock(lockPath, runId, token);
  }
}