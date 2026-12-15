import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { PlanInput } from "@/lib/contracts/lesson-plan";
import type { LessonInput } from "@/lib/contracts/lesson-preparation";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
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
  staleSlots: StaleSlot[];
};
const PREREQUISITE_DIMENSIONS = new Set([
  "prerequisite",
  "prerequisite_knowledge",
  "前置知识",
]);
function normalizeTag(value: string) {
  return value.trim().normalize("NFKC").toLowerCase();
}
function tagMatches(candidate: string, target: string) {
  const nc = normalizeTag(candidate);
  const nt = normalizeTag(target);
  return Boolean(nt) && (nc === nt || nc.includes(nt));
}
function hasExcludedTag(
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
  return present(snapshot.lesson, prior.revision, true, true);
}

export async function planLesson(input: PlanInput) {
  const { targetSessionId, action, revision, requestKey } = input;
  const session = await prisma.classSession.findFirst({
    where: {
      id: targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { classId: true, semesterId: true },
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
    return present(prev, latest.revision, true);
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
  const draft = await prepareLesson(brief, true);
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
  const retainedActivities = lesson.activities.filter(
    (a) => !changedActivities.has(a),
  );
  const retainedVersions = retainedActivities.length
    ? await prisma.questionVersion.findMany({
        where: {
          OR: retainedActivities.map((a) => ({
            id: a.versionId,
            questionId: a.questionId,
          })),
        },
        select: {
          id: true,
          questionId: true,
          question: {
            select: {
              currentVersionId: true,
              annotations: {
                where: { isActive: true },
                select: {
                  id: true,
                  tag: true,
                  dimension: true,
                  source: true,
                  questionVersionId: true,
                },
              },
            },
          },
        },
      })
    : [];
  const retainedVersionMap = new Map(
    retainedVersions.map((v) => [`${v.questionId}:${v.id}`, v]),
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
    const dbVer = retainedVersionMap.get(`${a.questionId}:${a.versionId}`);
    if (!dbVer) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "version_missing",
      });
      return;
    }
    if (
      hasExcludedTag(
        dbVer.question.annotations,
        a.versionId,
        brief.excludedKnowledgeTags,
      )
    ) {
      slotConflicts.push({
        number,
        questionId: a.questionId,
        versionId: a.versionId,
        reason: "excluded_knowledge_tag",
      });
      return;
    }
    if (!poolItem) {
      const currentVersionId = dbVer.question.currentVersionId ?? a.versionId;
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
      const poolItem = pool.find((q) => q.questionId === a.questionId);
      if (poolItem) {
        return [
          a.questionId,
          poolItem.matchEvidence.map((m) => m.id).sort(),
        ];
      }
      const dbVer = retainedVersionMap.get(`${a.questionId}:${a.versionId}`);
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
        const poolItem = pool.find((q) => q.questionId === a.questionId) as
          | { prerequisites?: string[] }
          | undefined;
        if (poolItem?.prerequisites) return poolItem.prerequisites;
        const dbVer = retainedVersionMap.get(`${a.questionId}:${a.versionId}`);
        if (!dbVer) return [];
        return dbVer.question.annotations
          .filter(
            (ann) =>
              (!ann.questionVersionId || ann.questionVersionId === a.versionId) &&
              (brief.verificationMode === "any_active" ||
                ann.source === "teacher") &&
              PREREQUISITE_DIMENSIONS.has(normalizeTag(ann.dimension)),
          )
          .map((ann) => ann.tag);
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
  const { lesson } = await planLesson({
    operation: "plan_lesson",
    action: "read",
    targetSessionId,
    revision,
  });
  const brief = lesson.brief;
  const explicitPrerequisiteScope = Boolean(
    brief?.coveredPrerequisites !== undefined ||
      brief?.progressByStudent !== undefined,
  );
  const isSync = (brief?.lessonMode ?? "sync") === "sync";
  if (isSync && !explicitPrerequisiteScope) {
    const verificationMode = brief?.verificationMode ?? "teacher_only";
    const annotations = lesson.activities.length
      ? await prisma.questionAnnotation.findMany({
          where: {
            questionId: { in: lesson.activities.map((a) => a.questionId) },
            isActive: true,
            ...(verificationMode === "teacher_only"
              ? { source: "teacher" }
              : {}),
          },
          select: {
            questionId: true,
            questionVersionId: true,
            dimension: true,
            tag: true,
          },
        })
      : [];
    const unconfirmedPrerequisites = [
      ...new Set(
        lesson.activities.flatMap((a) =>
          annotations
            .filter(
              (ann) =>
                ann.questionId === a.questionId &&
                (!ann.questionVersionId ||
                  ann.questionVersionId === a.versionId) &&
                PREREQUISITE_DIMENSIONS.has(normalizeTag(ann.dimension)),
            )
            .map((ann) => ann.tag),
        ),
      ),
    ];
    if (
      lesson.issues?.includes("prerequisite_scope_unconfirmed") ||
      unconfirmedPrerequisites.length > 0
    ) {
      conflict(
        "同步授课教案尚未确认已学前置知识范围，不能导出交付打印件",
        [
          "补充 coveredPrerequisites 或 progressByStudent 重新规划保存",
          "改用 lessonMode: \"preview\" 保存后导出",
        ],
        {
          deliverable: false,
          unconfirmedPrerequisites,
        },
      );
    }
  }
  return bankWordForTargets({
    mode,
    lesson: {
      title: lesson.title,
      goal: lesson.brief.semesterGoal,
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
