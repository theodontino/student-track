import "dotenv/config";
import { pathToFileURL } from "node:url";
import {
  exportQuestionBankBundle,
  QuestionBankBundleVerificationError,
  restoreQuestionBankBundle,
  verifyQuestionBankBundle,
} from "../src/services/question-asset-bundle-service";

export type BankBundleCommand =
  | { op: "export"; dir: string; questionIds?: string[] }
  | { op: "verify"; dir: string }
  | { op: "restore"; dir: string };

const USAGE =
  "用法: bank:bundle export <dir> [--question-ids id1,id2] | verify <dir> | restore <dir>";

export function parseBundleArgs(argv: string[]): BankBundleCommand {
  const [op, dir, ...rest] = argv;
  if (!op || !dir || dir.startsWith("--")) {
    throw new Error(USAGE);
  }

  if (op === "verify") {
    if (rest.length > 0) throw new Error(`verify 不接受额外参数: ${rest.join(" ")}`);
    return { op: "verify", dir };
  }

  if (op === "restore") {
    if (rest.length > 0) throw new Error(`restore 不接受额外参数: ${rest.join(" ")}`);
    return { op: "restore", dir };
  }

  if (op === "export") {
    const questionIds: string[] = [];
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i] ?? "";
      if (arg === "--question-ids") {
        const value = (rest[i + 1] ?? "").trim();
        if (!value) throw new Error("--question-ids 不能为空");
        questionIds.push(...value.split(",").map((s) => s.trim()).filter(Boolean));
        i += 1;
      } else if (arg.startsWith("--question-ids=")) {
        const value = arg.slice("--question-ids=".length).trim();
        if (!value) throw new Error("--question-ids 不能为空");
        questionIds.push(...value.split(",").map((s) => s.trim()).filter(Boolean));
      } else {
        throw new Error(`未知参数: ${arg}。${USAGE}`);
      }
    }
    return {
      op: "export",
      dir,
      ...(questionIds.length > 0 ? { questionIds: Array.from(new Set(questionIds)) } : {}),
    };
  }

  throw new Error(USAGE);
}

export async function runBundleCli(argv: string[]): Promise<number> {
  const cmd = parseBundleArgs(argv);

  if (cmd.op === "verify") {
    const report = await verifyQuestionBankBundle(cmd.dir);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }

  const { prisma } = await import("../src/lib/prisma");
  try {
    if (cmd.op === "export") {
      const result = await exportQuestionBankBundle({
        targetDir: cmd.dir,
        questionIds: cmd.questionIds,
        includeStudentData: false,
      });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }

    const result = await restoreQuestionBankBundle({
      bundleDir: cmd.dir,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

const isEntrypoint = process.argv[1]
  ? pathToFileURL(process.argv[1]).href === import.meta.url
  : false;

if (isEntrypoint) {
  runBundleCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      if (error instanceof QuestionBankBundleVerificationError) {
        console.error(error.message);
        console.error(JSON.stringify({ missingFiles: error.missingFiles }, null, 2));
      } else {
        console.error(error instanceof Error ? error.message : String(error));
      }
      process.exitCode = 1;
    });
}
