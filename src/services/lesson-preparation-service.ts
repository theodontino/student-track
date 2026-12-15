import type { LessonInput } from "@/lib/contracts/lesson-preparation";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
import { queryQuestions } from "@/services/question-response-service";
import { getStudentProfileMemory } from "@/services/student-profile-analytics-service";

// A proposal never mutates the roster, gradebook, teaching memory or shortlist.
export async function prepareLesson(input: LessonInput, planning = false) {
  const { targetSessionId, focusTags, targetCount, minutes } = input;
  const session = await prisma.classSession.findFirst({
    where: {
      id: targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: { id: true, semesterId: true, classId: true, date: true },
  });
  if (!session?.classId)
    throw new ApiError("需要有效的班级课次", 404, "not_found", false);
  const roster = await prisma.studentClassEnrollment.findMany({
    where: {
      semesterId: session.semesterId,
      classId: session.classId,
      rosterStatus: "ACTIVE",
    },
    select: { studentId: true },
    orderBy: { studentId: "asc" },
  });
  const active = new Set(roster.map((r) => r.studentId));
  const studentIds = [...new Set(input.studentIds ?? active)];
  if (
    !studentIds.length ||
    studentIds.length > 200 ||
    studentIds.some((id) => !active.has(id))
  )
    throw new ApiError(
      "请选择本班在读学生（1–200 人）",
      400,
      "invalid_request",
      false,
    );
  const personal = new Map(
    input.progressByStudent?.map((p) => [
      p.studentId,
      new Set(p.coveredPrerequisites),
    ]),
  );
  if (
    input.progressByStudent &&
    (personal.size !== input.progressByStudent.length ||
      personal.size !== studentIds.length ||
      studentIds.some((id) => !personal.has(id)))
  )
    throw new ApiError("分层进度必须逐一覆盖所选学生", 400, "invalid_request");
  const historicalScope = {
    occurredAt: { lt: session.date },
    AND: [
      { OR: [{ classId: null }, { classId: session.classId }] },
      {
        OR: [
          { sessionId: null },
          {
            session: {
              classId: session.classId,
              semesterId: session.semesterId,
              date: { lt: session.date },
            },
          },
        ],
      },
    ],
  };
  const [existing, memories, history] = await Promise.all([
    prisma.lessonQuestionShortlistItem.findMany({
      where: { targetSessionId, status: "shortlisted" },
      orderBy: { sortOrder: "asc" },
      select: { questionId: true, pinnedVersionId: true, sortOrder: true },
    }),
    Promise.all(
      studentIds.map(async (studentId) => {
        const m = await getStudentProfileMemory(studentId, input.semesterKey);
        if (
          !m ||
          m.status !== "confirmed" ||
          !m.confirmedAt ||
          m.semesterId !== session.semesterId
        )
          return null;
        const { schoolProgress, currentDifficulties, counterExamples } =
          m.payload;
        return {
          studentId,
          memoryId: m.id,
          confirmedAt: m.confirmedAt,
          schoolProgress,
          currentDifficulties,
          counterExamples,
        };
      }),
    ),
    prisma.studentQuestionResponse.findMany({
      where: {
        studentId: { in: studentIds },
        submissionStatus: "submitted",
        ...historicalScope,
        question: {
          subject: input.subject,
          annotations: { some: { isActive: true, tag: { in: focusTags } } },
        },
      },
      select: {
        id: true,
        questionId: true,
        questionVersionId: true,
        studentId: true,
        sessionId: true,
        occurredAt: true,
        classification: true,
        question: {
          select: {
            annotations: {
              where: { isActive: true, tag: { in: focusTags } },
              select: {
                id: true,
                tag: true,
                source: true,
                questionVersionId: true,
              },
            },
          },
        },
      },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: 501,
    }),
  ]);
  const evidence = history.slice(0, 500).flatMap(({ question, ...r }) => {
    const tags = question.annotations.filter(
      (a) =>
        !a.questionVersionId || a.questionVersionId === r.questionVersionId,
    );
    return tags.length ? [{ ...r, tags }] : [];
  });
  const confirmed = memories.filter((m) => m !== null);
  const progressMissing = studentIds.filter(
    (id) =>
      !input.schoolProgress &&
      !input.coveredPrerequisites &&
      !personal.has(id) &&
      !confirmed.some((m) => m.studentId === id && m.schoolProgress?.trim()),
  );
  const omitted = new Set([
    ...input.omitQuestionIds,
    ...(planning ? [] : existing.map((i) => i.questionId)),
  ]);
  const pool = await queryQuestions({
    subject: input.subject,
    requiredTags: focusTags,
    materialIds: input.materialIds,
    excludedKnowledgeTags: input.excludedKnowledgeTags,
    requireVerifiedPrerequisites: true,
    verificationMode: input.verificationMode,
    excludeUsedForStudentIds: input.excludeSeen ? studentIds : undefined,
    detailLevel: "L1",
    limit: 200,
  });
  // Progress prose is context for the host. Only an explicit list can
  // establish a hard coverage boundary (an empty list means none covered).
  const allowed =
    input.coveredPrerequisites && new Set(input.coveredPrerequisites);
  const beyondProgress: string[] = [];
  const typeDimensions = ["question_type", "problem_type", "题型"];
  const mastered = input.avoidMasteredTypes
    ? await prisma.studentQuestionResponse.findMany({
        where: {
          studentId: { in: studentIds },
          classification: "independent_correct",
          submissionStatus: "submitted",
          ...historicalScope,
          question: { subject: input.subject },
        },
        select: {
          questionVersionId: true,
          question: {
            select: {
              annotations: {
                where: {
                  isActive: true,
                  source: "teacher",
                  dimension: { in: typeDimensions },
                },
                select: { questionVersionId: true, tag: true },
              },
            },
          },
        },
      })
    : [];
  const doneTypes = new Set(
    mastered.flatMap((r) =>
      r.question.annotations
        .filter(
          (a) =>
            !a.questionVersionId || a.questionVersionId === r.questionVersionId,
        )
        .map((a) => a.tag),
    ),
  );
  const annotations = await prisma.questionAnnotation.findMany({
    where: {
      questionId: { in: pool.items.map((q) => String(q.questionId)) },
      isActive: true,
    },
    select: {
      questionId: true,
      questionVersionId: true,
      id: true,
      tag: true,
      dimension: true,
      source: true,
    },
  });
  const duplicateTypes: string[] = [];
  const typeUnknown: string[] = [];
  const candidates = pool.items.flatMap((q) => {
    if (
      typeof q.questionId !== "string" ||
      typeof q.currentVersionId !== "string" ||
      omitted.has(q.questionId)
    )
      return [];
    const active = annotations.filter(
      (a) =>
        a.questionId === q.questionId &&
        (!a.questionVersionId || a.questionVersionId === q.currentVersionId),
    );
    const matches = active.filter((a) =>
      focusTags.some((t) =>
        a.tag
          .normalize("NFKC")
          .toLowerCase()
          .includes(t.normalize("NFKC").toLowerCase()),
      ),
    );
    if (
      !focusTags.every((t) =>
        matches.some((a) =>
          a.tag
            .normalize("NFKC")
            .toLowerCase()
            .includes(t.normalize("NFKC").toLowerCase()),
        ),
      )
    )
      return [];
    if (input.avoidMasteredTypes) {
      const types = active.filter(
        (a) => typeDimensions.includes(a.dimension) && a.source === "teacher",
      );
      if (!types.length) {
        typeUnknown.push(q.questionId);
        return [];
      }
      if (types.some((a) => doneTypes.has(a.tag))) {
        duplicateTypes.push(q.questionId);
        return [];
      }
    }
    const selection = q.selectionEvidence as {
      verifiedPrerequisites: { tag: string }[];
    };
    const prerequisites = selection.verifiedPrerequisites.map((a) => a.tag);
    if (
      prerequisites.some(
        (tag) =>
          (allowed && !allowed.has(tag)) ||
          Array.from(personal.values()).some((covered) => !covered.has(tag)),
      )
    ) {
      beyondProgress.push(q.questionId);
      return [];
    }
    return [
      {
        ...q,
        questionId: q.questionId,
        currentVersionId: q.currentVersionId,
        prerequisites,
        matchEvidence: matches,
      },
    ];
  });
  const needsSupport = evidence.filter((r) =>
    ["independent_wrong", "prompted_wrong", "prompted_correct"].includes(
      r.classification,
    ),
  );
  // Preserve independent success as counter-evidence. Do not label a
  // student as struggling solely on the basis of an earlier failed attempt.
  const latest = new Map<string, string>();
  for (const r of evidence)
    for (const { tag } of r.tags) {
      const key = JSON.stringify([r.studentId, tag]);
      if (!latest.has(key)) latest.set(key, r.id);
    }
  const recent = new Set(latest.values());
  const support = needsSupport.filter((r) => recent.has(r.id));
  const selected = candidates.slice(0, targetCount);
  const shortfall = targetCount - selected.length;
  const timeConflict = selected.length > minutes;
  const issues = [
    ...(input.avoidMasteredTypes &&
    mastered.some(
      (r) =>
        !r.question.annotations.some(
          (a) =>
            !a.questionVersionId || a.questionVersionId === r.questionVersionId,
        ),
    )
      ? ["historical_type_unknown"]
      : []),
    ...(progressMissing.length ? ["school_progress_missing"] : []),
    ...(!evidence.length ? ["no_matching_response_evidence"] : []),
    ...(pool.total > pool.items.length && shortfall
      ? ["candidate_window_truncated"]
      : []),
    ...(shortfall ? ["question_shortfall"] : []),
    ...(timeConflict ? ["insufficient_minutes"] : []),
  ];
  const preview = input.lessonMode === "preview";
  const transfer = support.some((r) => r.classification === "prompted_correct");
  const activities = selected.map((q, i) => {
    const role =
      selected.length === 1
        ? transfer
          ? "独立迁移检验"
          : "独立诊断"
        : i === 0
          ? "进门测"
          : i === selected.length - 1
            ? transfer
              ? "出门测·独立迁移检验"
              : "出门测"
            : i === 1
              ? preview
                ? "先备搭桥"
                : support.length
                  ? "示范与提示"
                  : "同步巩固"
              : "迁移练习";
    return {
      role,
      objective: input.semesterGoal,
      instruction:
        role === "先备搭桥"
          ? "从已学条件出发示范第一步，再让学生补完新概念。"
          : role === "同步巩固"
            ? "对照校内方法，说明每一步所用条件。"
            : role === "示范与提示"
              ? "先让学生指出已知条件，再逐步给提示，记录在哪一步需要帮助。"
              : role === "迁移练习"
                ? "请学生说明与上一题的共同条件及变化，再独立完成。"
                : "不给提示，要求学生写出依据，分别记录独立和提示后表现。",
      minutes: timeConflict
        ? null
        : Math.floor(minutes / selected.length) +
          Number(i < minutes % selected.length),
      question: q,
      shortlistRequest: {
        operation: "shortlist_question",
        targetSessionId,
        questionId: q.questionId,
        pinnedVersionId: q.currentVersionId,
        selectionReason: [role, input.semesterGoal, ...focusTags]
          .join(" · ")
          .slice(0, 2000),
      },
    };
  });
  return {
    session,
    studentIds,
    brief: input,
    existing,
    confirmedMemories: confirmed,
    progressMissing,
    evidence,
    evidenceWindowTruncated: history.length > 500,
    proposal: {
      activities,
      issues,
      shortfall,
      beyondProgress,
      duplicateTypes,
      typeUnknown,
      knownDifficulties: confirmed.flatMap((m) =>
        m.currentDifficulties.map((text) => ({ text, memoryId: m.memoryId })),
      ),
      hypotheses: support.map((r) => ({
        responseId: r.id,
        studentId: r.studentId,
        hypothesis:
          r.classification === "prompted_correct"
            ? "撤去提示后能否独立迁移？"
            : "新情境中是否仍有相同困难？",
      })),
      tradeoff: preview
        ? "先确认先备知识再引入新概念，减少独立练习量。"
        : "优先复测校内已学内容，保留独立迁移时间。",
      entryOptions:
        selected.length > 2
          ? [
              {
                when: "needs_support",
                number: 2,
                role: preview ? "先备搭桥" : "示范与提示",
                instruction: "保留原题，分步追问前置条件，最后撤去提示。",
              },
              {
                when: "independent",
                number: 2,
                role: "独立迁移",
                instruction: "更换情境，不给提示，要求说明迁移依据。",
                alternativeQuestionId:
                  candidates[targetCount]?.questionId ?? null,
              },
            ]
          : [],
      supportEvidenceIds: support.map((r) => r.id),
      alternatives: candidates.slice(
        targetCount,
        planning ? undefined : targetCount + 5,
      ),
      candidateWindowTruncated: pool.total > pool.items.length,
      excluded: pool.excludedSummary,
      unverified: pool.unverifiedQuestions.slice(0, 10),
    },
  };
}
