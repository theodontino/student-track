import "dotenv/config";
import { pathToFileURL } from "node:url";
import {
  type BundlePrivacyMode,
  exportQuestionBankBundle,
  QuestionBankBundleVerificationError,
  restoreQuestionBankBundle,
  ShareableExportBlockedError,
  verifyQuestionBankBundle,
} from "../src/services/question-asset-bundle-service";

const VALID_MODES = new Set<BundlePrivacyMode>([
  "shareable_approved",
  "private_local_backup",
  "authorized_student_subset",
]);

export type BankBundleCommand =
  | {
    op: "export";
    dir: string;
    mode: BundlePrivacyMode;
    questionIds?: string[];
    authorizedStudentIds?: string[];
    shortlistSessionIds?: string[];
  }
  | { op: "verify"; dir: string }
  | { op: "restore"; dir: string };

const USAGE =
  "用法: bank:bundle export <dir> [--mode shareable_approved|private_local_backup|authorized_student_subset] [--question-ids id1,id2] [--authorized-student-ids s1,s2] [--shortlist-session-ids sess1] | verify <dir> | restore <dir>";

function splitCommaIds(raw: string, flagName: string): string[] {
  const value = raw.trim();
  if (!value) throw new Error(`${flagName} 不能为空`);
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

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
    let mode: BundlePrivacyMode = "shareable_approved";
    const questionIds: string[] = [];
    const authorizedStudentIds: string[] = [];
    const shortlistSessionIds: string[] = [];

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i] ?? "";
      if (arg === "--mode") {
        const value = (rest[i + 1] ?? "").trim() as BundlePrivacyMode;
        if (!VALID_MODES.has(value)) {
          throw new Error(`--mode 无效: ${value}。${USAGE}`);
        }
        mode = value;
        i += 1;
      } else if (arg.startsWith("--mode=")) {
        const value = arg.slice("--mode=".length).trim() as BundlePrivacyMode;
        if (!VALID_MODES.has(value)) {
          throw new Error(`--mode 无效: ${value}。${USAGE}`);
        }
        mode = value;
      } else if (arg === "--question-ids") {
        questionIds.push(...splitCommaIds(rest[i + 1] ?? "", "--question-ids"));
        i += 1;
      } else if (arg.startsWith("--question-ids=")) {
        questionIds.push(...splitCommaIds(arg.slice("--question-ids=".length), "--question-ids"));
      } else if (arg === "--authorized-student-ids") {
        authorizedStudentIds.push(...splitCommaIds(rest[i + 1] ?? "", "--authorized-student-ids"));
        i += 1;
      } else if (arg.startsWith("--authorized-student-ids=")) {
        authorizedStudentIds.push(...splitCommaIds(arg.slice("--authorized-student-ids=".length), "--authorized-student-ids"));
      } else if (arg === "--shortlist-session-ids") {
        shortlistSessionIds.push(...splitCommaIds(rest[i + 1] ?? "", "--shortlist-session-ids"));
        i += 1;
      } else if (arg.startsWith("--shortlist-session-ids=")) {
        shortlistSessionIds.push(...splitCommaIds(arg.slice("--shortlist-session-ids=".length), "--shortlist-session-ids"));
      } else {
        throw new Error(`未知参数: ${arg}。${USAGE}`);
      }
    }
    return {
      op: "export",
      dir,
      mode,
      ...(questionIds.length > 0 ? { questionIds: Array.from(new Set(questionIds)) } : {}),
      ...(authorizedStudentIds.length > 0 ? { authorizedStudentIds: Array.from(new Set(authorizedStudentIds)) } : {}),
      ...(shortlistSessionIds.length > 0 ? { shortlistSessionIds: Array.from(new Set(shortlistSessionIds)) } : {}),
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
        mode: cmd.mode,
        questionIds: cmd.questionIds,
        authorizedStudentIds: cmd.authorizedStudentIds,
        includeShortlistSessionIds: cmd.shortlistSessionIds,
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
        console.error(JSON.stringify({
          missingFiles: error.missingFiles,
          policyViolations: error.policyViolations,
        }, null, 2));
      } else if (error instanceof ShareableExportBlockedError) {
        console.error(error.message);
        console.error(JSON.stringify({
          heldForManualReview: error.heldForManualReview,
        }, null, 2));
      } else {
        console.error(error instanceof Error ? error.message : String(error));
      }
      process.exitCode = 1;
    });
}
