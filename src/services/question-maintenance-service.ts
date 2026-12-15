import {
  AnnotationSourceSchema,
  type AnnotationSource,
  type QuestionDetailDto,
  type QuestionVersionDto,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import {
  assertCleanQuestionContent,
  getQuestionDetail,
} from "@/services/question-capture-service";
import { ServiceError } from "@/services/service-error";

export type DuplicateResolutionDecision =
  | "merge_appearances"
  | "link_as_adaptation"
  | "keep_separate";

export interface DuplicateCandidateAppearanceSummary {
  id: string;
  materialId: string;
  materialTitle: string;
  questionNo: string;
  pageStart: number | null;
  pageEnd: number | null;
  locatorFingerprint: string;
}

export interface DuplicateCandidateSide {
  questionId: string;
  currentVersionId: string | null;
  parentQuestionId: string | null;
  level: string;
  stemText: string;
  sharedStemText: string | null;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
  appearances: DuplicateCandidateAppearanceSummary[];
  usageCount: number;
  responseCount: number;
}

export interface DuplicateQuestionPair {
  pairKey: string;
  similarityScore: number;
  sameAnswer: boolean;
  left: DuplicateCandidateSide;
  right: DuplicateCandidateSide;
  differenceSummary: string;
}

export interface FindDuplicateQuestionCandidatesInput {
  questionId?: string;
  materialId?: string;
  minSimilarity?: number;
  limit?: number;
}

export interface FindDuplicateQuestionCandidatesResult {
  candidates: DuplicateQuestionPair[];
  total: number;
  minSimilarity: number;
}

const PUNCTUATION_NORMALIZE_RE = /[。．｡]/g;
const COMMA_NORMALIZE_RE = /[，、､]/g;
const COLON_NORMALIZE_RE = /[：∶]/g;
const LEADING_QUESTION_NO_RE = /^(?:第\s*\d{1,4}\s*题[：:.、\s]*|\(\s*\d{1,4}\s*\)[.、\s]*|\d{1,4}\s*[.、:：)\]]\s*)+/;

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function normalizeAnnotationKey(value: string): string {
  return value.trim().normalize("NFKC");
}

function normalizeAnswerForCompare(answer: string | null | undefined): string {
  if (!answer) return "";
  return answer
    .normalize("NFKC")
    .replace(PUNCTUATION_NORMALIZE_RE, ".")
    .replace(COMMA_NORMALIZE_RE, ",")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeTextForDuplicateComparison(text: string, stripLeadingQuestionNo = false): string {
  let normalized = text
    .normalize("NFKC")
    .replace(PUNCTUATION_NORMALIZE_RE, ".")
    .replace(COMMA_NORMALIZE_RE, ",")
    .replace(COLON_NORMALIZE_RE, ":")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  if (stripLeadingQuestionNo) {
    normalized = normalized.replace(LEADING_QUESTION_NO_RE, "").trim();
  }

  return normalized.toLowerCase();
}

function buildCharNGrams(text: string): Set<string> {
  const grams = new Set<string>();
  const chars = Array.from(text);
  if (chars.length === 0) return grams;
  if (chars.length >= 3) {
    for (let i = 0; i <= chars.length - 3; i += 1) {
      grams.add(chars.slice(i, i + 3).join(""));
    }
    return grams;
  }
  if (chars.length === 2) {
    grams.add(chars.join(""));
    return grams;
  }
  grams.add(chars[0]!);
  return grams;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const gram of a) {
    if (b.has(gram)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return Math.round((intersection / union) * 10_000) / 10_000;
}

function buildComparisonText(side: {
  sharedStemText: string | null;
  stemText: string;
  options: string[];
}): string {
  const parts: string[] = [];
  if (side.sharedStemText && side.sharedStemText.trim()) {
    parts.push(normalizeTextForDuplicateComparison(side.sharedStemText, false));
  }
  parts.push(normalizeTextForDuplicateComparison(side.stemText, true));
  for (const option of side.options) {
    const normOption = normalizeTextForDuplicateComparison(option, false);
    if (normOption) parts.push(normOption);
  }
  return parts.filter(Boolean).join(" ");
}

function summarizePairDifferences(left: DuplicateCandidateSide, right: DuplicateCandidateSide): string {
  const diffs: string[] = [];
  const leftStem = normalizeTextForDuplicateComparison(left.stemText, true);
  const rightStem = normalizeTextForDuplicateComparison(right.stemText, true);
  if (leftStem !== rightStem) {
    diffs.push("题干措辞有差异");
  }
  if ((left.sharedStemText ?? "").trim() !== (right.sharedStemText ?? "").trim()) {
    diffs.push("共用题干不同");
  }
  const leftOpts = left.options.map((o) => normalizeTextForDuplicateComparison(o)).join("|");
  const rightOpts = right.options.map((o) => normalizeTextForDuplicateComparison(o)).join("|");
  if (leftOpts !== rightOpts) {
    diffs.push("选项不同");
  }
  const leftAns = normalizeAnswerForCompare(left.answerText);
  const rightAns = normalizeAnswerForCompare(right.answerText);
  if (leftAns !== rightAns) {
    diffs.push("参考答案不同");
  }
  if ((left.analysisText ?? "").trim() !== (right.analysisText ?? "").trim()) {
    diffs.push("解析文本不同");
  }
  return diffs.length > 0 ? diffs.join("；") : "题面与答案一致，仅出处或题号不同";
}

export async function findDuplicateQuestionCandidates(
  input: FindDuplicateQuestionCandidatesInput = {},
): Promise<FindDuplicateQuestionCandidatesResult> {
  const minSimilarity = input.minSimilarity ?? 0.6;
  if (!Number.isFinite(minSimilarity) || minSimilarity < 0 || minSimilarity > 1) {
    throw new ServiceError("minSimilarity 必须在 0 到 1 之间", 400);
  }
  const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? 20)), 100);

  if (input.questionId) {
    const target = await prisma.question.findUnique({
      where: { id: input.questionId },
      select: { id: true },
    });
    if (!target) {
      throw new ServiceError(`题目不存在: ${input.questionId}`, 404);
    }
  }
  if (input.materialId) {
    const mat = await prisma.sourceMaterial.findUnique({
      where: { id: input.materialId },
      select: { id: true },
    });
    if (!mat) {
      throw new ServiceError(`试卷材料不存在: ${input.materialId}`, 404);
    }
  }

  const questions = await prisma.question.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      versions: { orderBy: { versionNumber: "desc" } },
      appearances: {
        include: { material: { select: { title: true } } },
        orderBy: { createdAt: "asc" },
      },
      annotations: {
        where: { isActive: true, dimension: "duplicate_review", tag: "kept_separate" },
        select: { description: true },
      },
      _count: { select: { usageRecords: true, responses: true } },
    },
  });

  const prepared = questions
    .map((q) => {
      const currentVersion =
        q.versions.find((v) => v.id === q.currentVersionId) ?? q.versions[0] ?? null;
      if (!currentVersion) return null;
      const options = parseStringArray(currentVersion.optionsJson);
      const side: DuplicateCandidateSide = {
        questionId: q.id,
        currentVersionId: q.currentVersionId,
        parentQuestionId: q.parentQuestionId,
        level: q.level,
        stemText: currentVersion.stemText,
        sharedStemText: currentVersion.sharedStemText,
        options,
        answerText: currentVersion.answerText,
        analysisText: currentVersion.analysisText,
        appearances: q.appearances.map((a) => ({
          id: a.id,
          materialId: a.materialId,
          materialTitle: a.material.title,
          questionNo: a.questionNo,
          pageStart: a.pageStart,
          pageEnd: a.pageEnd,
          locatorFingerprint: a.locatorFingerprint,
        })),
        usageCount: q._count.usageRecords,
        responseCount: q._count.responses,
      };
      const grams = buildCharNGrams(buildComparisonText(side));
      const keptSeparatePartners = new Set(
        q.annotations
          .map((ann) => ann.description?.trim())
          .filter((partnerId): partnerId is string => Boolean(partnerId)),
      );
      const materialIds = new Set(q.appearances.map((a) => a.materialId));
      return { side, grams, keptSeparatePartners, materialIds };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const pairs: DuplicateQuestionPair[] = [];
  for (let i = 0; i < prepared.length; i += 1) {
    const a = prepared[i]!;
    for (let j = i + 1; j < prepared.length; j += 1) {
      const b = prepared[j]!;
      if (input.questionId && a.side.questionId !== input.questionId && b.side.questionId !== input.questionId) {
        continue;
      }
      if (input.materialId && !a.materialIds.has(input.materialId) && !b.materialIds.has(input.materialId)) {
        continue;
      }
      if (
        a.side.parentQuestionId === b.side.questionId
        || b.side.parentQuestionId === a.side.questionId
      ) {
        continue;
      }
      if (
        a.keptSeparatePartners.has(b.side.questionId)
        || b.keptSeparatePartners.has(a.side.questionId)
      ) {
        continue;
      }
      const similarityScore = jaccardSimilarity(a.grams, b.grams);
      if (similarityScore < minSimilarity) continue;

      const leftAns = normalizeAnswerForCompare(a.side.answerText);
      const rightAns = normalizeAnswerForCompare(b.side.answerText);
      const sameAnswer = leftAns.length > 0 && leftAns === rightAns;
      const pairKey = [a.side.questionId, b.side.questionId].sort().join("::");
      pairs.push({
        pairKey,
        similarityScore,
        sameAnswer,
        left: a.side,
        right: b.side,
        differenceSummary: summarizePairDifferences(a.side, b.side),
      });
    }
  }

  pairs.sort((x, y) => {
    if (y.similarityScore !== x.similarityScore) return y.similarityScore - x.similarityScore;
    return x.pairKey.localeCompare(y.pairKey);
  });

  return {
    candidates: pairs.slice(0, limit),
    total: pairs.length,
    minSimilarity,
  };
}

export interface ResolveDuplicateCandidateInput {
  keepQuestionId: string;
  mergeQuestionId: string;
  decision: DuplicateResolutionDecision;
  teacherConfirmed: boolean;
  note?: string | null;
}

export interface ResolveDuplicateCandidateResult {
  decision: DuplicateResolutionDecision;
  keepQuestionId: string;
  mergeQuestionId: string;
  mergedAppearanceCount?: number;
  deduplicatedAppearanceCount?: number;
  reparentedVersionCount?: number;
  movedResponseCount?: number;
  movedUsageCount?: number;
  mergedShortlistCount?: number;
  copiedAnnotationCount?: number;
  parentQuestionId?: string;
  annotationIds?: string[];
  question?: QuestionDetailDto | null;
}

export async function resolveDuplicateCandidate(
  input: ResolveDuplicateCandidateInput,
): Promise<ResolveDuplicateCandidateResult> {
  if (input.teacherConfirmed !== true) {
    throw new ServiceError("重复题处理必须经过教师确认（teacherConfirmed: true）", 400);
  }
  if (input.keepQuestionId === input.mergeQuestionId) {
    throw new ServiceError("keepQuestionId 与 mergeQuestionId 不能相同", 400);
  }

  const trimmedNote = input.note?.trim() || null;

  const result = await prisma.$transaction(async (tx) => {
    const [keepQ, mergeQ] = await Promise.all([
      tx.question.findUnique({ where: { id: input.keepQuestionId } }),
      tx.question.findUnique({ where: { id: input.mergeQuestionId } }),
    ]);
    if (!keepQ) throw new ServiceError(`保留题目不存在: ${input.keepQuestionId}`, 404);
    if (!mergeQ) throw new ServiceError(`待处理题目不存在: ${input.mergeQuestionId}`, 404);

    if (input.decision === "link_as_adaptation") {
      const visited = new Set<string>([keepQ.id]);
      let cursor: string | null = keepQ.parentQuestionId;
      for (let depth = 0; depth < 50 && cursor; depth += 1) {
        if (cursor === mergeQ.id) {
          throw new ServiceError("不能形成循环改编谱系", 409);
        }
        if (visited.has(cursor)) break;
        visited.add(cursor);
        const parent = await tx.question.findUnique({
          where: { id: cursor },
          select: { parentQuestionId: true },
        });
        cursor = parent?.parentQuestionId ?? null;
      }

      await tx.question.update({
        where: { id: mergeQ.id },
        data: { parentQuestionId: keepQ.id },
      });

      const annotationIds: string[] = [];
      if (trimmedNote) {
        const createdAnn = await tx.questionAnnotation.create({
          data: {
            questionId: mergeQ.id,
            dimension: "duplicate_review",
            tag: "linked_adaptation",
            description: keepQ.id,
            evidence: trimmedNote,
            source: "teacher",
            isActive: true,
          },
        });
        annotationIds.push(createdAnn.id);
      }

      return {
        decision: input.decision,
        keepQuestionId: keepQ.id,
        mergeQuestionId: mergeQ.id,
        parentQuestionId: keepQ.id,
        ...(annotationIds.length > 0 ? { annotationIds } : {}),
      } satisfies ResolveDuplicateCandidateResult;
    }

    if (input.decision === "keep_separate") {
      const pairs: Array<{ questionId: string; partnerId: string }> = [
        { questionId: keepQ.id, partnerId: mergeQ.id },
        { questionId: mergeQ.id, partnerId: keepQ.id },
      ];
      const annotationIds: string[] = [];
      for (const pair of pairs) {
        const existing = await tx.questionAnnotation.findFirst({
          where: {
            questionId: pair.questionId,
            dimension: "duplicate_review",
            tag: "kept_separate",
            description: pair.partnerId,
            isActive: true,
          },
          select: { id: true },
        });
        if (existing) {
          annotationIds.push(existing.id);
        } else {
          const created = await tx.questionAnnotation.create({
            data: {
              questionId: pair.questionId,
              dimension: "duplicate_review",
              tag: "kept_separate",
              description: pair.partnerId,
              evidence: trimmedNote,
              source: "teacher",
              isActive: true,
            },
          });
          annotationIds.push(created.id);
        }
      }
      return {
        decision: input.decision,
        keepQuestionId: keepQ.id,
        mergeQuestionId: mergeQ.id,
        annotationIds,
      } satisfies ResolveDuplicateCandidateResult;
    }

    // merge_appearances: preserve all evidence, versions, responses, usages, shortlists, annotations
    const [keepAppearances, mergeAppearances] = await Promise.all([
      tx.questionSourceAppearance.findMany({ where: { questionId: keepQ.id } }),
      tx.questionSourceAppearance.findMany({ where: { questionId: mergeQ.id } }),
    ]);
    const keepAppMap = new Map(
      keepAppearances.map((a) => [`${a.materialId}::${a.locatorFingerprint}`, a]),
    );
    let mergedAppearanceCount = 0;
    let deduplicatedAppearanceCount = 0;

    for (const ma of mergeAppearances) {
      const key = `${ma.materialId}::${ma.locatorFingerprint}`;
      const match = keepAppMap.get(key);
      if (match) {
        await tx.studentQuestionResponse.updateMany({
          where: { sourceAppearanceId: ma.id },
          data: { sourceAppearanceId: match.id },
        });
        await tx.questionSourceAppearance.delete({ where: { id: ma.id } });
        deduplicatedAppearanceCount += 1;
      } else {
        await tx.questionSourceAppearance.update({
          where: { id: ma.id },
          data: { questionId: keepQ.id },
        });
        mergedAppearanceCount += 1;
      }
    }

    const [keepVersions, mergeVersions] = await Promise.all([
      tx.questionVersion.findMany({ where: { questionId: keepQ.id }, select: { id: true, versionNumber: true } }),
      tx.questionVersion.findMany({ where: { questionId: mergeQ.id }, orderBy: { versionNumber: "asc" } }),
    ]);
    const keepMaxVersionNumber = keepVersions.reduce((max, v) => Math.max(max, v.versionNumber), 0);
    for (const mv of mergeVersions) {
      await tx.questionVersion.update({
        where: { id: mv.id },
        data: {
          questionId: keepQ.id,
          versionNumber: mv.versionNumber + keepMaxVersionNumber,
        },
      });
    }

    const movedResponses = await tx.studentQuestionResponse.updateMany({
      where: { questionId: mergeQ.id },
      data: { questionId: keepQ.id },
    });

    const movedUsages = await tx.questionUsageRecord.updateMany({
      where: { questionId: mergeQ.id },
      data: { questionId: keepQ.id },
    });

    const [keepShortlists, mergeShortlists] = await Promise.all([
      tx.lessonQuestionShortlistItem.findMany({ where: { questionId: keepQ.id } }),
      tx.lessonQuestionShortlistItem.findMany({ where: { questionId: mergeQ.id } }),
    ]);
    const keepShortlistMap = new Map(keepShortlists.map((item) => [item.targetSessionId, item]));
    let mergedShortlistCount = 0;
    for (const ms of mergeShortlists) {
      const ks = keepShortlistMap.get(ms.targetSessionId);
      if (!ks) {
        await tx.lessonQuestionShortlistItem.update({
          where: { id: ms.id },
          data: { questionId: keepQ.id },
        });
        mergedShortlistCount += 1;
      } else {
        if (ks.status === "removed" && ms.status === "shortlisted") {
          await tx.lessonQuestionShortlistItem.update({
            where: { id: ks.id },
            data: {
              status: "shortlisted",
              pinnedVersionId: ms.pinnedVersionId ?? ks.pinnedVersionId,
              selectionReason: ms.selectionReason ?? ks.selectionReason,
              selectionSourceRef: ms.selectionSourceRef ?? ks.selectionSourceRef,
            },
          });
        }
        await tx.lessonQuestionShortlistItem.delete({ where: { id: ms.id } });
      }
    }

    const [keepActiveAnns, mergeAnns] = await Promise.all([
      tx.questionAnnotation.findMany({ where: { questionId: keepQ.id, isActive: true } }),
      tx.questionAnnotation.findMany({ where: { questionId: mergeQ.id }, orderBy: { createdAt: "asc" } }),
    ]);
    const keepAnnKeys = new Set(
      keepActiveAnns.map((a) =>
        `${normalizeAnnotationKey(a.dimension)}::${normalizeAnnotationKey(a.tag)}::${a.source}::${a.evidence?.trim() ?? ""}`,
      ),
    );
    let copiedAnnotationCount = 0;
    if (mergeAnns.length > 0) {
      const mergeAnnIds = mergeAnns.map((a) => a.id);
      await tx.questionAnnotation.updateMany({
        where: { OR: [{ questionId: mergeQ.id }, { supersedesId: { in: mergeAnnIds } }] },
        data: { supersedesId: null },
      });
      for (const ma of mergeAnns) {
        if (!ma.isActive) continue;
        const annKey = `${normalizeAnnotationKey(ma.dimension)}::${normalizeAnnotationKey(ma.tag)}::${ma.source}::${ma.evidence?.trim() ?? ""}`;
        if (keepAnnKeys.has(annKey)) continue;
        await tx.questionAnnotation.create({
          data: {
            questionId: keepQ.id,
            dimension: ma.dimension,
            tag: ma.tag,
            description: ma.description,
            evidence: ma.evidence,
            targetPart: ma.targetPart,
            source: ma.source,
            supersedesId: null,
            isActive: true,
          },
        });
        keepAnnKeys.add(annKey);
        copiedAnnotationCount += 1;
      }
      await tx.questionAnnotation.deleteMany({ where: { questionId: mergeQ.id } });
    }

    if (keepQ.parentQuestionId === mergeQ.id) {
      const nextParent =
        mergeQ.parentQuestionId && mergeQ.parentQuestionId !== keepQ.id
          ? mergeQ.parentQuestionId
          : null;
      await tx.question.update({
        where: { id: keepQ.id },
        data: { parentQuestionId: nextParent },
      });
    }
    await tx.question.updateMany({
      where: { parentQuestionId: mergeQ.id, id: { not: keepQ.id } },
      data: { parentQuestionId: keepQ.id },
    });

    await tx.question.update({
      where: { id: mergeQ.id },
      data: { currentVersionId: null, parentQuestionId: null },
    });
    await tx.question.delete({ where: { id: mergeQ.id } });

    return {
      decision: input.decision,
      keepQuestionId: keepQ.id,
      mergeQuestionId: mergeQ.id,
      mergedAppearanceCount,
      deduplicatedAppearanceCount,
      reparentedVersionCount: mergeVersions.length,
      movedResponseCount: movedResponses.count,
      movedUsageCount: movedUsages.count,
      mergedShortlistCount,
      copiedAnnotationCount,
    } satisfies ResolveDuplicateCandidateResult;
  });

  if (result.decision === "merge_appearances") {
    const question = await getQuestionDetail(result.keepQuestionId);
    return { ...result, question };
  }
  return result;
}

export interface CreateAdaptedQuestionInput {
  parentQuestionId: string;
  stemText: string;
  sharedStemText?: string | null;
  options?: string[];
  answerText?: string | null;
  analysisText?: string | null;
  changeNote?: string | null;
  level?: string;
}

export async function createAdaptedQuestion(
  input: CreateAdaptedQuestionInput,
): Promise<{ question: QuestionDetailDto; version: QuestionVersionDto }> {
  const stemText = input.stemText.trim();
  if (!stemText) {
    throw new ServiceError("改编题题干不能为空", 400);
  }
  const sharedStemText = input.sharedStemText !== undefined ? (input.sharedStemText?.trim() || null) : null;
  const options = input.options ?? [];
  const answerText = input.answerText !== undefined ? (input.answerText?.trim() || null) : null;
  const analysisText = input.analysisText !== undefined ? (input.analysisText?.trim() || null) : null;
  const changeNote = input.changeNote !== undefined ? (input.changeNote?.trim() || null) : null;

  await assertCleanQuestionContent({
    sharedStemText,
    stemText,
    answerText,
    analysisText,
  });

  const createdId = await prisma.$transaction(async (tx) => {
    const parent = await tx.question.findUnique({
      where: { id: input.parentQuestionId },
      select: { id: true, subject: true, level: true },
    });
    if (!parent) {
      throw new ServiceError(`原题不存在: ${input.parentQuestionId}`, 404);
    }

    const analysisStatus = analysisText ? "complete" : "pending_supplement";
    const question = await tx.question.create({
      data: {
        subject: parent.subject,
        level: input.level?.trim() || parent.level,
        parentQuestionId: parent.id,
        analysisStatus,
      },
    });
    const version = await tx.questionVersion.create({
      data: {
        questionId: question.id,
        versionNumber: 1,
        changeKind: "adaptation",
        sharedStemText,
        stemText,
        optionsJson: JSON.stringify(options),
        answerText,
        analysisText,
        analysisStatus,
        originalImageAssetId: null,
        diagramAssetIdsJson: "[]",
        createdBy: "teacher",
        changeNote,
      },
    });
    await tx.question.update({
      where: { id: question.id },
      data: { currentVersionId: version.id },
    });
    return question.id;
  });

  const detail = await getQuestionDetail(createdId);
  if (!detail || !detail.currentVersion) {
    throw new Error("Failed to load adapted question");
  }
  return { question: detail, version: detail.currentVersion };
}

export interface QuestionLineageUsageSummary {
  id: string;
  sessionId: string | null;
  sessionCode: string | null;
  sessionDate: string | null;
  classCode: string | null;
  usageKind: string;
  occurredAt: string;
}

export interface QuestionLineageNode {
  questionId: string;
  parentQuestionId: string | null;
  subject: string;
  level: string;
  isRootOriginal: boolean;
  isCurrent: boolean;
  depth: number;
  currentVersion: {
    id: string;
    versionNumber: number;
    changeKind: string;
    stemText: string;
    sharedStemText: string | null;
    options: string[];
    answerText: string | null;
    analysisText: string | null;
    changeNote: string | null;
  } | null;
  appearances: DuplicateCandidateAppearanceSummary[];
  usageRecords: QuestionLineageUsageSummary[];
  responseCount: number;
}

export interface QuestionLineageResult {
  questionId: string;
  isAdapted: boolean;
  isRootOriginal: boolean;
  rootOriginal: QuestionLineageNode;
  current: QuestionLineageNode;
  ancestors: QuestionLineageNode[];
  siblings: QuestionLineageNode[];
  descendants: QuestionLineageNode[];
  tree: QuestionLineageNode[];
  appearances: DuplicateCandidateAppearanceSummary[];
  usageRecords: QuestionLineageUsageSummary[];
}

export async function getQuestionLineage(questionId: string): Promise<QuestionLineageResult> {
  const start = await prisma.question.findUnique({
    where: { id: questionId },
    select: { id: true, parentQuestionId: true },
  });
  if (!start) {
    throw new ServiceError(`题目不存在: ${questionId}`, 404);
  }

  const MAX_DEPTH = 20;
  const upwardChain: string[] = [start.id];
  const upVisited = new Set<string>([start.id]);
  let cursor = start.parentQuestionId;
  for (let depth = 0; depth < MAX_DEPTH && cursor; depth += 1) {
    if (upVisited.has(cursor)) break;
    const parent = await prisma.question.findUnique({
      where: { id: cursor },
      select: { id: true, parentQuestionId: true },
    });
    if (!parent) break;
    upVisited.add(parent.id);
    upwardChain.push(parent.id);
    cursor = parent.parentQuestionId;
  }

  const rootOriginalId = upwardChain[upwardChain.length - 1]!;
  const ancestorIdsOrdered = upwardChain.slice(1).reverse();

  const depthById = new Map<string, number>([[rootOriginalId, 0]]);
  const queue: Array<{ id: string; depth: number }> = [{ id: rootOriginalId, depth: 0 }];
  const treeIds: string[] = [rootOriginalId];
  const seen = new Set<string>([rootOriginalId]);

  while (queue.length > 0 && treeIds.length < 200) {
    const batch = queue.splice(0, queue.length);
    const parentIds = batch.filter((item) => item.depth < MAX_DEPTH).map((item) => item.id);
    if (parentIds.length === 0) break;

    const children = await prisma.question.findMany({
      where: { parentQuestionId: { in: parentIds } },
      select: { id: true, parentQuestionId: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    for (const child of children) {
      if (seen.has(child.id) || treeIds.length >= 200) continue;
      const parentDepth = depthById.get(child.parentQuestionId ?? "") ?? 0;
      const nextDepth = parentDepth + 1;
      seen.add(child.id);
      depthById.set(child.id, nextDepth);
      treeIds.push(child.id);
      queue.push({ id: child.id, depth: nextDepth });
    }
  }

  const rows = await prisma.question.findMany({
    where: { id: { in: treeIds } },
    include: {
      versions: { orderBy: { versionNumber: "desc" } },
      appearances: {
        include: { material: { select: { title: true } } },
        orderBy: { createdAt: "asc" },
      },
      usageRecords: {
        include: {
          session: { select: { id: true, code: true, date: true, class: { select: { code: true } } } },
        },
        orderBy: { occurredAt: "asc" },
      },
      _count: { select: { responses: true } },
    },
  });

  const nodeById = new Map<string, QuestionLineageNode>();
  for (const row of rows) {
    const cv = row.versions.find((v) => v.id === row.currentVersionId) ?? row.versions[0] ?? null;
    nodeById.set(row.id, {
      questionId: row.id,
      parentQuestionId: row.parentQuestionId,
      subject: row.subject,
      level: row.level,
      isRootOriginal: row.id === rootOriginalId,
      isCurrent: row.id === questionId,
      depth: depthById.get(row.id) ?? 0,
      currentVersion: cv
        ? {
            id: cv.id,
            versionNumber: cv.versionNumber,
            changeKind: cv.changeKind,
            stemText: cv.stemText,
            sharedStemText: cv.sharedStemText,
            options: parseStringArray(cv.optionsJson),
            answerText: cv.answerText,
            analysisText: cv.analysisText,
            changeNote: cv.changeNote,
          }
        : null,
      appearances: row.appearances.map((a) => ({
        id: a.id,
        materialId: a.materialId,
        materialTitle: a.material.title,
        questionNo: a.questionNo,
        pageStart: a.pageStart,
        pageEnd: a.pageEnd,
        locatorFingerprint: a.locatorFingerprint,
      })),
      usageRecords: row.usageRecords.map((u) => ({
        id: u.id,
        sessionId: u.sessionId,
        sessionCode: u.session?.code ?? null,
        sessionDate: u.session?.date ?? null,
        classCode: u.session?.class?.code ?? null,
        usageKind: u.usageKind,
        occurredAt: u.occurredAt,
      })),
      responseCount: row._count.responses,
    });
  }

  const tree = treeIds
    .map((id) => nodeById.get(id))
    .filter((node): node is QuestionLineageNode => Boolean(node));
  const rootOriginal = nodeById.get(rootOriginalId)!;
  const current = nodeById.get(questionId)!;
  const ancestors = ancestorIdsOrdered
    .map((id) => nodeById.get(id))
    .filter((node): node is QuestionLineageNode => Boolean(node));
  const siblings = current.parentQuestionId
    ? tree.filter((node) => node.parentQuestionId === current.parentQuestionId && node.questionId !== questionId)
    : [];

  const descendantIds = new Set<string>();
  const descQueue = [questionId];
  while (descQueue.length > 0) {
    const pid = descQueue.shift()!;
    for (const node of tree) {
      if (node.parentQuestionId === pid && !descendantIds.has(node.questionId) && node.questionId !== questionId) {
        descendantIds.add(node.questionId);
        descQueue.push(node.questionId);
      }
    }
  }
  const descendants = tree.filter((node) => descendantIds.has(node.questionId));

  return {
    questionId,
    isAdapted: current.parentQuestionId !== null,
    isRootOriginal: questionId === rootOriginalId,
    rootOriginal,
    current,
    ancestors,
    siblings,
    descendants,
    tree,
    appearances: current.appearances,
    usageRecords: current.usageRecords,
  };
}

export interface BatchEditAnnotationAddItem {
  dimension: string;
  tag: string;
  description?: string | null;
  evidence?: string | null;
  targetPart?: string | null;
}

export interface BatchEditAnnotationDeactivateRule {
  dimension?: string;
  tag: string;
}

export interface BatchEditQuestionAnnotationsInput {
  questionIds: string[];
  addAnnotations?: BatchEditAnnotationAddItem[];
  deactivateTags?: BatchEditAnnotationDeactivateRule[];
  source?: AnnotationSource;
}

export interface BatchEditQuestionAnnotationsReceipt {
  questionId: string;
  addedCount: number;
  skippedCount: number;
  deactivatedCount: number;
  protectedTeacherSkippedCount: number;
  addedAnnotationIds: string[];
  deactivatedAnnotationIds: string[];
}

export interface BatchEditQuestionAnnotationsResult {
  receipts: BatchEditQuestionAnnotationsReceipt[];
  summary: {
    totalQuestions: number;
    totalAdded: number;
    totalSkipped: number;
    totalDeactivated: number;
    totalProtectedTeacherSkipped: number;
  };
}

export async function batchEditQuestionAnnotations(
  input: BatchEditQuestionAnnotationsInput,
): Promise<BatchEditQuestionAnnotationsResult> {
  const uniqueQuestionIds = Array.from(new Set(input.questionIds.map((qid) => qid.trim()).filter(Boolean)));
  if (uniqueQuestionIds.length === 0) {
    throw new ServiceError("questionIds 不能为空", 400);
  }
  const addList = input.addAnnotations ?? [];
  const deactivateList = input.deactivateTags ?? [];
  if (addList.length === 0 && deactivateList.length === 0) {
    throw new ServiceError("请至少提供一项 addAnnotations 或 deactivateTags 操作", 400);
  }
  const source = AnnotationSourceSchema.parse(input.source ?? "teacher");

  for (const item of addList) {
    if (!item.dimension?.trim() || !item.tag?.trim()) {
      throw new ServiceError("新增标注的 dimension 和 tag 不能为空", 400);
    }
  }
  for (const rule of deactivateList) {
    if (!rule.tag?.trim()) {
      throw new ServiceError("停用标注的 tag 不能为空", 400);
    }
  }

  const receipts = await prisma.$transaction(async (tx) => {
    const foundQuestions = await tx.question.findMany({
      where: { id: { in: uniqueQuestionIds } },
      select: { id: true },
    });
    const foundSet = new Set(foundQuestions.map((q) => q.id));
    for (const qid of uniqueQuestionIds) {
      if (!foundSet.has(qid)) {
        throw new ServiceError(`题目不存在: ${qid}`, 404);
      }
    }

    const activeRows = await tx.questionAnnotation.findMany({
      where: { questionId: { in: uniqueQuestionIds }, isActive: true },
      orderBy: { createdAt: "asc" },
    });
    const byQuestion = new Map<string, typeof activeRows>();
    for (const row of activeRows) {
      const list = byQuestion.get(row.questionId) ?? [];
      list.push(row);
      byQuestion.set(row.questionId, list);
    }

    const results: BatchEditQuestionAnnotationsReceipt[] = [];
    for (const qid of uniqueQuestionIds) {
      let currentActive = byQuestion.get(qid) ?? [];
      let addedCount = 0;
      let skippedCount = 0;
      let deactivatedCount = 0;
      let protectedTeacherSkippedCount = 0;
      const addedAnnotationIds: string[] = [];
      const deactivatedAnnotationIds: string[] = [];

      if (deactivateList.length > 0) {
        const toDeactivateIds = new Set<string>();
        for (const rule of deactivateList) {
          const normRuleTag = normalizeAnnotationKey(rule.tag);
          const normRuleDim = rule.dimension?.trim() ? normalizeAnnotationKey(rule.dimension) : null;
          for (const row of currentActive) {
            if (toDeactivateIds.has(row.id)) continue;
            if (normalizeAnnotationKey(row.tag) !== normRuleTag) continue;
            if (normRuleDim && normalizeAnnotationKey(row.dimension) !== normRuleDim) continue;
            if (row.source === "teacher" && source !== "teacher") {
              protectedTeacherSkippedCount += 1;
              continue;
            }
            toDeactivateIds.add(row.id);
          }
        }
        if (toDeactivateIds.size > 0) {
          const idList = Array.from(toDeactivateIds);
          await tx.questionAnnotation.updateMany({
            where: { id: { in: idList }, isActive: true },
            data: { isActive: false },
          });
          deactivatedCount = idList.length;
          deactivatedAnnotationIds.push(...idList);
          currentActive = currentActive.filter((row) => !toDeactivateIds.has(row.id));
        }
      }

      for (const item of addList) {
        const dim = item.dimension.trim();
        const tag = item.tag.trim();
        const normDim = normalizeAnnotationKey(dim);
        const normTag = normalizeAnnotationKey(tag);
        const normEvidence = item.evidence != null && item.evidence.trim() !== "" ? item.evidence.trim() : null;
        const normDescription = item.description != null && item.description.trim() !== "" ? item.description.trim() : null;
        const normTargetPart = item.targetPart != null && item.targetPart.trim() !== "" ? item.targetPart.trim() : null;

        if (source !== "teacher") {
          const teacherLocked = currentActive.find(
            (row) =>
              row.source === "teacher"
              && normalizeAnnotationKey(row.dimension) === normDim
              && normalizeAnnotationKey(row.tag) === normTag,
          );
          if (teacherLocked) {
            protectedTeacherSkippedCount += 1;
            skippedCount += 1;
            continue;
          }
        }

        const identicalExisting = currentActive.find(
          (row) =>
            row.source === source
            && normalizeAnnotationKey(row.dimension) === normDim
            && normalizeAnnotationKey(row.tag) === normTag
            && (row.evidence != null && row.evidence.trim() !== "" ? row.evidence.trim() : null) === normEvidence,
        );
        if (identicalExisting) {
          skippedCount += 1;
          continue;
        }

        const created = await tx.questionAnnotation.create({
          data: {
            questionId: qid,
            dimension: dim,
            tag,
            description: normDescription,
            evidence: normEvidence,
            targetPart: normTargetPart,
            source,
            supersedesId: null,
            isActive: true,
          },
        });
        currentActive.push(created);
        addedCount += 1;
        addedAnnotationIds.push(created.id);
      }

      results.push({
        questionId: qid,
        addedCount,
        skippedCount,
        deactivatedCount,
        protectedTeacherSkippedCount,
        addedAnnotationIds,
        deactivatedAnnotationIds,
      });
    }
    return results;
  });

  return {
    receipts,
    summary: {
      totalQuestions: receipts.length,
      totalAdded: receipts.reduce((acc, r) => acc + r.addedCount, 0),
      totalSkipped: receipts.reduce((acc, r) => acc + r.skippedCount, 0),
      totalDeactivated: receipts.reduce((acc, r) => acc + r.deactivatedCount, 0),
      totalProtectedTeacherSkipped: receipts.reduce((acc, r) => acc + r.protectedTeacherSkippedCount, 0),
    },
  };
}



