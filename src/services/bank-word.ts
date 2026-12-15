import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import type { QuestionVersionDto } from "@/lib/contracts/question-bank";
import { detectStudentAnswerLeakMarkers } from "@/lib/question-bank/paper-parser";
import { isImageBasedPrompt } from "@/lib/question-bank/semantic-ir";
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
  paperTitle: z.string().trim().min(1).max(200).optional(),
  lesson: z.object({
    title: z.string().trim().min(1),
    goal: z.string().trim().min(1),
    walkMinutes: z.number().int().nonnegative().optional(),
    carryMinutes: z.number().int().nonnegative().optional(),
    activities: z.array(z.object({
      role: z.string().trim().min(1),
      minutes: z.number().int().positive(),
      instruction: z.string().trim(),
    })).max(100),
  }).optional(),
}).refine(
  ({ targets, lesson }) => !lesson || targets.length === lesson.activities.length,
  { message: "教学环节必须与导出题目逐一对应", path: ["lesson", "activities"] },
);

const DISALLOWED_STUDENT_PROMPT_ASSET_KINDS = new Set([
  "response_crop",
  "page_raster",
  "source_material",
]);
const UNRESOLVED_FORMULA_PLACEHOLDER_RE = /\[(?:FORMULA|UNRECOVERABLE_FORMULA)\]/i;
const UNRESOLVED_STUDENT_IMAGE_PLACEHOLDER_RE = /\[(?:IMAGE|原图|SEE_IMAGE|OCR待补)\]/i;

function matchesAssetImageTarget(
  targetPart: string | null,
  assetId: string,
  isOriginal: boolean,
  totalAssetCount: number,
): boolean {
  return (
    targetPart === assetId ||
    (isOriginal && targetPart === "original_image") ||
    (totalAssetCount === 1 && !targetPart)
  );
}

function assertVerifiedStudentPromptOriginalAsset(params: {
  assetId: string;
  assetRecord: { id: string; assetKind: string; mimeType: string } | undefined;
  activeImageAnns: Array<{
    targetPart: string | null;
    source: string;
    tag: string;
    description: string | null;
  }>;
  isOriginal: boolean;
  totalAssetCount: number;
}): void {
  const { assetId, assetRecord, activeImageAnns, isOriginal, totalAssetCount } = params;
  if (!assetRecord) {
    throw new ServiceError(`缺少或无效的题图资产: ${assetId}`, 400);
  }
  if (DISALLOWED_STUDENT_PROMPT_ASSET_KINDS.has(assetRecord.assetKind)) {
    throw new ServiceError(
      `学生讲义禁止直接嵌入原卷整页或作答裁剪资产 (${assetRecord.assetKind}): ${assetId}`,
      400,
    );
  }
  const teacherAnns = activeImageAnns.filter(
    (a) =>
      a.source === "teacher" &&
      matchesAssetImageTarget(a.targetPart, assetId, isOriginal, totalAssetCount),
  );
  const picked = teacherAnns[teacherAnns.length - 1] ?? null;
  if (!picked) {
    throw new ServiceError(
      `学生讲义所需题图缺少教师核验的图意标注: ${assetId}`,
      400,
    );
  }
  if (picked.tag === "unreadable_diagram") {
    throw new ServiceError(
      `题图被标记为不可辨识，无法导出学生讲义: ${assetId}`,
      400,
    );
  }
  if (picked.tag === "verified_diagram") {
    if (!picked.description?.trim()) {
      throw new ServiceError(
        `教师已核验题图缺少图意描述，无法导出学生讲义: ${assetId}`,
        400,
      );
    }
    return;
  }
  if (picked.tag !== "decorative_diagram") {
    throw new ServiceError(
      `学生讲义所需题图标注状态无效 (${picked.tag}): ${assetId}`,
      400,
    );
  }
}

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
  const { mode, targets, lesson, paperTitle } = BankWordTargetsSchema.parse(payload);
  if (lesson && paperTitle) throw new ServiceError("独立试卷不能携带伪课堂安排", 400);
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
    const parsedOptions: string[] = JSON.parse(v.optionsJson);
    const vDto: QuestionVersionDto = {
      id: v.id,
      questionId: v.questionId,
      versionNumber: v.versionNumber,
      changeKind: v.changeKind as QuestionVersionDto["changeKind"],
      sharedStemText: v.sharedStemText,
      stemText: v.stemText,
      options: parsedOptions,
      answerText: v.answerText,
      analysisText: v.analysisText,
      analysisStatus: v.analysisStatus as QuestionVersionDto["analysisStatus"],
      originalImageAssetId: v.originalImageAssetId,
      diagramAssetIds: diagrams,
      createdBy: v.createdBy as QuestionVersionDto["createdBy"],
      changeNote: v.changeNote,
      createdAt: v.createdAt.toISOString(),
    };
    const imagePrompt = isImageBasedPrompt(vDto);
    const [activeImageAnns, assetRecords] = await Promise.all([
      prisma.questionAnnotation.findMany({
        where: {
          questionVersionId: v.id,
          dimension: "image_semantics",
          isActive: true,
        },
        orderBy: { createdAt: "asc" },
        select: {
          targetPart: true,
          source: true,
          tag: true,
          description: true,
        },
      }),
      orderedAssetIds.length > 0
        ? prisma.questionAsset.findMany({
            where: { id: { in: orderedAssetIds } },
            select: { id: true, assetKind: true, mimeType: true },
          })
        : Promise.resolve([]),
    ]);
    const assetRecordMap = new Map(assetRecords.map((a) => [a.id, a]));
    for (const id of orderedAssetIds) {
      const keys = refs.filter((r) => r.id === id).map((r) => r.ref);
      const isRequiredDiagram = diagramSet.has(id);
      const isOriginal = id === v.originalImageAssetId;
      const keysReferencedInStem = keys.some((k) => stem.includes(k));
      if (isOriginal && !isRequiredDiagram && !imagePrompt && !keysReferencedInStem) {
        if (mode === "student") {
          continue;
        }
      } else if (mode === "student") {
        // image_semantics verifies diagram readability and clean prompt assets
        // (blocking response_crop/page_raster/source_material), not automated detection
        // of handwritten answers on raw scans — teachers verify clean crop quality on confirmation.
        const assetRecord = assetRecordMap.get(id);
        if (!assetRecord) {
          throw new ServiceError(`缺少或无效的题图资产: ${id}`, 400);
        }
        if (DISALLOWED_STUDENT_PROMPT_ASSET_KINDS.has(assetRecord.assetKind)) {
          throw new ServiceError(
            `学生讲义禁止直接嵌入原卷整页或作答裁剪资产 (${assetRecord.assetKind}): ${id}`,
            400,
          );
        }
        const matchingImageAnns = activeImageAnns.filter((a) =>
          matchesAssetImageTarget(
            a.targetPart,
            id,
            isOriginal,
            orderedAssetIds.length,
          ),
        );
        if (matchingImageAnns.some((a) => a.tag === "unreadable_diagram")) {
          throw new ServiceError(
            `题图被标记为不可辨识，无法导出学生讲义: ${id}`,
            400,
          );
        }
        if (isOriginal || (lesson && assetRecord.assetKind === "question_crop")) {
          assertVerifiedStudentPromptOriginalAsset({
            assetId: id,
            assetRecord,
            activeImageAnns,
            isOriginal,
            totalAssetCount: orderedAssetIds.length,
          });
        }
      }
      if (!keys.length) {
        keys.push(id);
        const replaced = imagePrompt
          ? stem.replace(/\[(?:IMAGE|原图|SEE_IMAGE)\]/gi, `![](${id})`)
          : stem;
        stem = replaced !== stem ? replaced : `${stem}\n![](${id})`;
      }
      const buffer = await loadQuestionImageAsset(id);
      size += buffer.length * keys.length;
      if (size > 40000000) throw new ServiceError("请分批导出", 400);
      for (const key of keys) images[key] = buffer.toString("base64");
    }
    const options = parsedOptions.map((text: string) => {
      const m = text.match(/^([A-Za-z])[.．、]\s*([\s\S]*)$/);
      return { key: m?.[1] || "", text: m?.[2] || text };
    });
    const visibleStemAndOptions = [
      ...(lesson ? [lesson.title, ...(mode === "teacher" ? [lesson.goal] : [])] : paperTitle ? [paperTitle] : []),
      stem,
      ...options.map((o: { text: string }) => o.text),
    ].join("\n");
    if ((mode === "student" || lesson || paperTitle) && UNRESOLVED_FORMULA_PLACEHOLDER_RE.test(visibleStemAndOptions)) {
      throw new ServiceError("题目包含未识别公式占位符，无法导出 Word", 400);
    }
    if (
      mode === "student" &&
      UNRESOLVED_STUDENT_IMAGE_PLACEHOLDER_RE.test(
        [lesson?.title || paperTitle || "", stem, ...options.map((o: { text: string }) => o.text)].join("\n"),
      )
    ) {
      throw new ServiceError("学生讲义仍含未解析图片或待补占位符，无法导出 Word", 400);
    }
    if((lesson||paperTitle)&&mode==="student"){
      const visible=[lesson?.title??paperTitle??"",stem,...options.map((o:{text:string})=>o.text),raw.q_type||""].join("\n");
      if(detectStudentAnswerLeakMarkers(visible).length||/【(?:参考答案|答案|解析|教师批注|学生姓名|教师提示)】/.test(visible))throw new ServiceError("学生材料疑含答案或私人批注，请检查题面和标题",400);
    }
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
      { timeout: 60000, stdio: ["pipe", "pipe", "pipe"] },
    );
    const buffers: Buffer[] = [];
    const errBuffers: Buffer[] = [];
    child.stdout.on("data", (b) => buffers.push(b));
    child.stderr.on("data", (b) => errBuffers.push(b));
    child.on("error", reject);
    child.stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EPIPE") reject(err);
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(buffers));
        return;
      }
      const rawErr = Buffer.concat(errBuffers).toString("utf8").trim();
      const stderrSummary =
        rawErr.split(/\r?\n/).filter(Boolean).pop()?.slice(0, 300) ||
        `exit=${code ?? "unknown"}`;
      reject(new ServiceError(`Word 导出失败（不可交付）: ${stderrSummary}`, 400));
    });
    // Keep teacher-only lesson fields out of the student renderer entirely.
    const visibleLesson = lesson && mode === "student" ? { title: lesson.title } : lesson;
    child.stdin.end(JSON.stringify({ mode, items, lesson: visibleLesson, paperTitle }));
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
