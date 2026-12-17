import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DiarizeEngine } from "@/lib/diarize-tasks";
import type {
  LocalToolAvailability,
  LocalToolCheck,
  LocalToolPreflight,
  LocalToolsStatusResponse,
  LocalToolStatus,
} from "@/lib/local-tool-status";
import { assertProductCapability } from "@/lib/product-capability-guard";

interface LocalToolStatusOptions {
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
}

interface ResolvedWccHandoffPaths {
  exchangeRoot: string;
  packages: string;
  receipts: string;
}

const STATUS_PRIORITY: Record<LocalToolAvailability, number> = {
  available: 0,
  warning: 1,
  unavailable: 2,
};

function expandPath(value: string, baseDir: string, homeDir: string) {
  const expanded = value === "~"
    ? homeDir
    : value.startsWith("~/")
      ? path.join(homeDir, value.slice(2))
      : value;
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded);
}

function resolveOverride(
  value: string | undefined,
  fallback: string,
  baseDir: string,
  homeDir: string,
) {
  return value?.trim() ? expandPath(value.trim(), baseDir, homeDir) : fallback;
}

export function resolveWccHandoffPaths(options: LocalToolStatusOptions = {}): ResolvedWccHandoffPaths {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const exchangeRoot = resolveOverride(
    env.STUDENT_TRACK_WCC_EXCHANGE_ROOT,
    path.join(homeDir, "Library", "Application Support", "WCC Student Track Exchange"),
    cwd,
    homeDir,
  );

  return {
    exchangeRoot,
    packages: path.join(exchangeRoot, "v1", "packages"),
    receipts: path.join(exchangeRoot, "v1", "receipts"),
  };
}

function canAccess(targetPath: string, mode: number) {
  try {
    fs.accessSync(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

function isFile(targetPath: string) {
  try {
    return fs.statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(targetPath: string) {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function readableFile(targetPath: string) {
  return isFile(targetPath) && canAccess(targetPath, fs.constants.R_OK);
}

function executableFile(targetPath: string) {
  return isFile(targetPath) && canAccess(targetPath, fs.constants.X_OK);
}

function readableDirectory(targetPath: string) {
  return isDirectory(targetPath) && canAccess(targetPath, fs.constants.R_OK | fs.constants.X_OK);
}

function nearestExistingDirectory(targetPath: string) {
  let candidate = targetPath;
  while (!isDirectory(candidate)) {
    if (fs.existsSync(candidate)) return null;
    const parent = path.dirname(candidate);
    if (parent === candidate) return null;
    candidate = parent;
  }
  return candidate;
}

function dataDirectoryReady(targetPath: string) {
  if (isDirectory(targetPath)) {
    return canAccess(targetPath, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  }
  const parent = nearestExistingDirectory(path.dirname(targetPath));
  return Boolean(parent && canAccess(parent, fs.constants.W_OK | fs.constants.X_OK));
}

function check(
  id: string,
  label: string,
  status: LocalToolAvailability,
  detail: string,
  targetPath?: string,
): LocalToolCheck {
  return { id, label, status, detail, ...(targetPath ? { path: targetPath } : {}) };
}

function overallStatus(checks: LocalToolCheck[]): LocalToolAvailability {
  return checks.reduce<LocalToolAvailability>(
    (current, item) => STATUS_PRIORITY[item.status] > STATUS_PRIORITY[current] ? item.status : current,
    "available",
  );
}

function summaryFor(status: LocalToolAvailability) {
  if (status === "available") return "静态检查通过";
  if (status === "warning") return "可运行，但有项目需要留意";
  return "缺少必要的本地依赖";
}

export function inspectAppleSpeech(options: LocalToolStatusOptions = {}): LocalToolStatus {
  const cwd=options.cwd??process.cwd();
  const data=resolveOverride((options.env??process.env).DIARIZE_DATA_DIR,path.join(cwd,"data","diarize"),cwd,options.homeDir??os.homedir());
  const runner=path.join(cwd,"diarize.sh");
  const swift=path.join(cwd,"native","LocalSpeech.swift");
  const checks=[
    check("runner","Apple Speech",executableFile(runner)&&readableFile(swift)?"available":"unavailable","本机转写入口与 Swift 源文件",runner),
    check("data","输出目录",dataDirectoryReady(data)?"available":"unavailable","本地转写档案",data)
  ];
  const status=overallStatus(checks);
  return {id:"apple-speech",name:"Apple 本机语音识别",status,checks,summary:summaryFor(status),notice:"仅检查入口和目录。转写需要 macOS 26+、Swift 工具链和已安装的简体中文语音资源。"};
}

export function inspectWccHandoff(options: LocalToolStatusOptions = {}): LocalToolStatus {
  const paths = resolveWccHandoffPaths(options);
  const env = options.env ?? process.env;
  const checks: LocalToolCheck[] = [
    check(
      "exchange-root",
      "handoff 交换目录",
      dataDirectoryReady(paths.exchangeRoot) ? "available" : "unavailable",
      dataDirectoryReady(paths.exchangeRoot) ? "目录可读写或可安全创建" : "目录不可读写",
      paths.exchangeRoot,
    ),
    check(
      "packages",
      "handoff 包目录",
      isDirectory(paths.packages) ? readableDirectory(paths.packages) ? "available" : "unavailable" : "warning",
      isDirectory(paths.packages) ? "目录可读取" : "尚无已投递包",
      paths.packages,
    ),
    check(
      "receipts",
      "handoff 回执目录",
      dataDirectoryReady(paths.receipts) ? "available" : "unavailable",
      dataDirectoryReady(paths.receipts) ? "目录可读写或可安全创建" : "目录不可读写",
      paths.receipts,
    ),
    check(
      "directory-api-token",
      "只读花名册 API",
      env.WECOMCATCH_API_TOKEN?.trim() ? "available" : "warning",
      env.WECOMCATCH_API_TOKEN?.trim() ? "认证 Token 已配置；不会显示其内容" : "未配置目录 API Token",
    ),
  ];
  const status = overallStatus(checks);

  return {
    id: "wecomcatch",
    name: "WCC handoff",
    status,
    summary: summaryFor(status),
    checks,
    notice: "这里只检查交换目录和 ST 自身的只读花名册 API 配置；不会检查、读取或启动 WCC runtime。",
  };
}

export function getLocalToolsStatus(options: LocalToolStatusOptions = {}): LocalToolsStatusResponse {
  assertProductCapability("localToolStatus");
  return {
    checkedAt: new Date().toISOString(),
    tools: [inspectAppleSpeech(options), inspectWccHandoff(options)],
  };
}

export function preflightDiarize(
  engine: DiarizeEngine,
  options: LocalToolStatusOptions = {},
): LocalToolPreflight {
  const blockers=inspectAppleSpeech(options).checks.filter(c=>c.status==="unavailable").map(c=>c.label+"不可用");
  if(engine==="tingwu") blockers.push("已停用云端转写，请选择本机转写");
  return {ready:!blockers.length,blockers};
}
