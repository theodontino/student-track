// Dry-run stays independent of the write service. Only an explicit CLI apply loads it.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildImportPlan, type ImportPlan, type ImportPlanOptions } from "./chem-qb-import-core";
import { checkOutPath, writeReportOut } from "./preflight-from-chem-qb";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => any;
};

export interface ImportFromChemQbInput {
  dbPath: string;
  archiveDir: string;
  rootDir?: string;
  /** 可选：ST 目标 sqlite（只读）用于重复/冲突核验；不创建、不迁移。 */
  targetDbPath?: string;
  /** 程序化计划入口始终只读。 */
  apply?: boolean;
}

/**
 * QB-02A 入口：只产出导入计划（默认 dry-run，零写入）。
 * 写入需使用 CLI 并提供明确的目标库和媒体根目录。
 */
export async function importFromChemQb(input: ImportFromChemQbInput): Promise<ImportPlan> {
  if (!input.dbPath || !input.archiveDir) {
    throw new Error("importFromChemQb requires explicit dbPath and archiveDir");
  }
  if (input.apply) {
    throw new Error("QB-02A: --apply 请使用带 --target-db 和 --media-root 的 CLI；此函数仅支持 dry-run 计划");
  }
  const dbPath = path.resolve(input.dbPath);
  const archiveDir = path.resolve(input.archiveDir);
  if (!fs.existsSync(dbPath)) throw new Error(`chem-qb database not found: ${dbPath}`);

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const planOptions: ImportPlanOptions = { dbPath, archiveDir };
    if (input.rootDir?.trim()) planOptions.rootDir = input.rootDir;
    if (input.targetDbPath?.trim()) planOptions.targetDbPath = input.targetDbPath;
    return buildImportPlan(db, planOptions);
  } finally {
    db.close();
  }
}

const USAGE =
  "Usage: tsx scripts/import-from-chem-qb.ts --db <sqlite> --archive <dir> " +
  "[--root <dir>] [--target-db <st.sqlite>] [--out plan.json | --apply --media-root <dir> [--merge]]";

/**
 * R2/P1：--out 与 --target-db 别名归一。
 * checkOutPath/writeReportOut（预检共享）只认识源 db/root/archive，不认识 targetDbPath；
 * 若 --out 与 --target-db 别名到同一文件（目标库尚不存在时尤其危险——计划 JSON
 * 会把「目标库文件」写出来），必须在输出检查与实际写前双重拒绝。
 * 归一规则：解析为绝对路径 →  deepest 存在祖先做 realpath（父目录符号链接别名收敛）
 * → 拼回缺失尾段；两条路径归一后逐字比较。
 */
function aliasNorm(p: string): string {
  const abs = path.resolve(p);
  const missing: string[] = [];
  let probe = abs;
  while (!fs.existsSync(probe) && probe !== path.dirname(probe)) {
    missing.unshift(path.basename(probe));
    probe = path.dirname(probe);
  }
  const realProbe = fs.existsSync(probe) ? fs.realpathSync(probe) : probe;
  return path.join(realProbe, ...missing);
}

/** 返回错误消息（--out 与 --target-db 别名同文件）；无冲突返回 null。 */
export function outTargetConflict(outPath: string, targetDbPath?: string): string | null {
  if (!targetDbPath || !targetDbPath.trim()) return null;
  if (aliasNorm(outPath) === aliasNorm(targetDbPath)) {
    return `--out 与 --target-db 别名指向同一文件，拒绝把计划报告写入目标库路径: ${path.resolve(outPath)}`;
  }
  return null;
}

function parseCliArgs(argv: string[]): ImportFromChemQbInput & { out: string | null; mediaRoot: string; merge: boolean } {
  let dbPath = "";
  let archiveDir = "";
  let rootDir = "";
  let targetDbPath = "";
  let out: string | null = null;
  let mediaRoot = "";
  let apply = false;
  let merge = false;
  const valueFlags: Record<string, (v: string) => void> = {
    "--media-root": (v) => { mediaRoot = v; },
    "--db": (v) => { dbPath = v; },
    "--archive": (v) => { archiveDir = v; },
    "--root": (v) => { rootDir = v; },
    "--target-db": (v) => { targetDbPath = v; },
    "--out": (v) => { out = v; },
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--merge") { merge = true; continue; }
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    const setter = valueFlags[arg];
    if (setter) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`参数 ${arg} 缺少取值\n${USAGE}`);
      }
      setter(value);
      i += 1;
      continue;
    }
    throw new Error(`未知参数：${arg}\n${USAGE}`); // 未知/错误参数不得被当成功
  }
  if (!dbPath || !archiveDir) throw new Error(USAGE);
  if (apply && (!targetDbPath.trim() || !mediaRoot.trim() || out !== null)) throw Error(USAGE);
  if (!apply && (mediaRoot || merge)) throw Error("--media-root requires --apply");
  return { dbPath, archiveDir, rootDir, targetDbPath, apply, out, mediaRoot, merge };
}

const isEntrypoint = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  let args: (ImportFromChemQbInput & { out: string | null; mediaRoot: string; merge: boolean }) | null = null;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`[import-plan] ${(e as Error).message}`);
    process.exitCode = 2;
  }
  if (args) {
    if (args.out) {
      // R2/P1：输出检查前先拒 --out 与 --target-db 别名同文件
      const conflict = outTargetConflict(args.out, args.targetDbPath);
      const errs = [...(conflict ? [conflict] : []), ...checkOutPath(args.out, args)];
      if (errs.length) {
        for (const e of errs) console.error(`[import-plan] ${e}`);
        process.exitCode = 2;
      }
    }
  }
  if (args?.apply) {
    const input = { ...args, targetDbPath: args.targetDbPath! };
    import("../src/services/chem-qb-apply").then(({ applyChemQb }) => applyChemQb(input))
      .then(summary => {
        console.log(JSON.stringify(summary));
        if (summary.planned.conflict || summary.planned.blocked || summary.planned.quarantine || summary.missingAnswer)
          process.exitCode = 2;
      }).catch(error => {
        console.error("[apply] 已停止，先前已提交的来源会保留", error.message);
        process.exitCode = 1;
      });
  } else if (args && process.exitCode !== 2) {
    importFromChemQb(args)
      .then((plan) => {
        // stdout 只打汇总（counts + schema/核验状态），明细经 --out 落盘（受同样路径保护）
        const { sources, questions, ...summary } = plan;
        console.log(JSON.stringify(summary, null, 2));
        console.error(
          `[import-plan] dry-run：${plan.counts.total} 题（import ${plan.counts.import} / skip_duplicate ${plan.counts.skip_duplicate} / ` +
          `conflict ${plan.counts.conflict} / quarantine ${plan.counts.quarantine} / blocked ${plan.counts.blocked}），` +
          `来源 ${sources.length} 条，目标库核验 ${plan.targetCheck}${args!.out ? `，明细已写入 ${args!.out}` : "（未加 --out，明细不输出）"}`,
        );
        if (args!.out) {
          try {
            // R2/P1：实际写前再次核验（防检查后状态变化/直接调用路径）
            const conflict = outTargetConflict(args!.out!, args!.targetDbPath);
            if (conflict) throw new Error(conflict);
            writeReportOut(args!.out, `${JSON.stringify(plan, null, 2)}\n`, args!);
          } catch (e) {
            console.error(`[import-plan] ${(e as Error).message}`);
            process.exitCode = 2;
          }
        }
        if (plan.schemaKind === "unsupported") {
          // 非 chem_schema：不产出可用计划，非零退出（不得被当成功）
          console.error(`[import-plan] schema 不匹配 chem_schema，拒绝：${plan.schemaErrors.join("; ")}`);
          process.exitCode = 1;
        }
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      });
  }
}