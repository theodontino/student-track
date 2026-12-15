import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  ensureBmpDisplayDerivative,
  findDisplayDerivativeForAsset,
  isBmpMimeType,
  QuestionAssetFileMissingError,
  QuestionAssetNotFoundError,
  readQuestionAsset,
} from "./question-asset-storage";
import { getSessionQuestionShortlist } from "./question-response-service";
import { ServiceError } from "./service-error";

const WordTargetSchema = z.object({
  questionId: z.string(),
  versionId: z.string().nullable().optional(),
});

const BankWordTargetsSchema = z.object({
  mode: z.enum(["teacher", "student"]),
  targets: z.array(WordTargetSchema).min(1).max(100),
});

async function loadQuestionImageAsset(assetId: string): Promise<Buffer> {
  try {
    const { asset, buffer } = await readQuestionAsset(assetId);
    if (
      asset.assetKind === "response_crop" ||
      !asset.mimeType.startsWith("image/")
    ) {
      throw new ServiceError(`缺少或无效的题图资产: ${assetId}`, 400);
    }
    if (isBmpMimeType(asset.mimeType)) {
      const existingDeriv = await findDisplayDerivativeForAsset(assetId);
      if (existingDeriv) {
        return existingDeriv.buffer;
      }
      const derivResult = await ensureBmpDisplayDerivative(assetId);
      if (derivResult.status !== "ready") {
        throw new ServiceError(
          `BMP 题图转换失败，无法导出: ${assetId} (${derivResult.reason})`,
          400,
        );
      }
      const loaded = await readQuestionAsset(derivResult.derivativeAsset.id);
      return loaded.buffer;
    }
    return buffer;
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (
      error instanceof QuestionAssetNotFoundError ||
      error instanceof QuestionAssetFileMissingError
    ) {
      throw new ServiceError(`缺少或无效的题图资产: ${assetId}`, 400);
    }
    throw error;
  }
}

/** Export specific question versions (or each question's current version) to Word. */
export async function bankWordForTargets(payload: unknown): Promise<Buffer> {
  const { mode, targets } = BankWordTargetsSchema.parse(payload);
  const items: Record<string, unknown>[] = [];
  let size = 0;
  for (const target of targets) {
    const { questionId } = target;
    const question = await prisma.question.findUnique({
      where: { id: questionId },
    });
    if (!question) throw new ServiceError("题目不存在", 404);
    const resolvedVersionId = target.versionId ?? question.currentVersionId;
    if (!resolvedVersionId) throw new ServiceError("题目不存在", 404);
    const v = await prisma.questionVersion.findFirst({
      where: { id: resolvedVersionId, questionId },
    });
    if (!v) {
      throw new ServiceError("指定的题目版本不存在或不属于该题目", 404);
    }
    const entry = await prisma.bankIntake.findUnique({ where: { questionId } });
    const raw = JSON.parse(entry?.originalJson || "{}");
    const diagrams: string[] = JSON.parse(v.diagramAssetIdsJson);
    const diagramSet = new Set(diagrams.filter(Boolean));
    const orderedAssetIds: string[] = [];
    const seenAssetIds = new Set<string>();
    for (const candidateId of [v.originalImageAssetId, ...diagrams]) {
      if (!candidateId || seenAssetIds.has(candidateId)) continue;
      seenAssetIds.add(candidateId);
      orderedAssetIds.push(candidateId);
    }
    const images: Record<string, string> = Object.create(null);
    const refs: Array<{ id: string; ref: string }> = JSON.parse(
      entry?.imagesJson || "[]",
    );
    let stem = [v.sharedStemText, v.stemText].filter(Boolean).join("\n");
    for (const id of orderedAssetIds) {
      const keys = refs.filter((r) => r.id === id).map((r) => r.ref);
      const isRequiredDiagram = diagramSet.has(id);
      if (!keys.length) {
        if (
          id === v.originalImageAssetId &&
          !isRequiredDiagram &&
          mode === "student" &&
          entry
        ) {
          continue;
        }
        keys.push(id);
        stem += "\n![](" + id + ")";
      }
      const buffer = await loadQuestionImageAsset(id);
      size += buffer.length * keys.length;
      if (size > 40000000) throw new ServiceError("请分批导出", 400);
      for (const key of keys) images[key] = buffer.toString("base64");
    }
    const options = JSON.parse(v.optionsJson).map((text: string) => {
      const m = text.match(/^([A-Za-z])[.．、]\s*([\s\S]*)$/);
      return { key: m?.[1] || "", text: m?.[2] || text };
    });
    items.push({
      stem,
      options,
      images,
      q_type: raw.q_type || "练习",
      ...(mode === "teacher"
        ? { answer: v.answerText, analysis: v.analysisText }
        : {}),
    });
  }
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      "python3",
      [path.join(process.cwd(), "scripts/bank-word.py")],
      { timeout: 60000, stdio: ["pipe", "pipe", "ignore"] },
    );
    const buffers: Buffer[] = [];
    child.stdout.on("data", (b) => buffers.push(b));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(buffers))
        : reject(Error("Word export failed")),
    );
    child.stdin.end(JSON.stringify({ mode, items }));
  });
}

export async function bankWord(payload: unknown) {
  const { mode, ids } = z
    .object({
      mode: z.enum(["teacher", "student"]),
      ids: z.array(z.string()).min(1).max(100),
    })
    .parse(payload);
  return bankWordForTargets({
    mode,
    targets: ids.map((id) => ({ questionId: id, versionId: null })),
  });
}

const ShortlistWordInputSchema = z.object({
  targetSessionId: z.string().trim().min(1, "课次 ID 不能为空"),
  mode: z.enum(["teacher", "student"]),
});

/** Export active shortlisted questions for a session in exact shortlist order. */
export async function exportSessionShortlistWord(
  targetSessionId: string,
  mode: "student" | "teacher",
): Promise<Buffer> {
  const parsed = ShortlistWordInputSchema.parse({ targetSessionId, mode });
  const shortlist = await getSessionQuestionShortlist(parsed.targetSessionId);
  if (shortlist.items.length === 0) {
    throw new ServiceError("该课次备选清单为空，无法导出 Word", 400);
  }
  return bankWordForTargets({
    mode: parsed.mode,
    targets: shortlist.items.map((entry) => ({
      questionId: entry.item.questionId,
      versionId: entry.item.pinnedVersionId,
    })),
  });
}
