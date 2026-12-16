import { createHash } from "node:crypto";
import {
  MonthlyExamComparisonInputSchema,
  PaperComparabilityInputSchema,
  StudentLongitudinalProfileParamsSchema,
  StudentProfileMemoryPayloadSchema,
  UpsertStudentProfileMemoryInputSchema,
  type ComparabilityVerdict,
  type MonthlyExamComparisonInput,
  type PaperComparabilityInput,
  type PaperComparabilityResultDto,
  type PendingAgentProposal,
  type ProfileMemoryTier,
  type StudentLongitudinalProfileParams,
  type StudentProfileMemoryPayload,
  type UpsertStudentProfileMemoryInput,
} from "@/lib/contracts/student-profile-analytics";
import {
  ResponseClassificationSchema,
  SubmissionStatusSchema,
  type PromptEntry,
  type ResponseClassification,
  type SubmissionStatus,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import { isIndependentCorrect, isSubmittedResponse, isAssignedResponse } from "@/lib/question-bank/classification";
import {
  buildQuestionResponseMatrix,
  type MatrixCell,
  type RateMetric,
} from "@/services/question-matrix-service";
import { projectResponseLayers, safeParseJson } from "@/services/question-response-service";
import { ServiceError } from "@/services/service-error";

export type ProfileMemoryActor = "teacher" | "agent";

const KNOWLEDGE_CAPABILITY_DIMENSIONS = new Set([
  "knowledge_point",
  "knowledge",
  "prerequisite_knowledge",
  "prerequisite",
  "知识点",
  "前置知识",
  "前置知识点",
  "capability",
  "ability",
  "能力",
  "学科能力",
  "核心素养",
]);

function normalizeTextKey(value: string): string {
  return value.trim().normalize("NFKC").toLowerCase();
}

function isKnowledgeOrCapabilityDimension(dimension: string): boolean {
  return KNOWLEDGE_CAPABILITY_DIMENSIONS.has(normalizeTextKey(dimension));
}

function makeRate(numerator: number, denominator: number): RateMetric {
  return {
    numerator,
    denominator,
    ratio: denominator > 0 ? numerator / denominator : null,
    display: `${numerator}/${denominator}`,
  };
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function emptyClassificationCounts(): Record<ResponseClassification, number> {
  return {
    independent_correct: 0,
    prompted_correct: 0,
    prompted_wrong: 0,
    independent_wrong: 0,
    missing: 0,
    unknown: 0,
  };
}

interface ResolvedPaperQuestion {
  versionId: string | null;
  questionId: string;
  level: string;
  maxScore: number | null;
  tags: string[];
}

interface ResolvedPaperSide {
  complete: boolean;
  materialId: string | null;
  sessionId: string | null;
  questions: ResolvedPaperQuestion[];
}

async function resolvePaperSide(side: {
  materialId?: string;
  sessionId?: string;
  questionIds?: string[];
}): Promise<ResolvedPaperSide> {
  const filterSet = side.questionIds ? new Set(side.questionIds) : null;
  const requested = filterSet ? { questionId: { in: [...filterSet] } } : {};
  const annotations = { where: { isActive: true } };
  const questions = new Map<string, ResolvedPaperQuestion>();
  const materials = new Set<string>();
  let complete = true;
  if (side.materialId) materials.add(side.materialId);

  if (side.sessionId) {
    const session = await prisma.classSession.findUnique({
      where: { id: side.sessionId },
      select: {
        id: true,
        semester: { select: { deletedAt: true } },
        class: { select: { deletedAt: true } },
      },
    });
    if (!session) {
      throw new ServiceError(`课次不存在: ${side.sessionId}`, 404);
    }
    if (session.semester.deletedAt || session.class?.deletedAt) {
      throw new ServiceError(`课次位于回收站，当前不可用: ${side.sessionId}`, 409);
    }

    const where = { sessionId: side.sessionId, ...requested };
    const [responses, usages] = await Promise.all([
      prisma.studentQuestionResponse.findMany({
        where: { ...where, submissionStatus: { not: "not_assigned" } },
        include: { question: { include: { annotations } }, sourceAppearance: true },
      }),
      prisma.questionUsageRecord.findMany({
        where,
        include: { question: { include: { annotations } } },
      }),
    ]);
    for (const r of responses) {
      const source = r.sourceAppearance;
      if (!source || source.questionId !== r.questionId) complete = false;
      if (source) materials.add(source.materialId);
      const maxScore = r.maxScore ?? source?.maxScore ?? null;
      const prior = questions.get(r.questionId);
      if (prior) {
        if (prior.versionId !== r.questionVersionId) prior.versionId = null;
        if (prior.maxScore !== maxScore) prior.maxScore = null;
      } else {
        questions.set(r.questionId, {
          questionId: r.questionId, versionId: r.questionVersionId, maxScore,
          level: r.question.level,
          tags: r.question.annotations
            .filter(a => (!a.questionVersionId || a.questionVersionId === r.questionVersionId) && isKnowledgeOrCapabilityDimension(a.dimension))
            .map(a => normalizeTextKey(a.tag)).filter(Boolean),
        });
      }
    }
    for (const u of usages) {
      const prior = questions.get(u.questionId);
      if (prior) {
        if (prior.versionId !== u.questionVersionId) prior.versionId = null;
      } else {
        complete = false;
        questions.set(u.questionId, {
          questionId: u.questionId, versionId: u.questionVersionId, maxScore: null,
          level: u.question.level,
          tags: u.question.annotations.filter(a => isKnowledgeOrCapabilityDimension(a.dimension))
            .map(a => normalizeTextKey(a.tag)).filter(Boolean),
        });
      }
    }
  }

  const materialId = materials.size === 1 ? [...materials][0] : null;
  if (materialId) {
    const material = await prisma.sourceMaterial.findUnique({
      where: { id: materialId },
      select: {
        appearances: { include: { question: { include: {
          annotations, versions: { select: { id: true }, take: 2 },
        } } } },
        paperIntakeBatches: { where: { status: { in: ["open", "split_partial"] } }, select: { id: true }, take: 1 },
        captureDrafts: { where: { status: "needs_manual_region" }, select: { id: true }, take: 1 },
      },
    });
    if (!material) throw new ServiceError(`试卷来源材料不存在: ${materialId}`, 404);
    if (material.captureDrafts.length || material.paperIntakeBatches.length) complete = false;
    const seen = new Set<string>();
    for (const app of material.appearances) {
      if (seen.has(app.questionId)) complete = false;
      seen.add(app.questionId);
      if (side.sessionId || (filterSet && !filterSet.has(app.questionId))) continue;
      const q = app.question;
      // Appearances have no immutable version pointer. Never substitute the latest revision.
      const versionId = q.versions.length === 1 ? q.versions[0].id : null;
      questions.set(q.id, {
        questionId: q.id, versionId, level: q.level, maxScore: app.maxScore,
        tags: q.annotations.filter(a => (!a.questionVersionId || a.questionVersionId === versionId) && isKnowledgeOrCapabilityDimension(a.dimension))
          .map(a => normalizeTextKey(a.tag)).filter(Boolean),
      });
    }
    if (seen.size !== questions.size || [...seen].some(id => !questions.has(id))) complete = false;
  } else {
    complete = false;
    if (!side.sessionId && filterSet) {
      const rows = await prisma.question.findMany({
        where: { id: { in: [...filterSet] } }, include: { annotations },
      });
      for (const q of rows) {
        questions.set(q.id, {
          questionId: q.id, versionId: null, level: q.level, maxScore: null,
          tags: q.annotations.filter(a => isKnowledgeOrCapabilityDimension(a.dimension))
            .map(a => normalizeTextKey(a.tag)).filter(Boolean),
        });
      }
    }
  }
  if (filterSet && filterSet.size !== questions.size) complete = false;
  return { complete, materialId, sessionId: side.sessionId ?? null, questions: [...questions.values()] };
}

function countLevels(questions: ResolvedPaperQuestion[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const q of questions) {
    counts[q.level] = (counts[q.level] ?? 0) + 1;
  }
  return counts;
}

function sumMaxScores(questions: ResolvedPaperQuestion[]): number | null {
  if (!questions.length) return null;
  let total = 0;
  for (const q of questions) {
    if (q.maxScore === null || !Number.isFinite(q.maxScore) || q.maxScore <= 0) return null;
    total += q.maxScore;
  }
  return Math.round(total * 100) / 100;
}

export async function evaluatePaperComparability(
  rawInput: PaperComparabilityInput,
): Promise<PaperComparabilityResultDto> {
  const input = PaperComparabilityInputSchema.parse(rawInput);
  const [sideA, sideB] = await Promise.all([
    resolvePaperSide({
      materialId: input.materialAId,
      sessionId: input.sessionAId,
      questionIds: input.questionIdsA,
    }),
    resolvePaperSide({
      materialId: input.materialBId,
      sessionId: input.sessionBId,
      questionIds: input.questionIdsB,
    }),
  ]);

  const qSetA = new Set(sideA.questions.map((q) => q.questionId));
  const qSetB = new Set(sideB.questions.map((q) => q.questionId));
  let overlapQuestionCount = 0;
  for (const qId of qSetA) {
    if (qSetB.has(qId)) overlapQuestionCount += 1;
  }
  const questionUnionCount = new Set([...qSetA, ...qSetB]).size;
  const questionJaccard = questionUnionCount > 0 ? overlapQuestionCount / questionUnionCount : 0;

  const tagsA = new Set(sideA.questions.flatMap((q) => q.tags));
  const tagsB = new Set(sideB.questions.flatMap((q) => q.tags));
  let sharedTagCount = 0;
  for (const t of tagsA) {
    if (tagsB.has(t)) sharedTagCount += 1;
  }
  const tagUnionCount = new Set([...tagsA, ...tagsB]).size;

  const sameQuestionSet = qSetA.size > 0 && qSetA.size === qSetB.size && overlapQuestionCount === qSetA.size;
  const knowledgeOverlapRatio = tagUnionCount > 0
    ? Math.round((sharedTagCount / tagUnionCount) * 1000) / 1000
    : sameQuestionSet
      ? 1
      : Math.round(questionJaccard * 1000) / 1000;

  const maxScoreA = sumMaxScores(sideA.questions);
  const maxScoreB = sumMaxScores(sideB.questions);
  let maxScoreDeltaRatio: number | null = null;
  if (maxScoreA !== null && maxScoreB !== null) {
    const denom = Math.max(maxScoreA, maxScoreB);
    maxScoreDeltaRatio = denom > 0
      ? Math.round((Math.abs(maxScoreA - maxScoreB) / denom) * 1000) / 1000
      : (maxScoreA === maxScoreB ? 0 : 1);
  }

  // Question.level is curriculum metadata, never a difficulty measurement.
  const levelsA = countLevels(sideA.questions);
  const levelsB = countLevels(sideB.questions);

  const reasons: string[] = [];
  let comparable: ComparabilityVerdict;

  const other = new Map(sideB.questions.map(q => [q.questionId, q]));
  const sameVersions = sideA.questions.every(q => q.versionId && q.versionId === other.get(q.questionId)?.versionId);
  const sameMaxScore = maxScoreA !== null && maxScoreB !== null
    && sideA.questions.every(q => q.maxScore === other.get(q.questionId)?.maxScore);
  if (!sideA.complete || !sideB.complete) reasons.push("材料覆盖不完整或无法确认，不能推断整卷可比");
  if (sameQuestionSet && !sameVersions) reasons.push("题目版本不同或缺少版本证据");
  if (maxScoreA === null || maxScoreB === null) reasons.push("部分题目满分缺失或评分口径冲突");
  else if (sameQuestionSet && !sameMaxScore) reasons.push("逐题满分不同，评分口径不一致");
  const pctKnowledge = Math.round(knowledgeOverlapRatio * 100);

  if (qSetA.size === 0 || qSetB.size === 0) {
    comparable = "not_comparable";
    reasons.push("对比范围缺少已入库题目，无法建立同题对比");
  } else if (sideA.complete && sideB.complete && sameQuestionSet && sameVersions && sameMaxScore && knowledgeOverlapRatio >= 0.8) {
    comparable = "direct";
    reasons.push("同卷或同题集，满分与能力范围一致，可直接横向/纵向对比");
  } else if (
    overlapQuestionCount === 0
    || knowledgeOverlapRatio < 0.35
    || (maxScoreDeltaRatio !== null && maxScoreDeltaRatio > 0.25)
  ) {
    comparable = "not_comparable";
    if (overlapQuestionCount === 0) {
      reasons.push(`两份试卷无共同原题（知识点重合度仅 ${pctKnowledge}%）`);
    } else if (knowledgeOverlapRatio < 0.35) {
      reasons.push(`知识点与能力标签重合度仅 ${pctKnowledge}%（低于 35% 阈值）`);
    }
    if (maxScoreDeltaRatio !== null && maxScoreDeltaRatio > 0.25) {
      reasons.push(`满分不一致（A 卷 ${maxScoreA} 分 vs B 卷 ${maxScoreB} 分），不能直接比较原始得分`);
    }
  } else {
    comparable = "partial";
    reasons.push(`仅支持共同题趋势分析（共同题 ${overlapQuestionCount} 题，A 卷 ${qSetA.size} 题 / B 卷 ${qSetB.size} 题，知识点重合度 ${pctKnowledge}%）`);
    if (maxScoreDeltaRatio !== null && maxScoreDeltaRatio > 0) {
      reasons.push(`满分存在差异（A 卷 ${maxScoreA} 分 vs B 卷 ${maxScoreB} 分），建议结合同题正确率对比`);
    }
  }

  return {
    comparable,
    reasons,
    metrics: {
      overlapQuestionCount,
      totalQuestionsA: qSetA.size,
      totalQuestionsB: qSetB.size,
      knowledgeOverlapRatio,
      maxScoreA,
      maxScoreB,
      maxScoreDeltaRatio,
      levelsA,
      levelsB,
    },
  };
}

export interface StudentProfileMemoryDto {
  id: string;
  studentId: string;
  semesterKey: string;
  semesterId: string | null;
  memoryTier: ProfileMemoryTier;
  status: "draft" | "confirmed" | "superseded" | "stale";
  confirmedAt: string | null;
  generatedAt: string;
  updatedAt: string;
  sourceRefs: string[];
  payload: StudentProfileMemoryPayload;
}

export interface UpsertStudentProfileMemoryResult {
  memory: StudentProfileMemoryDto;
  confirmedMemoryProtected: boolean;
  proposalSaved: boolean;
}

function emptyMemoryPayload(): StudentProfileMemoryPayload {
  return {
    schoolProgress: null,
    currentDifficulties: [],
    counterExamples: [],
    unverifiedJudgments: [],
    updatedNote: null,
    pendingAgentProposal: null,
  };
}

function parseProfileMemoryPayload(raw: string | null | undefined): StudentProfileMemoryPayload {
  const parsed = safeParseJson<unknown>(raw, null);
  if (!parsed) return emptyMemoryPayload();
  const checked = StudentProfileMemoryPayloadSchema.safeParse(parsed);
  if (checked.success) return checked.data;
  if (typeof parsed === "object" && parsed !== null) {
    const rec = parsed as Record<string, unknown>;
    return {
      schoolProgress: typeof rec.schoolProgress === "string" ? rec.schoolProgress : null,
      currentDifficulties: Array.isArray(rec.currentDifficulties)
        ? rec.currentDifficulties.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [],
      counterExamples: [],
      unverifiedJudgments: [],
      updatedNote: typeof rec.updatedNote === "string" ? rec.updatedNote : null,
      pendingAgentProposal: null,
    };
  }
  return emptyMemoryPayload();
}

function collectMemorySourceRefs(payload: StudentProfileMemoryPayload, extraRefs: string[] = []): string[] {
  const refs = new Set<string>(extraRefs);
  for (const ce of payload.counterExamples) {
    if (ce.questionId) refs.add(`question:${ce.questionId}`);
    if (ce.responseId) refs.add(`response:${ce.responseId}`);
  }
  return Array.from(refs);
}

function toProfileMemoryDto(row: {
  id: string;
  scopeId: string;
  semesterKey: string;
  semesterId: string | null;
  memoryTier: string;
  status: string;
  confirmedAt: Date | null;
  generatedAt: Date;
  updatedAt: Date;
  sourceRefs: string;
  content: string;
}): StudentProfileMemoryDto {
  const parsedRefs = safeParseJson<unknown[]>(row.sourceRefs, [])
    .filter((item): item is string => typeof item === "string");
  const status = (["draft", "confirmed", "superseded", "stale"].includes(row.status)
    ? row.status
    : "draft") as StudentProfileMemoryDto["status"];
  const memoryTier: ProfileMemoryTier = row.memoryTier === "long-term" ? "long-term" : "semester";
  return {
    id: row.id,
    studentId: row.scopeId,
    semesterKey: row.semesterKey,
    semesterId: row.semesterId,
    memoryTier,
    status,
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    generatedAt: row.generatedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sourceRefs: parsedRefs,
    payload: parseProfileMemoryPayload(row.content),
  };
}

export async function getStudentProfileMemory(
  studentId: string,
  semesterKey = "current",
  memoryTier: ProfileMemoryTier = "semester",
): Promise<StudentProfileMemoryDto | null> {
  const student = await prisma.student.findUnique({
    where: { id: studentId },
    select: { id: true },
  });
  if (!student) {
    throw new ServiceError(`学生不存在: ${studentId}`, 404);
  }
  const row = await prisma.teachingMemory.findUnique({
    where: {
      scopeType_scopeId_semesterKey_memoryTier: {
        scopeType: "student",
        scopeId: studentId,
        semesterKey,
        memoryTier,
      },
    },
  });
  return row ? toProfileMemoryDto(row) : null;
}

export async function upsertStudentProfileMemory(
  rawInput: UpsertStudentProfileMemoryInput,
  actor: ProfileMemoryActor,
): Promise<UpsertStudentProfileMemoryResult> {
  const parsed = UpsertStudentProfileMemoryInputSchema.parse(rawInput);
  const student = await prisma.student.findUnique({
    where: { id: parsed.studentId },
    select: { id: true },
  });
  if (!student) {
    throw new ServiceError(`学生不存在: ${parsed.studentId}`, 404);
  }

  const semesterKey = parsed.semesterKey ?? "current";
  const memoryTier: ProfileMemoryTier = parsed.memoryTier ?? "semester";
  const existing = await prisma.teachingMemory.findUnique({
    where: {
      scopeType_scopeId_semesterKey_memoryTier: {
        scopeType: "student",
        scopeId: parsed.studentId,
        semesterKey,
        memoryTier,
      },
    },
  });

  if (parsed.action === "confirm_memory" || parsed.action === "withdraw_memory") {
    if (actor === "agent") {
      throw new ServiceError("仅教师本人可确认或撤回学生档案判断", 403);
    }
    if (!existing) {
      throw new ServiceError("尚未找到对应学生档案记忆记录", 404);
    }

    if (parsed.action === "withdraw_memory") {
      const updated = await prisma.teachingMemory.update({
        where: { id: existing.id },
        data: { status: "stale", confirmedAt: null },
      });
      return {
        memory: toProfileMemoryDto(updated),
        confirmedMemoryProtected: false,
        proposalSaved: false,
      };
    }

    const base = parseProfileMemoryPayload(existing.content);
    const proposal = base.pendingAgentProposal;
    const promoted: StudentProfileMemoryPayload = StudentProfileMemoryPayloadSchema.parse({
      schoolProgress: parsed.schoolProgress !== undefined
        ? parsed.schoolProgress
        : (proposal?.schoolProgress !== undefined ? proposal.schoolProgress : base.schoolProgress),
      currentDifficulties: parsed.currentDifficulties !== undefined
        ? parsed.currentDifficulties
        : (proposal?.currentDifficulties !== undefined ? proposal.currentDifficulties : base.currentDifficulties),
      counterExamples: parsed.counterExamples !== undefined
        ? parsed.counterExamples
        : (proposal?.counterExamples !== undefined ? proposal.counterExamples : base.counterExamples),
      unverifiedJudgments: parsed.unverifiedJudgments !== undefined
        ? parsed.unverifiedJudgments
        : (proposal?.unverifiedJudgments !== undefined ? proposal.unverifiedJudgments : base.unverifiedJudgments),
      updatedNote: parsed.updatedNote !== undefined
        ? parsed.updatedNote
        : (proposal?.updatedNote !== undefined ? proposal.updatedNote : base.updatedNote ?? null),
      pendingAgentProposal: null,
    });

    const contentJson = JSON.stringify(promoted);
    const sourceRefs = collectMemorySourceRefs(promoted);
    const updated = await prisma.teachingMemory.update({
      where: { id: existing.id },
      data: {
        status: "confirmed",
        confirmedAt: new Date(),
        semesterId: parsed.semesterId !== undefined ? parsed.semesterId : existing.semesterId,
        content: contentJson,
        sourceRefs: JSON.stringify(sourceRefs),
        sourceFingerprint: sha256Hex(contentJson),
      },
    });
    return {
      memory: toProfileMemoryDto(updated),
      confirmedMemoryProtected: false,
      proposalSaved: false,
    };
  }

  // action === "upsert_memory"
  const existingPayload = existing ? parseProfileMemoryPayload(existing.content) : emptyMemoryPayload();

  if (actor === "agent" && existing?.status === "confirmed") {
    const proposal: PendingAgentProposal = {
      ...(parsed.schoolProgress !== undefined ? { schoolProgress: parsed.schoolProgress } : {}),
      ...(parsed.currentDifficulties !== undefined ? { currentDifficulties: parsed.currentDifficulties } : {}),
      ...(parsed.counterExamples !== undefined ? { counterExamples: parsed.counterExamples } : {}),
      ...(parsed.unverifiedJudgments !== undefined ? { unverifiedJudgments: parsed.unverifiedJudgments } : {}),
      ...(parsed.updatedNote !== undefined ? { updatedNote: parsed.updatedNote } : {}),
      proposedAt: new Date().toISOString(),
    };
    const protectedPayload: StudentProfileMemoryPayload = {
      ...existingPayload,
      pendingAgentProposal: proposal,
    };
    const contentJson = JSON.stringify(protectedPayload);
    const existingRefs = safeParseJson<string[]>(existing.sourceRefs, []);
    const updated = await prisma.teachingMemory.update({
      where: { id: existing.id },
      data: {
        // Never alter status or confirmedAt on confirmed rows when actor is agent.
        content: contentJson,
        sourceRefs: JSON.stringify(collectMemorySourceRefs(protectedPayload, existingRefs)),
        sourceFingerprint: sha256Hex(contentJson),
      },
    });
    return {
      memory: toProfileMemoryDto(updated),
      confirmedMemoryProtected: true,
      proposalSaved: true,
    };
  }

  const nextPayload = StudentProfileMemoryPayloadSchema.parse({
    schoolProgress: parsed.schoolProgress !== undefined ? parsed.schoolProgress : existingPayload.schoolProgress,
    currentDifficulties: parsed.currentDifficulties !== undefined ? parsed.currentDifficulties : existingPayload.currentDifficulties,
    counterExamples: parsed.counterExamples !== undefined ? parsed.counterExamples : existingPayload.counterExamples,
    unverifiedJudgments: parsed.unverifiedJudgments !== undefined ? parsed.unverifiedJudgments : existingPayload.unverifiedJudgments,
    updatedNote: parsed.updatedNote !== undefined ? parsed.updatedNote : (existingPayload.updatedNote ?? null),
    pendingAgentProposal: actor === "teacher" ? null : (existingPayload.pendingAgentProposal ?? null),
  });

  const contentJson = JSON.stringify(nextPayload);
  const sourceRefs = JSON.stringify(collectMemorySourceRefs(nextPayload));
  const sourceFingerprint = sha256Hex(contentJson);
  const now = new Date();

  let nextStatus: "draft" | "confirmed" = "draft";
  let nextConfirmedAt: Date | null = null;
  if (actor === "teacher") {
    if (parsed.confirmImmediately === true) {
      nextStatus = "confirmed";
      nextConfirmedAt = now;
    } else if (parsed.confirmImmediately === false) {
      nextStatus = "draft";
      nextConfirmedAt = null;
    } else if (existing?.status === "confirmed") {
      nextStatus = "confirmed";
      nextConfirmedAt = existing.confirmedAt ?? now;
    }
  }

  const saved = await prisma.teachingMemory.upsert({
    where: {
      scopeType_scopeId_semesterKey_memoryTier: {
        scopeType: "student",
        scopeId: parsed.studentId,
        semesterKey,
        memoryTier,
      },
    },
    create: {
      scopeType: "student",
      scopeId: parsed.studentId,
      semesterKey,
      semesterId: parsed.semesterId ?? null,
      memoryTier,
      status: nextStatus,
      content: contentJson,
      sourceRefs,
      sourceFingerprint,
      generatedAt: now,
      confirmedAt: nextConfirmedAt,
    },
    update: {
      semesterId: parsed.semesterId !== undefined ? parsed.semesterId : existing?.semesterId ?? null,
      status: nextStatus,
      content: contentJson,
      sourceRefs,
      sourceFingerprint,
      generatedAt: now,
      confirmedAt: nextConfirmedAt,
    },
  });

  return {
    memory: toProfileMemoryDto(saved),
    confirmedMemoryProtected: false,
    proposalSaved: false,
  };
}

export interface LinkedObservationSummary {
  id: string;
  kind: string;
  topic: string;
  title: string;
  evidenceSummary: string;
  status: string;
  lastDetectedAt: string;
}

export interface StudentTimelineItem {
  responseId: string;
  occurredAt: string;
  sessionId: string | null;
  sessionCode: string | null;
  sessionDate: string | null;
  classId: string | null;
  className: string | null;
  materialId: string | null;
  materialTitle: string | null;
  questionId: string;
  questionNo: string | null;
  questionVersionNumber: number;
  stemPreview: string;
  classification: ResponseClassification;
  submissionStatus: SubmissionStatus;
  assistLevel: string;
  outcome: string;
  originalLayer: {
    initialAnswerText: string | null;
    initialImageAssetId: string | null;
    prompts: PromptEntry[];
    revisedAnswerText: string | null;
    revisedImageAssetId: string | null;
    score: number | null;
    maxScore: number | null;
    teacherComment: string | null;
    aiDiagnosis: unknown;
  };
  activeTags: Array<{
    id: string;
    dimension: string;
    tag: string;
    description: string | null;
    source: string;
  }>;
  linkedObservations: LinkedObservationSummary[];
}

export interface LongitudinalSessionSummary {
  sessionId: string | null;
  sessionCode: string | null;
  sessionDate: string | null;
  displayLabel: string | null;
  classId: string | null;
  className: string | null;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  promptedCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  promptedCorrectRateBySubmitted: RateMetric;
  linkedObservations: LinkedObservationSummary[];
  stepEncounters: Array<{
    id: string;
    encounterId: string;
    elementNumber: number;
    elementSymbol: string;
    elementName: string;
    action: string;
    knowledgePointName: string | null;
    occurredAt: string;
  }>;
  classroomEvents: Array<{
    id: string;
    type: string;
    description: string;
    createdAt: string;
  }>;
}

export interface LongitudinalErrorBucket {
  dimension: string;
  tag: string;
  classification: ResponseClassification;
  count: number;
  responseIds: string[];
  evidenceSnippets: Array<{
    responseId: string;
    questionId: string;
    questionNo: string | null;
    occurredAt: string;
    initialAnswerText: string | null;
    prompts: PromptEntry[];
    teacherComment: string | null;
    linkedObservations: LinkedObservationSummary[];
  }>;
}

export interface TimelineComparabilityEntry {
  fromMaterialId: string | null;
  fromMaterialTitle: string | null;
  fromSessionId: string | null;
  toMaterialId: string | null;
  toMaterialTitle: string | null;
  toSessionId: string | null;
  comparability: PaperComparabilityResultDto;
}

export interface StudentLongitudinalProfileResult {
  student: {
    id: string;
    name: string;
    studentId: string;
    gender: string;
  };
  timeline: StudentTimelineItem[];
  sessionSummaries: LongitudinalSessionSummary[];
  errorDistribution: LongitudinalErrorBucket[];
  paperComparability: TimelineComparabilityEntry[];
  profileMemory: StudentProfileMemoryDto | null;
}

const ERROR_AND_PROMPTED_CLASSIFICATIONS = new Set<ResponseClassification>([
  "independent_wrong",
  "prompted_wrong",
  "prompted_correct",
  "missing",
]);

function stemSnippet(stemText: string | null | undefined, maxLen = 140): string {
  const cleaned = (stemText ?? "").replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export async function getStudentLongitudinalProfile(
  studentId: string,
  rawFilters?: StudentLongitudinalProfileParams,
): Promise<StudentLongitudinalProfileResult> {
  const filters = rawFilters
    ? StudentLongitudinalProfileParamsSchema.parse(rawFilters)
    : {};

  const student = await prisma.student.findUnique({
    where: { id: studentId },
    select: { id: true, name: true, studentId: true, gender: true },
  });
  if (!student) {
    throw new ServiceError(`学生不存在: ${studentId}`, 404);
  }

  if (filters.semesterId) {
    const sem = await prisma.semester.findUnique({
      where: { id: filters.semesterId },
      select: { id: true, deletedAt: true },
    });
    if (!sem) throw new ServiceError(`学期不存在: ${filters.semesterId}`, 404);
    if (sem.deletedAt) throw new ServiceError("学期位于回收站，当前不可用", 409);
  }

  const sessionIds = filters.sessionIds?.length ? Array.from(new Set(filters.sessionIds)) : undefined;
  const materialIds = filters.materialIds?.length ? Array.from(new Set(filters.materialIds)) : undefined;

  const responses = await prisma.studentQuestionResponse.findMany({
    where: {
      studentId,
      AND: [
        { OR: [{ classId: null }, { class: { deletedAt: null, semester: { deletedAt: null } } }] },
        { OR: [{ sessionId: null }, { session: { semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }] } }] },
        ...(filters.semesterId ? [{ OR: [{ class: { semesterId: filters.semesterId } }, { session: { semesterId: filters.semesterId } }] }] : []),
        ...(sessionIds ? [{ sessionId: { in: sessionIds } }] : []),
        ...(materialIds ? [{ sourceAppearance: { materialId: { in: materialIds } } }] : []),
        ...(filters.dateFrom ? [{ occurredAt: { gte: filters.dateFrom } }] : []),
        ...(filters.dateTo ? [{ occurredAt: { lte: filters.dateTo } }] : []),
      ],
    },
    include: {
      question: {
        include: {
          annotations: { where: { isActive: true }, orderBy: { createdAt: "asc" } },
        },
      },
      questionVersion: true,
      sourceAppearance: {
        include: {
          material: { select: { id: true, title: true } },
        },
      },
      session: {
        select: {
          id: true,
          code: true,
          date: true,
          displayLabel: true,
          semesterId: true,
        },
      },
      class: {
        select: { id: true, code: true, name: true },
      },
      initialImageAsset: { select: { id: true } },
      revisedImageAsset: { select: { id: true } },
    },
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const [observationsRaw, encountersRaw, eventsRaw, profileMemory] = await Promise.all([
    prisma.teacherObservation.findMany({
      where: { studentId },
      include: {
        sources: {
          include: {
            communication: {
              select: {
                id: true,
                occurredAt: true,
                sessionId: true,
                session: {
                  select: {
                    id: true,
                    date: true,
                    semesterId: true,
                    semester: { select: { deletedAt: true } },
                    class: { select: { deletedAt: true } },
                  },
                },
              },
            },
            relatedSession: {
              select: {
                id: true,
                date: true,
                semesterId: true,
                semester: { select: { deletedAt: true } },
                class: { select: { deletedAt: true } },
              },
            },
          },
        },
      },
      orderBy: [{ lastDetectedAt: "desc" }, { id: "desc" }],
    }),
    prisma.stepElementEncounter.findMany({
      where: {
        studentId,
        deletedAt: null,
        session: {
          semester: { deletedAt: null },
          OR: [{ classId: null }, { class: { deletedAt: null } }],
          ...(filters.semesterId ? { semesterId: filters.semesterId } : {}),
          ...(sessionIds ? { id: { in: sessionIds } } : {}),
        },
      },
      include: {
        session: { select: { id: true, code: true, date: true, displayLabel: true } },
      },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
    }),
    prisma.event.findMany({
      where: {
        studentId,
        session: {
          semester: { deletedAt: null },
          OR: [{ classId: null }, { class: { deletedAt: null } }],
          ...(filters.semesterId ? { semesterId: filters.semesterId } : {}),
          ...(sessionIds ? { id: { in: sessionIds } } : {}),
        },
      },
      include: {
        session: { select: { id: true, code: true, date: true, displayLabel: true } },
      },
      orderBy: [{ createdAt: "asc" }],
    }),
    getStudentProfileMemory(studentId),
  ]);

  const observations = observationsRaw.map((obs) => {
    const validSources = obs.sources.filter((src) => {
      const commSess = src.communication.session;
      const alive = !commSess.semester.deletedAt && !commSess.class?.deletedAt;
      if (!alive) return false;
      if (filters.semesterId && commSess.semesterId !== filters.semesterId) return false;
      return true;
    });
    const sessionIdsLinked = new Set<string>();
    const datesLinked = new Set<string>();
    for (const src of validSources) {
      sessionIdsLinked.add(src.communication.sessionId);
      if (src.relatedSessionId) sessionIdsLinked.add(src.relatedSessionId);
      if (src.communication.occurredAt) datesLinked.add(src.communication.occurredAt.slice(0, 10));
      if (src.communication.session.date) datesLinked.add(src.communication.session.date.slice(0, 10));
      if (src.relatedSession?.date) datesLinked.add(src.relatedSession.date.slice(0, 10));
    }
    if (obs.sources.length === 0) {
      datesLinked.add(obs.lastDetectedAt.toISOString().slice(0, 10));
    }
    return {
      summary: {
        id: obs.id,
        kind: obs.kind,
        topic: obs.topic,
        title: obs.title,
        evidenceSummary: obs.evidenceSummary,
        status: obs.status,
        lastDetectedAt: obs.lastDetectedAt.toISOString(),
      } satisfies LinkedObservationSummary,
      hasRecycledOnlySources: obs.sources.length > 0 && validSources.length === 0,
      sessionIdsLinked,
      datesLinked,
    };
  }).filter((o) => !o.hasRecycledOnlySources);

  function matchObservations(sessionId: string | null, occurredDate: string | null): LinkedObservationSummary[] {
    const datePrefix = occurredDate ? occurredDate.slice(0, 10) : null;
    const matched: LinkedObservationSummary[] = [];
    for (const obs of observations) {
      const bySession = Boolean(sessionId && obs.sessionIdsLinked.has(sessionId));
      const byDate = Boolean(datePrefix && obs.datesLinked.has(datePrefix));
      const unlinkedGlobal = obs.sessionIdsLinked.size === 0 && obs.datesLinked.size === 0;
      if (bySession || byDate || unlinkedGlobal) {
        matched.push(obs.summary);
      }
    }
    return matched;
  }

  const timeline: StudentTimelineItem[] = [];
  const sessionGroups = new Map<string, {
    sessionId: string | null;
    sessionCode: string | null;
    sessionDate: string | null;
    displayLabel: string | null;
    classId: string | null;
    className: string | null;
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    promptedCorrectCount: number;
  }>();
  const errorMap = new Map<string, LongitudinalErrorBucket>();

  for (const resp of responses) {
    const layers = projectResponseLayers(resp);
    const classification = ResponseClassificationSchema.parse(resp.classification);
    const submissionStatus = SubmissionStatusSchema.parse(resp.submissionStatus);
    const linkedObservations = matchObservations(resp.sessionId, resp.session?.date ?? resp.occurredAt);
    const activeTags = resp.question.annotations
      .filter(ann => !ann.questionVersionId || ann.questionVersionId === resp.questionVersionId)
      .map((ann) => ({
      id: ann.id,
      dimension: ann.dimension,
      tag: ann.tag,
      description: ann.description,
      source: ann.source,
    }));

    const item: StudentTimelineItem = {
      responseId: resp.id,
      occurredAt: resp.occurredAt,
      sessionId: resp.sessionId,
      sessionCode: resp.session?.code ?? null,
      sessionDate: resp.session?.date ?? null,
      classId: resp.classId,
      className: resp.class ? (resp.class.name ?? resp.class.code) : null,
      materialId: resp.sourceAppearance?.materialId ?? null,
      materialTitle: resp.sourceAppearance?.material.title ?? null,
      questionId: resp.questionId,
      questionNo: resp.sourceAppearance?.questionNo ?? null,
      questionVersionNumber: resp.questionVersion.versionNumber,
      stemPreview: stemSnippet(resp.questionVersion.stemText),
      classification,
      submissionStatus,
      assistLevel: resp.assistLevel,
      outcome: resp.outcome,
      originalLayer: {
        initialAnswerText: layers.originalLayer.initialAnswerText,
        initialImageAssetId: resp.initialImageAsset?.id ?? layers.originalLayer.initialImageAssetId,
        prompts: layers.originalLayer.prompts,
        revisedAnswerText: layers.originalLayer.revisedAnswerText,
        revisedImageAssetId: resp.revisedImageAsset?.id ?? layers.originalLayer.revisedImageAssetId,
        score: layers.gradingLayer.score,
        maxScore: layers.gradingLayer.maxScore ?? resp.sourceAppearance?.maxScore ?? null,
        teacherComment: layers.teacherLayer.teacherComment,
        aiDiagnosis: layers.aiDiagnosisLayer,
      },
      activeTags,
      linkedObservations,
    };
    timeline.push(item);

    const sKey = resp.sessionId ?? "__unlinked_session__";
    const group = sessionGroups.get(sKey) ?? {
      sessionId: resp.sessionId,
      sessionCode: resp.session?.code ?? null,
      sessionDate: resp.session?.date ?? null,
      displayLabel: resp.session?.displayLabel ?? null,
      classId: resp.classId,
      className: resp.class ? (resp.class.name ?? resp.class.code) : null,
      submittedCount: 0,
      assignedCount: 0,
      independentCorrectCount: 0,
      promptedCorrectCount: 0,
    };
    if (isSubmittedResponse(submissionStatus)) group.submittedCount += 1;
    if (isAssignedResponse(submissionStatus)) group.assignedCount += 1;
    if (isIndependentCorrect(classification)) group.independentCorrectCount += 1;
    if (classification === "prompted_correct") group.promptedCorrectCount += 1;
    sessionGroups.set(sKey, group);

    if (ERROR_AND_PROMPTED_CLASSIFICATIONS.has(classification)) {
      const kcTags = activeTags.filter((t) => isKnowledgeOrCapabilityDimension(t.dimension));
      const bucketTags = kcTags.length > 0
        ? kcTags.map((t) => ({ dimension: t.dimension, tag: t.tag }))
        : [{ dimension: "knowledge_point", tag: "未标注知识点" }];
      for (const bt of bucketTags) {
        const key = `${bt.dimension}\0${bt.tag}\0${classification}`;
        const bucket = errorMap.get(key) ?? {
          dimension: bt.dimension,
          tag: bt.tag,
          classification,
          count: 0,
          responseIds: [],
          evidenceSnippets: [],
        };
        if (!bucket.responseIds.includes(resp.id)) {
          bucket.count += 1;
          bucket.responseIds.push(resp.id);
          bucket.evidenceSnippets.push({
            responseId: resp.id,
            questionId: resp.questionId,
            questionNo: item.questionNo,
            occurredAt: resp.occurredAt,
            initialAnswerText: item.originalLayer.initialAnswerText,
            prompts: item.originalLayer.prompts,
            teacherComment: item.originalLayer.teacherComment,
            linkedObservations,
          });
        }
        errorMap.set(key, bucket);
      }
    }
  }

  const sessionSummaries: LongitudinalSessionSummary[] = Array.from(sessionGroups.values()).map((g) => ({
    ...g,
    independentCorrectRateBySubmitted: makeRate(g.independentCorrectCount, g.submittedCount),
    independentCorrectRateByAssigned: makeRate(g.independentCorrectCount, g.assignedCount),
    promptedCorrectRateBySubmitted: makeRate(g.promptedCorrectCount, g.submittedCount),
    linkedObservations: matchObservations(g.sessionId, g.sessionDate),
    stepEncounters: encountersRaw
      .filter((e) => e.sessionId === g.sessionId)
      .map((e) => ({
        id: e.id,
        encounterId: e.encounterId,
        elementNumber: e.elementNumber,
        elementSymbol: e.elementSymbol,
        elementName: e.elementName,
        action: e.action,
        knowledgePointName: e.knowledgePointName,
        occurredAt: e.occurredAt,
      })),
    classroomEvents: eventsRaw
      .filter((ev) => ev.sessionId === g.sessionId)
      .map((ev) => ({
        id: ev.id,
        type: ev.type,
        description: ev.description,
        createdAt: ev.createdAt.toISOString(),
      })),
  }));

  const errorDistribution = Array.from(errorMap.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag) || a.classification.localeCompare(b.classification),
  );

  const paperComparability: TimelineComparabilityEntry[] = [];
  if (filters.includeComparability !== false) {
    const checkpoints: Array<{
      materialId: string | null;
      materialTitle: string | null;
      sessionId: string | null;
      questionIds: string[];
    }> = [];
    for (const item of timeline) {
      const last = checkpoints.at(-1);
      if (
        last
        && last.sessionId === item.sessionId
        && last.materialId === item.materialId
      ) {
        if (!last.questionIds.includes(item.questionId)) {
          last.questionIds.push(item.questionId);
        }
      } else {
        checkpoints.push({
          materialId: item.materialId,
          materialTitle: item.materialTitle,
          sessionId: item.sessionId,
          questionIds: [item.questionId],
        });
      }
    }

    for (let i = 1; i < checkpoints.length; i += 1) {
      const prev = checkpoints[i - 1];
      const curr = checkpoints[i];
      const compInput: PaperComparabilityInput = {
        sessionAId: prev.sessionId ?? undefined, sessionBId: curr.sessionId ?? undefined,
        materialAId: prev.materialId ?? undefined, materialBId: curr.materialId ?? undefined,
        questionIdsA: prev.questionIds, questionIdsB: curr.questionIds,
      };
      const comparability = await evaluatePaperComparability(compInput);
      paperComparability.push({
        fromMaterialId: prev.materialId,
        fromMaterialTitle: prev.materialTitle,
        fromSessionId: prev.sessionId,
        toMaterialId: curr.materialId,
        toMaterialTitle: curr.materialTitle,
        toSessionId: curr.sessionId,
        comparability,
      });
    }
  }

  return {
    student,
    timeline,
    sessionSummaries,
    errorDistribution,
    paperComparability,
    profileMemory,
  };
}

export interface MonthlyClassSummary {
  classId: string | null;
  className: string;
  studentCount: number;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  promptedCorrectCount: number;
  errorCount: number;
  missingCount: number;
  classificationCounts: Record<ResponseClassification, number>;
}

export interface QuestionCrossClassBreakdown {
  classId: string | null;
  className: string;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  promptedCorrectCount: number;
  errorCount: number;
}

export interface QuestionCrossClassRow {
  questionId: string;
  level: string;
  stemText: string | null;
  appearancesSummary: Array<{
    materialId: string;
    materialTitle: string;
    questionNo: string;
    pageStart: number | null;
    pageEnd: number | null;
  }>;
  activeTags: Array<{ id: string; dimension: string; tag: string }>;
  overallStats: {
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    independentCorrectRateBySubmitted: RateMetric;
    independentCorrectRateByAssigned: RateMetric;
    classificationCounts: Record<ResponseClassification, number>;
  };
  byClass: QuestionCrossClassBreakdown[];
}

export interface CrossClassErrorDrillDownItem {
  responseId: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string;
  sessionId: string | null;
  questionId: string;
  occurredAt: string | null;
  initialAnswerText: string | null;
  prompts: PromptEntry[];
  teacherComment: string | null;
  linkedObservations: LinkedObservationSummary[];
}

export interface CrossClassErrorBucket {
  dimension: string;
  tag: string;
  classification: ResponseClassification;
  count: number;
  responseIds: string[];
  drillDownItems: CrossClassErrorDrillDownItem[];
}

export interface MonthlyExamComparisonResult {
  filters: {
    semesterId?: string;
    classIds: string[];
    sessionIds: string[];
    questionIds: string[];
    materialId?: string;
  };
  classSummaries: MonthlyClassSummary[];
  questionCrossClassRows: QuestionCrossClassRow[];
  errorDistribution: CrossClassErrorBucket[];
  comparability: {
    verdict: ComparabilityVerdict;
    reasons: string[];
    pairs: Array<{
      classAId: string | null;
      classAName: string;
      classBId: string | null;
      classBName: string;
      result: PaperComparabilityResultDto;
    }>;
  };
  matrixSummary: Awaited<ReturnType<typeof buildQuestionResponseMatrix>>["summary"];
}

function worstVerdict(a: ComparabilityVerdict, b: ComparabilityVerdict): ComparabilityVerdict {
  if (a === "not_comparable" || b === "not_comparable") return "not_comparable";
  if (a === "partial" || b === "partial") return "partial";
  return "direct";
}

export async function compareMonthlyExamAcrossClasses(
  rawInput: MonthlyExamComparisonInput = {},
): Promise<MonthlyExamComparisonResult> {
  const input = MonthlyExamComparisonInputSchema.parse(rawInput);

  let effectiveQuestionIds = input.questionIds?.length
    ? Array.from(new Set(input.questionIds))
    : undefined;

  if (input.materialId && (!effectiveQuestionIds || effectiveQuestionIds.length === 0)) {
    const material = await prisma.sourceMaterial.findUnique({
      where: { id: input.materialId },
      select: { id: true },
    });
    if (!material) {
      throw new ServiceError(`试卷来源材料不存在: ${input.materialId}`, 404);
    }
    const appearances = await prisma.questionSourceAppearance.findMany({
      where: { materialId: input.materialId },
      select: { questionId: true },
      orderBy: [{ createdAt: "asc" }, { questionNo: "asc" }],
    });
    effectiveQuestionIds = Array.from(new Set(appearances.map((a) => a.questionId)));
  }

  const matrix = await buildQuestionResponseMatrix({
    semesterId: input.semesterId,
    classIds: input.classIds,
    sessionIds: input.sessionIds,
    questionIds: effectiveQuestionIds,
  });

  const orderedQuestionIds = matrix.columns.map((c) => c.questionId);
  const studentIds = Array.from(new Set(matrix.rows.map((r) => r.studentId)));

  const [annotationsRaw, observationsRaw] = await Promise.all([
    orderedQuestionIds.length > 0
      ? prisma.questionAnnotation.findMany({
          where: { questionId: { in: orderedQuestionIds }, isActive: true },
          select: { id: true, questionId: true, dimension: true, tag: true },
          orderBy: { createdAt: "asc" },
        })
      : [],
    studentIds.length > 0
      ? prisma.teacherObservation.findMany({
          where: { studentId: { in: studentIds } },
          include: {
            sources: {
              include: {
                communication: {
                  select: {
                    sessionId: true,
                    occurredAt: true,
                    session: {
                      select: {
                        date: true,
                        semesterId: true,
                        semester: { select: { deletedAt: true } },
                        class: { select: { deletedAt: true } },
                      },
                    },
                  },
                },
                relatedSession: {
                  select: {
                    date: true,
                    semester: { select: { deletedAt: true } },
                    class: { select: { deletedAt: true } },
                  },
                },
              },
            },
          },
          orderBy: [{ lastDetectedAt: "desc" }, { id: "desc" }],
        })
      : [],
  ]);

  const annotationsByQuestion = new Map<string, Array<{ id: string; dimension: string; tag: string }>>();
  for (const ann of annotationsRaw) {
    const list = annotationsByQuestion.get(ann.questionId) ?? [];
    list.push({ id: ann.id, dimension: ann.dimension, tag: ann.tag });
    annotationsByQuestion.set(ann.questionId, list);
  }

  const observationsByStudent = new Map<string, Array<{
    summary: LinkedObservationSummary;
    sessionIds: Set<string>;
    dates: Set<string>;
  }>>();
  for (const obs of observationsRaw) {
    const validSources = obs.sources.filter((src) => {
      const s = src.communication.session;
      if (s.semester.deletedAt || s.class?.deletedAt) return false;
      if (input.semesterId && s.semesterId !== input.semesterId) return false;
      return true;
    });
    if (obs.sources.length > 0 && validSources.length === 0) continue;

    const sessionIds = new Set<string>();
    const dates = new Set<string>();
    for (const src of validSources) {
      sessionIds.add(src.communication.sessionId);
      if (src.relatedSessionId) sessionIds.add(src.relatedSessionId);
      if (src.communication.occurredAt) dates.add(src.communication.occurredAt.slice(0, 10));
      if (src.communication.session.date) dates.add(src.communication.session.date.slice(0, 10));
      if (src.relatedSession?.date) dates.add(src.relatedSession.date.slice(0, 10));
    }
    const list = observationsByStudent.get(obs.studentId) ?? [];
    list.push({
      summary: {
        id: obs.id,
        kind: obs.kind,
        topic: obs.topic,
        title: obs.title,
        evidenceSummary: obs.evidenceSummary,
        status: obs.status,
        lastDetectedAt: obs.lastDetectedAt.toISOString(),
      },
      sessionIds,
      dates,
    });
    observationsByStudent.set(obs.studentId, list);
  }

  function matchStudentObservations(studentId: string, sessionId: string | null, occurredAt: string | null): LinkedObservationSummary[] {
    const candidates = observationsByStudent.get(studentId) ?? [];
    const datePrefix = occurredAt ? occurredAt.slice(0, 10) : null;
    return candidates
      .filter((c) => {
        if (sessionId && c.sessionIds.has(sessionId)) return true;
        if (datePrefix && c.dates.has(datePrefix)) return true;
        return c.sessionIds.size === 0 && c.dates.size === 0;
      })
      .map((c) => c.summary);
  }

  const classMap = new Map<string, {
    classId: string | null;
    className: string;
    students: Set<string>;
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    promptedCorrectCount: number;
    errorCount: number;
    missingCount: number;
    classificationCounts: Record<ResponseClassification, number>;
    sessionIds: Set<string>;
    questionIds: Set<string>;
  }>();

  for (const row of matrix.rows) {
    const cKey = row.classId ?? "__unassigned__";
    const cEntry = classMap.get(cKey) ?? {
      classId: row.classId,
      className: row.className ?? "未分班",
      students: new Set<string>(),
      submittedCount: 0,
      assignedCount: 0,
      independentCorrectCount: 0,
      promptedCorrectCount: 0,
      errorCount: 0,
      missingCount: 0,
      classificationCounts: emptyClassificationCounts(),
      sessionIds: new Set<string>(),
      questionIds: new Set<string>(),
    };
    cEntry.students.add(row.studentId);
    if (row.sessionId) cEntry.sessionIds.add(row.sessionId);

    for (const qId of orderedQuestionIds) {
      const cell = row.cells[qId];
      if (!cell || cell.submissionStatus === "not_collected") continue;
      cEntry.questionIds.add(qId);
      if (cell.sessionId) cEntry.sessionIds.add(cell.sessionId);
      const subStatus = cell.submissionStatus;
      if (isSubmittedResponse(subStatus)) cEntry.submittedCount += 1;
      if (isAssignedResponse(subStatus)) cEntry.assignedCount += 1;
      if (isIndependentCorrect(cell.classification)) cEntry.independentCorrectCount += 1;
      if (cell.classification === "prompted_correct") cEntry.promptedCorrectCount += 1;
      if (cell.classification === "independent_wrong" || cell.classification === "prompted_wrong") {
        cEntry.errorCount += 1;
      }
      if (cell.classification === "missing") cEntry.missingCount += 1;
      if (subStatus !== "not_assigned" && !(subStatus === "submitted" && cell.outcome === "ungraded")) {
        cEntry.classificationCounts[cell.classification] += 1;
      }
    }
    classMap.set(cKey, cEntry);
  }

  const classEntries = Array.from(classMap.values()).sort((a, b) =>
    a.className.localeCompare(b.className),
  );

  const classSummaries: MonthlyClassSummary[] = classEntries.map((c) => ({
    classId: c.classId,
    className: c.className,
    studentCount: c.students.size,
    submittedCount: c.submittedCount,
    assignedCount: c.assignedCount,
    independentCorrectCount: c.independentCorrectCount,
    independentCorrectRateBySubmitted: makeRate(c.independentCorrectCount, c.submittedCount),
    independentCorrectRateByAssigned: makeRate(c.independentCorrectCount, c.assignedCount),
    promptedCorrectCount: c.promptedCorrectCount,
    errorCount: c.errorCount,
    missingCount: c.missingCount,
    classificationCounts: c.classificationCounts,
  }));

  const questionCrossClassRows: QuestionCrossClassRow[] = matrix.columns.map((col) => {
    const byClass: QuestionCrossClassBreakdown[] = classEntries.map((c) => {
      let submittedCount = 0;
      let assignedCount = 0;
      let independentCorrectCount = 0;
      let promptedCorrectCount = 0;
      let errorCount = 0;
      for (const row of matrix.rows) {
        if ((row.classId ?? "__unassigned__") !== (c.classId ?? "__unassigned__")) continue;
        const cell: MatrixCell | undefined = row.cells[col.questionId];
        if (!cell || cell.submissionStatus === "not_collected") continue;
        if (isSubmittedResponse(cell.submissionStatus)) submittedCount += 1;
        if (isAssignedResponse(cell.submissionStatus)) assignedCount += 1;
        if (isIndependentCorrect(cell.classification)) independentCorrectCount += 1;
        if (cell.classification === "prompted_correct") promptedCorrectCount += 1;
        if (cell.classification === "independent_wrong" || cell.classification === "prompted_wrong") {
          errorCount += 1;
        }
      }
      return {
        classId: c.classId,
        className: c.className,
        submittedCount,
        assignedCount,
        independentCorrectCount,
        independentCorrectRateBySubmitted: makeRate(independentCorrectCount, submittedCount),
        independentCorrectRateByAssigned: makeRate(independentCorrectCount, assignedCount),
        promptedCorrectCount,
        errorCount,
      };
    });

    return {
      questionId: col.questionId,
      level: col.level,
      stemText: col.stemText,
      appearancesSummary: col.appearancesSummary,
      activeTags: annotationsByQuestion.get(col.questionId) ?? [],
      overallStats: col.questionStats,
      byClass,
    };
  });

  const errorMap = new Map<string, CrossClassErrorBucket>();
  for (const row of matrix.rows) {
    for (const qId of orderedQuestionIds) {
      const cell = row.cells[qId];
      if (!cell || !cell.responseId) continue;
      if (!ERROR_AND_PROMPTED_CLASSIFICATIONS.has(cell.classification)) continue;

      const allTags = annotationsByQuestion.get(qId) ?? [];
      const kcTags = allTags.filter((t) => isKnowledgeOrCapabilityDimension(t.dimension));
      const bucketTags = kcTags.length > 0
        ? kcTags.map((t) => ({ dimension: t.dimension, tag: t.tag }))
        : [{ dimension: "knowledge_point", tag: "未标注知识点" }];
      const linkedObservations = matchStudentObservations(row.studentId, cell.sessionId, cell.occurredAt);

      for (const bt of bucketTags) {
        const key = `${bt.dimension}\0${bt.tag}\0${cell.classification}`;
        const bucket = errorMap.get(key) ?? {
          dimension: bt.dimension,
          tag: bt.tag,
          classification: cell.classification,
          count: 0,
          responseIds: [],
          drillDownItems: [],
        };
        if (!bucket.responseIds.includes(cell.responseId)) {
          bucket.count += 1;
          bucket.responseIds.push(cell.responseId);
          bucket.drillDownItems.push({
            responseId: cell.responseId,
            studentId: row.studentId,
            studentName: row.studentName,
            studentCode: row.studentCode,
            classId: row.classId,
            className: row.className ?? "未分班",
            sessionId: cell.sessionId,
            questionId: qId,
            occurredAt: cell.occurredAt,
            initialAnswerText: cell.originalLayer.initialAnswerText,
            prompts: cell.originalLayer.prompts,
            teacherComment: cell.teacherLayer.teacherComment,
            linkedObservations,
          });
        }
        errorMap.set(key, bucket);
      }
    }
  }

  const errorDistribution = Array.from(errorMap.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag) || a.classification.localeCompare(b.classification),
  );

  // Automatic comparability check across participating classes
  let overallVerdict: ComparabilityVerdict = "direct";
  const allReasons = new Set<string>();
  const pairs: MonthlyExamComparisonResult["comparability"]["pairs"] = [];

  if (classEntries.length >= 2) {
    const base = classEntries[0];
    const baseSessionId = base.sessionIds.size === 1 ? Array.from(base.sessionIds)[0] : undefined;
    for (let i = 1; i < classEntries.length; i += 1) {
      const other = classEntries[i];
      const otherSessionId = other.sessionIds.size === 1 ? Array.from(other.sessionIds)[0] : undefined;
      const compInput: PaperComparabilityInput = baseSessionId && otherSessionId
        ? { sessionAId: baseSessionId, sessionBId: otherSessionId,
            materialAId: input.materialId, materialBId: input.materialId,
            questionIdsA: [...base.questionIds], questionIdsB: [...other.questionIds] }
        : {
            questionIdsA: Array.from(base.questionIds),
            questionIdsB: Array.from(other.questionIds),
          };
      const result = await evaluatePaperComparability(compInput);
      overallVerdict = worstVerdict(overallVerdict, result.comparable);
      for (const r of result.reasons) allReasons.add(r);
      pairs.push({
        classAId: base.classId,
        classAName: base.className,
        classBId: other.classId,
        classBName: other.className,
        result,
      });
    }
  } else if (orderedQuestionIds.length > 0) {
    overallVerdict = "not_comparable";
    allReasons.add("缺少第二个班级，仅可分析各题作答率");
  } else {
    overallVerdict = "not_comparable";
    allReasons.add("当前筛选条件下暂无已入库作答记录");
  }

  return {
    filters: {
      semesterId: input.semesterId,
      classIds: matrix.filters.classIds,
      sessionIds: matrix.filters.sessionIds,
      questionIds: orderedQuestionIds,
      materialId: input.materialId,
    },
    classSummaries,
    questionCrossClassRows,
    errorDistribution,
    comparability: {
      verdict: overallVerdict,
      reasons: Array.from(allReasons),
      pairs,
    },
    matrixSummary: matrix.summary,
  };
}
