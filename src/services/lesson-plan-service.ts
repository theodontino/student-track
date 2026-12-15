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
};
const conflict = (message: string, choices?: string[]): never => {
  throw new ApiError(message, 409, "conflict", false, { choices });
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
  const lesson: Lesson = prev ?? {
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
  lesson.memoryIds = draft.confirmedMemories.map((m) => m.memoryId);
  lesson.evidenceIds = draft.evidence.map((r) => r.id);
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
    if (e.replacement) Object.assign(a, e.replacement);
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
  }
  if (
    lesson.activities.length > 30 ||
    new Set(lesson.activities.map((a) => a.questionId)).size !==
      lesson.activities.length
  )
    invalid("每节课最多 30 道，不能重复选题");
  for (const a of lesson.activities) {
    if (
      !pool.some(
        (q) =>
          q.questionId === a.questionId && q.currentVersionId === a.versionId,
      )
    )
      conflict("所选题目版本或约束已变化，请检查题源、先备知识与已做排除", [
        "在原范围内换题",
        "核对当前版本",
      ]);
  }
  lesson.annotationIds = Object.fromEntries(
    lesson.activities.map((a) => [
      a.questionId,
      pool
        .find((q) => q.questionId === a.questionId)!
        .matchEvidence.map((m) => m.id)
        .sort(),
    ]),
  );
  lesson.issues = proposal.issues.filter(
    (i) => !["question_shortfall", "insufficient_minutes"].includes(i),
  );
  if (lesson.activities.length < brief.targetCount)
    lesson.issues.push("question_shortfall");
  if (!lesson.activities.length) {
    if (action === "save")
      conflict("无满足条件的题目", ["补充指定材料", "核对标签和先备知识"]);
  } else balance(lesson, fixed);
  const alternatives = pool
    .filter(
      (q) => !lesson.activities.some((a) => a.questionId === q.questionId),
    )
    .slice(0, 5);
  const previewHash = createHash("sha256")
    .update(JSON.stringify(lesson))
    .digest("hex");
  if (input.previewHash && previewHash !== input.previewHash)
    conflict("预览后的内容或依据已变化，请重新核对");
  if (action === "preview")
    return {
      ...present(lesson, base, false),
      previewHash,
      tradeoff: proposal.tradeoff,
      hypotheses: proposal.hypotheses,
      knownDifficulties: proposal.knownDifficulties,
      candidateWindowTruncated: proposal.candidateWindowTruncated,
      entryOptions:
        lesson.activities.length >= 3 && lesson.activities[1].lock !== "module"
          ? proposal.entryOptions.map((option) => ({
              ...option,
              alternativeQuestionId:
                option.when === "independent" &&
                lesson.activities[1].lock === "none"
                  ? (alternatives[0]?.questionId ?? null)
                  : null,
            }))
          : [],
      alternatives,
      excluded: proposal.excluded,
      unverified: proposal.unverified,
      shortfall: Math.max(0, brief.targetCount - lesson.activities.length),
    };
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
    const valid = await tx.question.count({
      where: {
        OR: lesson.activities.map((a) => ({
          id: a.questionId,
          currentVersionId: a.versionId,
        })),
      },
    });
    if (valid !== lesson.activities.length) conflict("题目已改版");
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
