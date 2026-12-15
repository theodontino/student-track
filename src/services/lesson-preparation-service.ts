import type { LessonInput } from "@/lib/contracts/lesson-preparation";
import { ApiError } from "@/lib/api-errors";
import { prisma } from "@/lib/prisma";
import { queryQuestions } from "@/services/question-response-service";
import { getStudentProfileMemory } from "@/services/student-profile-analytics-service";

// A proposal never mutates the roster, gradebook, teaching memory or shortlist.
export async function prepareLesson(input: LessonInput) {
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
        occurredAt: { lt: session.date },
        session: {
          semesterId: session.semesterId,
          classId: session.classId,
          date: { lt: session.date },
        },
        OR: [{ classId: null }, { classId: session.classId }],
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
      !confirmed.some((m) => m.studentId === id && m.schoolProgress?.trim()),
  );
  const omitted = new Set([
    ...input.omitQuestionIds,
    ...existing.map((i) => i.questionId),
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
  const candidates = pool.items.flatMap((q) => {
    if (
      typeof q.questionId !== "string" ||
      typeof q.currentVersionId !== "string" ||
      omitted.has(q.questionId)
    )
      return [];
    const selection = q.selectionEvidence as {
      verifiedPrerequisites: { tag: string }[];
    };
    const prerequisites = selection.verifiedPrerequisites.map((a) => a.tag);
    if (allowed && prerequisites.some((tag) => !allowed.has(tag))) {
      beyondProgress.push(q.questionId);
      return [];
    }
    return [
      {
        ...q,
        questionId: q.questionId,
        currentVersionId: q.currentVersionId,
        prerequisites,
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
    ...(progressMissing.length ? ["school_progress_missing"] : []),
    ...(!evidence.length ? ["no_matching_response_evidence"] : []),
    ...(pool.total > pool.items.length && shortfall
      ? ["candidate_window_truncated"]
      : []),
    ...(shortfall ? ["question_shortfall"] : []),
    ...(timeConflict ? ["insufficient_minutes"] : []),
  ];
  const activities = selected.map((q, i) => {
    const role =
      selected.length === 1
        ? "独立诊断"
        : i === 0
          ? support.length
            ? "示范与提示"
            : "独立诊断"
          : i === selected.length - 1
            ? "独立复测"
            : "迁移练习";
    return {
      role,
      objective: input.semesterGoal,
      instruction:
        role === "示范与提示"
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
      supportEvidenceIds: support.map((r) => r.id),
      alternatives: candidates.slice(targetCount, targetCount + 5),
      candidateWindowTruncated: pool.total > pool.items.length,
      excluded: pool.excludedSummary,
      unverified: pool.unverifiedQuestions.slice(0, 10),
    },
  };
}
