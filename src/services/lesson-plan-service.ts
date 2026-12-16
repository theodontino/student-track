import { currentPolicy } from "./evaluation/teaching-decisions";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { PlanInput } from "@/lib/contracts/lesson-plan";
import type { LessonInput } from "@/lib/contracts/lesson-preparation";
import {
  AnnotationSourceSchema,
  QuestionAnalysisStatusSchema,
  QuestionChangeKindSchema,
  QuestionCreatedBySchema,
  type QuestionAnnotationDto,
  type QuestionVersionDto,
} from "@/lib/contracts/question-bank";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
import {
  evaluatePrerequisiteVerification,
  type SemanticAssetInfo,
} from "@/lib/question-bank/semantic-ir";
import { prepareLesson } from "./lesson-preparation-service";
import { bankWordForTargets } from "./bank-word";

type Activity = {
  questionId: string;
  versionId: string;
  role: string;
  instruction: string;
  minutes: number;
  lock: "none" | "question" | "module";
};
type OriginSummary = {
  selectionSnapshotId: string | null;
  responseId: string | null;
  sourceResponseIds: string[];
  denominatorMode: string | null;
};
type EntryOption = {
  when: string;
  number: number;
  role: string;
  instruction: string;
  alternativeQuestionId: string | null;
  alternativeVersionId: string | null;
};
type BackupCandidate = {
  questionId: string;
  versionId: string;
  triggerCondition: string;
};
type StaleSlot = {
  number: number;
  questionId: string;
  pinnedVersionId: string;
  currentVersionId: string;
  reason: string;
};
type SlotConflict = {
  number: number;
  questionId: string;
  versionId: string;
  reason: string;
};
type Lesson = {
  teachingPolicy?: Awaited<ReturnType<typeof currentPolicy>>;
  title: string;
  brief: LessonInput;
  studentIds: string[];
  activities: Activity[];
  walkMinutes: number;
  carryMinutes: number;
  evidenceIds: string[];
  memoryIds: string[];
  annotationIds: Record<string, string[]>;
  issues: string[];
  classId: string;
  semesterId: string;
  origin: OriginSummary;
  entryOptions: EntryOption[];
  backupCandidates: BackupCandidate[];
  backupCandidatesSource: "recomputed_from_current_pool";
  staleSlots: StaleSlot[];
};
function safeParseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

type PinnedSlotInput = Pick<Activity, "questionId" | "versionId"> & {
  number?: number;
};

type PinnedVersionRow = {
  id: string;
  questionId: string;
  versionNumber: number;
  changeKind: string;
  sharedStemText: string | null;
  stemText: string;
  optionsJson: string;
  answerText: string | null;
  analysisText: string | null;
  analysisStatus: string;
  originalImageAssetId: string | null;
  diagramAssetIdsJson: string;
  createdBy: string;
  changeNote: string | null;
  createdAt: Date;
  question: {
    id: string;
    currentVersionId: string | null;
    appearances: Array<{ materialId: string }>;
    annotations: Array<{
      id: string;
      questionId: string;
      questionVersionId: string | null;
      dimension: string;
      tag: string;
      source: string;
      targetPart: string | null;
      description: string | null;
      evidence: string | null;
      supersedesId: string | null;
      isActive: boolean;
      createdAt: Date;
    }>;
  };
};

/** Re-verify every slot's pinned (questionId, versionId) independently of the 200-item candidate pool. */
export async function verifyPinnedLessonActivities(
  activities: PinnedSlotInput[],
  brief: Pick<LessonInput, "materialIds" | "excludedKnowledgeTags" | "verificationMode" | "coveredPrerequisites" | "progressByStudent">,
  db: PrismaClient | Prisma.TransactionClient = prisma,
) {
  if (!activities.length) {
    return {
      slotConflicts: [] as SlotConflict[],
      verifiedPrerequisitesByKey: new Map<string, string[]>(),
      versionMap: new Map<string, PinnedVersionRow>(),
    };
  }
  const uniquePairs = [
    ...new Map(
      activities.map((a) => [
        `${a.questionId}:${a.versionId}`,
        { id: a.versionId, questionId: a.questionId },
      ]),
    ).values(),
  ];
  const versions = await db.questionVersion.findMany({
    where: { OR: uniquePairs },
    select: {
      id: true,
      questionId: true,
      versionNumber: true,
      changeKind: true,
      sharedStemText: true,
      stemText: true,
      optionsJson: true,
      answerText: true,
      analysisText: true,
      analysisStatus: true,
      originalImageAssetId: true,
      diagramAssetIdsJson: true,
      createdBy: true,
      changeNote: true,
      createdAt: true,
      question: {
        select: {
          id: true,
          currentVersionId: true,
          appearances: { select: { materialId: true } },
          annotations: {
            where: { isActive: true },
            select: {
              id: true,
              questionId: true,
              questionVersionId: true,
              dimension: true,
              tag: true,
              source: true,
              targetPart: true,
              description: true,
              evidence: true,
              supersedesId: true,
              isActive: true,
              createdAt: true,
            },
          },
        },
      },
    },
  });
  const versionMap = new Map(
    versions.map((v) => [`${v.questionId}:${v.id}`, v]),
  );
  const versionDtoMap = new Map<string, QuestionVersionDto>();
  const allAssetIdSet = new Set<string>();
  for (const v of versions) {
    const diagramAssetIds = safeParseStringArray(v.diagramAssetIdsJson);
    if (v.originalImageAssetId) allAssetIdSet.add(v.originalImageAssetId);
    for (const assetId of diagramAssetIds) {
      if (assetId) allAssetIdSet.add(assetId);
    }
    versionDtoMap.set(`${v.questionId}:${v.id}`, {
      id: v.id,
      questionId: v.questionId,
      versionNumber: v.versionNumber,
      changeKind: QuestionChangeKindSchema.parse(v.changeKind),
      sharedStemText: v.sharedStemText,
      stemText: v.stemText,
      options: safeParseStringArray(v.optionsJson),
      answerText: v.answerText,
      analysisText: v.analysisText,
      analysisStatus: QuestionAnalysisStatusSchema.parse(v.analysisStatus),
      originalImageAssetId: v.originalImageAssetId,
      diagramAssetIds,
      createdBy: QuestionCreatedBySchema.parse(v.createdBy),
      changeNote: v.changeNote,
      createdAt: v.createdAt.toISOString(),
    });
  }
  const allAssetIds = [...allAssetIdSet];
  const [assetRows, derivRows] = allAssetIds.length
    ? await Promise.all([
        db.questionAsset.findMany({
          where: { id: { in: allAssetIds } },
          select: {
            id: true,
            assetKind: true,
            mimeType: true,
            width: true,
            height: true,
            derivedFromAssetId: true,
          },
        }),
        db.questionAsset.findMany({
          where: {
            derivedFromAssetId: { in: allAssetIds },
            assetKind: "display_derivative",
          },
          select: {
            id: true,
            derivedFromAssetId: true,
          },
        }),
      ])
    : [[], []];
  const derivBySourceId = new Map<string, string>();
  for (const d of derivRows) {
    if (d.derivedFromAssetId) {
      derivBySourceId.set(d.derivedFromAssetId, d.id);
    }
  }
  const semanticAssetById = new Map<string, SemanticAssetInfo>();
  for (const row of assetRows) {
    const derivId = derivBySourceId.get(row.id) ?? null;
    semanticAssetById.set(row.id, {
      id: row.id,
      assetKind: row.assetKind,
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      derivedFromAssetId: row.derivedFromAssetId,
      displayDerivativeAssetId: derivId,
      displayDerivativeReady: Boolean(derivId),
    });
  }
  const materialSet = brief?.materialIds?.length
    ? new Set(brief.materialIds)
    : null;
  const excludedKnowledgeTags = brief?.excludedKnowledgeTags ?? [];
  const verificationMode = brief?.verificationMode ?? "teacher_only";
  const allowedSet =
    brief?.coveredPrerequisites !== undefined
      ? new Set(brief.coveredPrerequisites)
      : null;
  const personalSets =
    brief?.progressByStudent !== undefined
      ? brief.progressByStudent.map((p) => new Set(p.coveredPrerequisites))
      : null;
  const slotConflicts: SlotConflict[] = [];
  const verifiedPrerequisitesByKey = new Map<string, string[]>();
  for (let idx = 0; idx < activities.length; idx += 1) {
    const a = activities[idx]!;
    const number = a.number ?? idx + 1;
    const key = `${a.questionId}:${a.versionId}`;
    const dbVer = versionMap.get(key);
    const versionDto = versionDtoMap.get(key);
    if (!dbVer || !versionDto) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "version_missing",
      });
      continue;
    }
    if (
      materialSet &&
      !dbVer.question.appearances.some((app) => materialSet.has(app.materialId))
    ) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "outside_material_scope",
      });
      continue;
    }
    if (
      hasExcludedTag(
        dbVer.question.annotations,
        a.versionId,
        excludedKnowledgeTags,
      )
    ) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "excluded_knowledge_tag",
      });
      continue;
    }
    const annotationDtos: QuestionAnnotationDto[] =
      dbVer.question.annotations.map((ann) => ({
        id: ann.id,
        questionId: ann.questionId,
        questionVersionId: ann.questionVersionId ?? null,
        dimension: ann.dimension,
        tag: ann.tag,
        description: ann.description,
        evidence: ann.evidence,
        targetPart: ann.targetPart,
        source: AnnotationSourceSchema.parse(ann.source),
        supersedesId: ann.supersedesId,
        isActive: ann.isActive,
        createdAt: ann.createdAt.toISOString(),
      }));
    const assetIds = [
      ...new Set([
        ...versionDto.diagramAssetIds,
        ...(versionDto.originalImageAssetId
          ? [versionDto.originalImageAssetId]
          : []),
      ]),
    ];
    const assets = assetIds
      .map((id) => semanticAssetById.get(id))
      .filter((asset): asset is SemanticAssetInfo => Boolean(asset));
    const verification = evaluatePrerequisiteVerification({
      currentVersion: versionDto,
      annotations: annotationDtos,
      assets,
      verificationMode,
    });
    if (!verification.eligible) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: verification.reason ?? "verification_failed",
      });
      continue;
    }
    const prereqTags = verification.verifiedPrerequisites.map((p) => p.tag);
    if (allowedSet && prereqTags.some((tag) => !allowedSet.has(tag))) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "beyond_covered_prerequisites",
      });
      continue;
    }
    if (
      personalSets &&
      prereqTags.some((tag) =>
        personalSets.some((covered) => !covered.has(tag)),
      )
    ) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "beyond_student_progress",
      });
      continue;
    }
    verifiedPrerequisitesByKey.set(key, prereqTags);
  }
  return {
    slotConflicts,
    verifiedPrerequisitesByKey,
    versionMap,
  };
}
function normalizeTag(value: string) {
  return value.trim().normalize("NFKC").toLowerCase();
}
function tagMatches(candidate: string, target: string) {
  const nc = normalizeTag(candidate);
  const nt = normalizeTag(target);
  return Boolean(nt) && (nc === nt || nc.includes(nt));
}
export function hasExcludedTag(
  annotations: Array<{ tag: string; questionVersionId: string | null }>,
  versionId: string,
  excludedTags: string[],
) {
  if (!excludedTags.length) return false;
  return excludedTags.some((excl) =>
    annotations.some(
      (ann) =>
        (!ann.questionVersionId || ann.questionVersionId === versionId) &&
        tagMatches(ann.tag, excl),
    ),
  );
}
const conflict = (
  message: string,
  choices?: string[],
  extra?: Record<string, unknown>,
): never => {
  throw new ApiError(message, 409, "conflict", false, {
    ...(choices ? { choices } : {}),
    ...(extra ?? {}),
  });
};
function invalid(message: string): never {
  throw new ApiError(message, 400, "invalid_request", false);
}
function present(
  lesson: Lesson,
  revision: number,
  saved: boolean,
  duplicate = false,
) {
  const activities = lesson.activities.map((a, i) => ({ ...a, number: i + 1 }));
  const exerciseMinutes = activities.reduce((total, a) => total + a.minutes, 0);
  return {
    revision,
    saved,
    duplicate,
    lesson: { ...lesson, activities },
    exerciseMinutes,
    totalMinutes: exerciseMinutes + lesson.walkMinutes + lesson.carryMinutes,
    assessments: activities
      .filter((a) => /测|诊断|检验/.test(a.role))
      .map(({ number, role, questionId, versionId }) => ({
        number,
        role,
        questionId,
        versionId,
      })),
  };
}

// Change the fewest unlocked slots possible. Explicit time edits have priority.
function balance(lesson: Lesson, fixed: Set<Activity>) {
  let delta =
    lesson.brief.minutes -
    lesson.carryMinutes -
    lesson.walkMinutes -
    lesson.activities.reduce((t, a) => t + a.minutes, 0);
  const flexible = lesson.activities
    .filter((a) => a.lock !== "module" && !fixed.has(a))
    .sort((a, b) => b.minutes - a.minutes);
  for (const a of flexible) {
    if (!delta) break;
    const adjustment = Math.max(1 - a.minutes, delta);
    a.minutes += adjustment;
    delta -= adjustment;
  }
  if (delta)
    conflict(
      "当前时间约束无法同时满足",
      delta < 0
        ? ["增加总课时", "减少巡堂或遗留时间", "解锁或删除非必要模块"]
        : ["增加巡堂时间", "解锁一个模块分配剩余时间"],
    );
}

async function findPriorSave(
  db: PrismaClient | Prisma.TransactionClient,
  jobId: string,
  requestKey: string,
  hash: string,
) {
  const prior = await db.agentCheckpoint.findUnique({
    where: { jobId_requestKey: { jobId, requestKey } },
  });
  if (!prior) return null;
  const snapshot = JSON.parse(prior.snapshot);
  if (snapshot.hash !== hash) conflict("请求键已用于不同版本或内容");
  return present(
    {
      ...snapshot.lesson,
      backupCandidatesSource:
        snapshot.lesson.backupCandidatesSource ?? "recomputed_from_current_pool",
    },
    prior.revision,
    true,
    true,
  );
}

export async function planLesson(input: PlanInput) {
  const { targetSessionId, action, revision, requestKey } = input;
  const session = await prisma.classSession.findFirst({
    where: {
      id: targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { classId: true, semesterId: true, date:true },
  });
  if (!session?.classId)
    throw new ApiError("目标班级课次不可用", 404, "not_found");
  const jobId = "lesson:" + targetSessionId;
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const latest = await prisma.agentCheckpoint.findFirst({
    where: { jobId, ...(action === "read" ? { revision } : {}) },
    orderBy: { revision: "desc" },
  });
  if (latest && !JSON.parse(latest.snapshot).lesson)
    conflict("同名历史检查点已占用，请核对");
  const prev: Lesson | undefined = latest
    ? JSON.parse(latest.snapshot).lesson
    : undefined;
  if (
    prev &&
    (prev.classId !== session.classId || prev.semesterId !== session.semesterId)
  )
    conflict("课次归属已改变");
  if (action === "read") {
    if (!latest || !prev)
      throw new ApiError("未找到此课次教案", 404, "not_found");
    return present(
      {
        ...prev,
        backupCandidatesSource:
          prev.backupCandidatesSource ?? "recomputed_from_current_pool",
      },
      latest.revision,
      true,
    );
  }
  if (action === "save") {
    if (!requestKey || revision === undefined)
      invalid("保存需要 requestKey 和 revision，首次为 0");
    const saved = await findPriorSave(prisma, jobId, requestKey, hash);
    if (saved) return saved;
  }
  const base = latest?.revision ?? 0;
  if (revision !== undefined && revision !== base)
    conflict("教案已变化，请读取当前版本");
  if (prev && input.brief)
    invalid("局部调整只接收修改项，不能覆盖已保存的备课条件");
  if (!prev && !input.brief) invalid("首次备课需要 brief");
  const brief: LessonInput = prev?.brief ?? {
    ...input.brief!,
    operation: "prepare_lesson",
    targetSessionId,
  };
  if (input.minutes) brief.minutes = input.minutes;
  const teachingPolicy = await currentPolicy(prisma,session.classId,session.date);
  const effectiveBrief = teachingPolicy ? {...brief,
    excludedKnowledgeTags:[...new Set([...(brief.excludedKnowledgeTags??[]), ...teachingPolicy.excluded])],
  } : brief;
  const draft = await prepareLesson(effectiveBrief,true);
  if (
    prev &&
    JSON.stringify(prev.studentIds) !== JSON.stringify(draft.studentIds)
  )
    conflict("课次名单已变化，请重新核对");
  const { proposal } = draft;
  const pool = [
    ...proposal.activities.map((a) => a.question),
    ...proposal.alternatives,
  ];
  const prevAnnotationIds = prev?.annotationIds ?? {};
  const lesson: Lesson = prev
    ? {
        ...prev,
        origin: prev.origin ?? draft.origin,
        entryOptions: prev.entryOptions ?? [],
        backupCandidates: prev.backupCandidates ?? [],
        backupCandidatesSource:
          prev.backupCandidatesSource ?? "recomputed_from_current_pool",
        staleSlots: prev.staleSlots ?? [],
      }
    : {
        brief,
        title: "课堂练习",
        classId: session.classId,
        semesterId: session.semesterId,
        studentIds: draft.studentIds,
        walkMinutes: 0,
        carryMinutes: 0,
        issues: [],
        memoryIds: [],
        annotationIds: {},
        evidenceIds: [],
        origin: draft.origin,
        entryOptions: [],
        backupCandidates: [],
        backupCandidatesSource: "recomputed_from_current_pool",
        staleSlots: [],
        activities: proposal.activities.map((a) => ({
          role: a.role,
          instruction: a.instruction,
          minutes: a.minutes ?? 1,
          questionId: a.question.questionId,
          versionId: a.question.currentVersionId,
          lock: "none",
        })),
      };
  lesson.title = input.title ?? lesson.title;
  lesson.walkMinutes = input.walkMinutes ?? lesson.walkMinutes;
  lesson.carryMinutes = input.carryMinutes ?? lesson.carryMinutes;
  lesson.memoryIds = [
    ...new Set([
      ...(prev?.memoryIds ?? []),
      ...draft.confirmedMemories.map((m) => m.memoryId),
    ]),
  ];
  lesson.evidenceIds = [
    ...new Set([
      ...(prev?.evidenceIds ?? []),
      ...draft.evidence.map((r) => r.id),
    ]),
  ];
  lesson.origin = prev?.origin
    ? {
        selectionSnapshotId:
          prev.origin.selectionSnapshotId ?? draft.origin.selectionSnapshotId,
        responseId: prev.origin.responseId ?? draft.origin.responseId,
        sourceResponseIds: [
          ...new Set([
            ...prev.origin.sourceResponseIds,
            ...draft.origin.sourceResponseIds,
          ]),
        ],
        denominatorMode:
          prev.origin.denominatorMode ?? draft.origin.denominatorMode,
      }
    : draft.origin;
  if (!prev && lesson.activities.length) {
    const available = brief.minutes - lesson.walkMinutes - lesson.carryMinutes;
    const count = lesson.activities.length;
    if (available >= count) {
      const assessment =
        count >= 3
          ? Math.min(10, Math.max(1, Math.floor(available / (count + 2))))
          : 0;
      const remaining = available - 2 * assessment;
      const slots = count - (assessment ? 2 : 0);
      let n = 0;
      lesson.activities.forEach((a, i) => {
        a.minutes =
          assessment && (i === 0 || i === count - 1)
            ? assessment
            : Math.floor(remaining / slots) + Number(n++ < remaining % slots);
      });
    }
  }
  const fixed = new Set<Activity>();
  const changedActivities = new Set<Activity>(
    prev ? [] : lesson.activities,
  );
  const seen = new Set<number>();
  const removed = new Set<Activity>();
  for (const e of input.edits ?? []) {
    const a = lesson.activities[e.number - 1];
    if (!a || seen.has(e.number))
      invalid("题号不存在或重复，请按原教案编号修改");
    seen.add(e.number);
    const changing =
      e.remove || e.replacement || e.minutes || e.role || e.instruction;
    if (
      changing &&
      (a.lock === "module" ||
        (a.lock === "question" && (e.remove || e.replacement)))
    )
      conflict("锁定项不可调整", ["单独解锁后再改", "选择未锁定模块"]);
    if (e.remove) {
      if (Object.keys(e).length !== 2) invalid("删除不能同时修改");
      removed.add(a);
      continue;
    }
    if (e.lock) a.lock = e.lock;
    if (e.replacement) {
      Object.assign(a, e.replacement);
      changedActivities.add(a);
    }
    if (e.minutes) {
      a.minutes = e.minutes;
      fixed.add(a);
    }
    if (e.role) a.role = e.role;
    if (e.instruction) a.instruction = e.instruction;
  }
  lesson.activities = lesson.activities.filter((a) => !removed.has(a));
  for (const item of input.add ?? []) {
    const a: Activity = { ...item, lock: "none" };
    const exit = lesson.activities.findIndex((slot) =>
      slot.role.startsWith("出门测"),
    );
    lesson.activities.splice(exit < 0 ? lesson.activities.length : exit, 0, a);
    fixed.add(a);
    changedActivities.add(a);
  }
  if (
    lesson.activities.length > 30 ||
    new Set(lesson.activities.map((a) => a.questionId)).size !==
      lesson.activities.length
  )
    invalid("每节课最多 30 道，不能重复选题");
  const retainedSlots = lesson.activities.flatMap((a, idx) =>
    changedActivities.has(a)
      ? []
      : [{ questionId: a.questionId, versionId: a.versionId, number: idx + 1 }],
  );
  const pinnedCheck = await verifyPinnedLessonActivities(retainedSlots, effectiveBrief);
  const pinnedConflictByNumber = new Map(
    pinnedCheck.slotConflicts.map((c) => [c.number, c]),
  );
  const slotConflicts: SlotConflict[] = [];
  const staleSlots: StaleSlot[] = [];
  lesson.activities.forEach((a, idx) => {
    const number = idx + 1;
    const poolItem = pool.find(
      (q) => q.questionId === a.questionId && q.currentVersionId === a.versionId,
    );
    if (changedActivities.has(a)) {
      if (!poolItem) {
        slotConflicts.push({
          number,
          questionId: a.questionId,
          versionId: a.versionId,
          reason: "not_in_current_pool_or_version_mismatch",
        });
      }
      return;
    }
    const pinnedConflict = pinnedConflictByNumber.get(number);
    if (pinnedConflict) {
      slotConflicts.push(pinnedConflict);
      return;
    }
    const dbVer = pinnedCheck.versionMap.get(`${a.questionId}:${a.versionId}`);
    if (!poolItem) {
      const currentVersionId = dbVer?.question.currentVersionId ?? a.versionId;
      const reason =
        currentVersionId !== a.versionId
          ? "question_revised"
          : "outside_candidate_pool";
      if (a.lock === "module" || a.lock === "question") {
        staleSlots.push({
          number,
          questionId: a.questionId,
          pinnedVersionId: a.versionId,
          currentVersionId,
          reason,
        });
      } else {
        slotConflicts.push({
          number,
          questionId: a.questionId,
          versionId: a.versionId,
          reason,
        });
      }
    }
  });
  if (slotConflicts.length) {
    conflict(
      `第 ${slotConflicts.map((c) => c.number).join("、")} 题槽位版本或约束已变化，请检查具体槽位`,
      ["在原范围内换题", "核对当前版本", "解锁或调整冲突槽位"],
      { slotConflicts },
    );
  }
  lesson.staleSlots = staleSlots;
  lesson.annotationIds = Object.fromEntries(
    lesson.activities.map((a) => {
      if (!changedActivities.has(a) && prevAnnotationIds[a.questionId]) {
        return [a.questionId, prevAnnotationIds[a.questionId]];
      }
      const poolItem = pool.find(
        (q) =>
          q.questionId === a.questionId && q.currentVersionId === a.versionId,
      );
      if (poolItem) {
        return [
          a.questionId,
          poolItem.matchEvidence.map((m) => m.id).sort(),
        ];
      }
      const dbVer = pinnedCheck.versionMap.get(`${a.questionId}:${a.versionId}`);
      const ids = dbVer
        ? dbVer.question.annotations
            .filter(
              (ann) =>
                (!ann.questionVersionId ||
                  ann.questionVersionId === a.versionId) &&
                brief.focusTags.some((t) => tagMatches(ann.tag, t)),
            )
            .map((ann) => ann.id)
            .sort()
        : [];
      return [a.questionId, ids];
    }),
  );
  const explicitPrerequisiteScope = Boolean(
    brief.coveredPrerequisites !== undefined ||
      brief.progressByStudent !== undefined,
  );
  const requiredPrerequisites = [
    ...new Set(
      lesson.activities.flatMap((a) => {
        if (!changedActivities.has(a)) {
          return (
            pinnedCheck.verifiedPrerequisitesByKey.get(
              `${a.questionId}:${a.versionId}`,
            ) ?? []
          );
        }
        const poolItem = pool.find(
          (q) =>
            q.questionId === a.questionId && q.currentVersionId === a.versionId,
        ) as { prerequisites?: string[] } | undefined;
        return poolItem?.prerequisites ?? [];
      }),
    ),
  ];
  const isSync = (brief.lessonMode ?? "sync") === "sync";
  const unconfirmedSync =
    isSync && !explicitPrerequisiteScope && requiredPrerequisites.length > 0;
  const deliverable = !unconfirmedSync;
  lesson.issues = proposal.issues.filter(
    (i) =>
      ![
        "question_shortfall",
        "insufficient_minutes",
        "prerequisite_scope_unconfirmed",
      ].includes(i),
  );
  if (lesson.activities.length < brief.targetCount)
    lesson.issues.push("question_shortfall");
  if (unconfirmedSync) lesson.issues.push("prerequisite_scope_unconfirmed");
  if (!lesson.activities.length) {
    if (action === "save")
      conflict("无满足条件的题目", ["补充指定材料", "核对标签和先备知识"]);
  } else balance(lesson, fixed);
  const alternatives = pool
    .filter(
      (q) => !lesson.activities.some((a) => a.questionId === q.questionId),
    )
    .slice(0, 5);
  lesson.backupCandidates = alternatives.map((q, idx) => ({
    questionId: q.questionId,
    versionId: q.currentVersionId,
    triggerCondition:
      idx === 0
        ? "第2题独立通过或需要同目标快速替补时启用"
        : "课堂节奏偏快、原题超纲或需要补充迁移练习时启用",
  }));
  lesson.backupCandidatesSource = "recomputed_from_current_pool";
  lesson.entryOptions =
    lesson.activities.length >= 3 && lesson.activities[1].lock !== "module"
      ? proposal.entryOptions.map((option) => ({
          ...option,
          alternativeQuestionId:
            option.when === "independent" &&
            lesson.activities[1].lock === "none"
              ? (alternatives[0]?.questionId ?? null)
              : null,
          alternativeVersionId:
            option.when === "independent" &&
            lesson.activities[1].lock === "none"
              ? (alternatives[0]?.currentVersionId ?? null)
              : null,
        }))
      : [];
  lesson.teachingPolicy = teachingPolicy;
  const previewHash = createHash("sha256")
    .update(JSON.stringify(lesson))
    .digest("hex");
  if (input.previewHash && previewHash !== input.previewHash)
    conflict("预览后的内容或依据已变化，请重新核对");
  if (action === "preview")
    return {
      ...present(lesson, base, false),
      previewHash,
      deliverable,
      unconfirmedPrerequisites: unconfirmedSync ? requiredPrerequisites : [],
      introducedPrerequisites:
        !isSync && !explicitPrerequisiteScope ? requiredPrerequisites : [],
      tradeoff: proposal.tradeoff,
      hypotheses: proposal.hypotheses,
      knownDifficulties: proposal.knownDifficulties,
      candidateWindowTruncated: proposal.candidateWindowTruncated,
      origin: lesson.origin,
      entryOptions: lesson.entryOptions,
      backupCandidates: lesson.backupCandidates,
      staleSlots: lesson.staleSlots,
      alternatives,
      excluded: proposal.excluded,
      unverified: proposal.unverified,
      shortfall: Math.max(0, brief.targetCount - lesson.activities.length),
    };
  if (unconfirmedSync) {
    conflict(
      "同步授课教案必须先确认已学前置知识范围，当前未确认不可保存交付",
      [
        "补充 coveredPrerequisites 或 progressByStudent 后保存",
        "改用 lessonMode: \"preview\" 先备搭桥预习",
        "改选无前置知识依赖（checked_none）的题目",
      ],
      {
        deliverable: false,
        unconfirmedPrerequisites: requiredPrerequisites,
      },
    );
  }
  const changedList = lesson.activities.filter((a) =>
    changedActivities.has(a),
  );
  const retainedList = lesson.activities.filter(
    (a) => !changedActivities.has(a),
  );
  return prisma.$transaction(async (tx) => {
    const saved = await findPriorSave(tx, jobId, requestKey!, hash);
    if (saved) return saved;
    if (JSON.stringify(await currentPolicy(tx,lesson.classId,session.date)) !== JSON.stringify(teachingPolicy))
      conflict("政策已变化，请重新预演");
    const current = await tx.agentCheckpoint.findFirst({
      where: { jobId },
      orderBy: { revision: "desc" },
    });
    if ((current?.revision ?? 0) !== base) conflict("教案并发修改，请重新读取");
    if (
      await tx.agentCheckpoint.findFirst({
        where: { jobId: "lesson-review:" + targetSessionId },
      })
    )
      conflict("本课已确认实际教学记录");
    if (changedList.length) {
      const validChanged = await tx.question.count({
        where: {
          OR: changedList.map((a) => ({
            id: a.questionId,
            currentVersionId: a.versionId,
          })),
        },
      });
      if (validChanged !== changedList.length) conflict("题目已改版");
    }
    if (retainedList.length) {
      const validRetained = await tx.questionVersion.count({
        where: {
          OR: retainedList.map((a) => ({
            id: a.versionId,
            questionId: a.questionId,
          })),
        },
      });
      if (validRetained !== retainedList.length)
        conflict("锁定题目的历史版本已不存在");
    }
    await tx.agentCheckpoint.create({
      data: {
        jobId,
        revision: base + 1,
        requestKey: requestKey!,
        snapshot: JSON.stringify({ lesson, hash }),
      },
    });
    return present(lesson, base + 1, true);
  });
}
export async function exportLesson(
  targetSessionId: string,
  mode: "student" | "teacher",
  revision?: number,
) {
  const { lesson, revision: savedRevision } = await planLesson({
    operation: "plan_lesson",
    action: "read",
    targetSessionId,
    revision,
  });
  const session = await prisma.classSession.findUniqueOrThrow({where:{id:targetSessionId},select:{date:true}});
  const active = await currentPolicy(prisma,lesson.classId,session.date);
  if(JSON.stringify(active)!==JSON.stringify(lesson.teachingPolicy??null)) conflict("政策已变化，请重新预演并审批");
  if(active){
    const decision=await prisma.teachingDecision.findFirst({where:{kind:"lesson",scopeKey:targetSessionId},orderBy:{revision:"desc"}});
    if(!decision||JSON.parse(decision.factsJson).request.revision!==savedRevision) conflict("请先审批当前教案版本");
  }
  const brief = {...lesson.brief,excludedKnowledgeTags:[...new Set([...(lesson.brief.excludedKnowledgeTags??[]),...(active?.excluded??[])])]};
  const pinnedCheck = await verifyPinnedLessonActivities(
    lesson.activities,
    brief,
  );
  if (pinnedCheck.slotConflicts.length > 0) {
    conflict(
      `第 ${pinnedCheck.slotConflicts.map((c) => c.number).join("、")} 题槽位版本或先备核查已失效，不能导出交付打印件`,
      ["重新规划或替换冲突槽位后再导出", "核对题目先备核查与图意标注"],
      {
        deliverable: false,
        slotConflicts: pinnedCheck.slotConflicts,
      },
    );
  }
  const explicitPrerequisiteScope = Boolean(
    brief?.coveredPrerequisites !== undefined ||
      brief?.progressByStudent !== undefined,
  );
  const isSync = (brief?.lessonMode ?? "sync") === "sync";
  const requiredPrerequisites = [
    ...new Set(
      lesson.activities.flatMap(
        (a) =>
          pinnedCheck.verifiedPrerequisitesByKey.get(
            `${a.questionId}:${a.versionId}`,
          ) ?? [],
      ),
    ),
  ];
  const unconfirmedSync =
    isSync && !explicitPrerequisiteScope && requiredPrerequisites.length > 0;
  if (
    unconfirmedSync ||
    (isSync &&
      !explicitPrerequisiteScope &&
      lesson.issues?.includes("prerequisite_scope_unconfirmed"))
  ) {
    conflict(
      "同步授课教案尚未确认已学前置知识范围，不能导出交付打印件",
      [
        "补充 coveredPrerequisites 或 progressByStudent 重新规划保存",
        "改用 lessonMode: \"preview\" 保存后导出",
      ],
      {
        deliverable: false,
        unconfirmedPrerequisites: requiredPrerequisites,
      },
    );
  }
  return bankWordForTargets({
    mode,
    lesson: {
      title: lesson.title,
      goal: [lesson.brief.semesterGoal,lesson.teachingPolicy?.goal,lesson.teachingPolicy?.constraint,lesson.teachingPolicy?.method].filter(Boolean).join(" · "),
      walkMinutes: lesson.walkMinutes,
      carryMinutes: lesson.carryMinutes,
      activities: lesson.activities.map(({ role, minutes, instruction }) => ({
        role,
        minutes,
        instruction,
      })),
    },
    targets: lesson.activities.map(({ questionId, versionId }) => ({
      questionId,
      versionId,
    })),
  });
}
