import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { readQuestionAsset } from "./question-asset-storage";
import { getSessionQuestionShortlist } from "./question-response-service";
import { ServiceError } from "./service-error";

export async function bankWord(payload: unknown) {
  const { mode, ids } = z
    .object({
      mode: z.enum(["teacher", "student"]),
      ids: z.array(z.string()).min(1).max(100),
    })
    .parse(payload);
  const items: Record<string, unknown>[] = [];
  let size = 0;
  for (const questionId of ids) {
    const question = await prisma.question.findUnique({
      where: { id: questionId },
    });
    if (!question?.currentVersionId) throw new ServiceError("题目不存在", 404);
    const v = await prisma.questionVersion.findFirstOrThrow({
      where: { questionId, id: question.currentVersionId },
    });
    const entry = await prisma.bankIntake.findUnique({ where: { questionId } });
    const raw = JSON.parse(entry?.originalJson || "{}");
    const diagrams: string[] = JSON.parse(v.diagramAssetIdsJson);
    const images: Record<string, string> = Object.create(null);
    const refs: Array<{ id: string; ref: string }> = JSON.parse(
      entry?.imagesJson || "[]",
    );
    let stem = [v.sharedStemText, v.stemText].filter(Boolean).join("\n");
    for (const id of [v.originalImageAssetId, ...diagrams]) {
      if (!id) continue;
      const keys = refs.filter((r) => r.id === id).map((r) => r.ref);
      if (!keys.length) {
        if (mode === "student" && entry) continue;
        keys.push(id);
        stem += "\n![](" + id + ")";
      }
      const { asset, buffer } = await readQuestionAsset(id);
      if (
        asset.assetKind === "response_crop" ||
        !asset.mimeType.startsWith("image/")
      )
        throw new ServiceError("题图无效", 400);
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
  return bankWord({
    mode: parsed.mode,
    ids: shortlist.items.map((entry) => entry.item.questionId),
  });
}
