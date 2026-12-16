import { currentPolicy } from "./evaluation/teaching-decisions";
import { ApiError } from "@/lib/api-errors";
import { readTranscriptFacts } from "@/lib/classroom-transcript";
import {
  LessonContextSchema,
  type LessonContextInput,
} from "@/lib/contracts/lesson-context";
import { PrepareLessonSchema } from "@/lib/contracts/lesson-preparation";
import { prisma } from "@/lib/prisma";
import { resolveReportSelectionSnapshot } from "./question-matrix-service";
import { ServiceError } from "./service-error";
import { getStudentProfileMemory } from "./student-profile-analytics-service";

const sessionFields = {
  id: true,
  code: true,
  date: true,
  semesterNumber: true,
  lessonNumber: true,
  type: true,
  displayLabel: true,
};
const responseFields = {
  id: true,
  studentId: true,
  questionId: true,
  questionVersionId: true,
  sessionId: true,
  occurredAt: true,
  classification: true,
  assistLevel: true,
  outcome: true,
  question: {
    select: {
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
} as const;

function invalid(message: string): never {
  throw new ApiError(message, 400, "invalid_request");
}

export async function getLessonContext(input: LessonContextInput) {
  const { selectionSnapshotId, responseId, ...options } =
    LessonContextSchema.parse(input);
  if (selectionSnapshotId && responseId)
    invalid("请从一份原答或一个报表选区开始");
  const session = await prisma.classSession.findFirst({
    where: {
      id: options.targetSessionId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    select: {
      ...sessionFields,
      semesterId: true,
      classId: true,
      semester: {
        select: { id: true, name: true, startDate: true, endDate: true },
      },
      class: { select: { id: true, name: true, code: true } },
    },
  });
  if (
    !session?.classId ||
    !session.class ||
    session.class.id !== session.classId
  )
    throw new ApiError("请选择有效班级的课次", 404, "not_found");
  const scope = { semesterId: session.semesterId, classId: session.classId };
  const roster = await prisma.studentClassEnrollment.findMany({
    where: { ...scope, rosterStatus: "ACTIVE" },
    select: { student: { select: { id: true, name: true } } },
    orderBy: { studentId: "asc" },
  });
  const active = new Set(roster.map((r) => r.student.id));
  if (options.studentIds?.some((id) => !active.has(id)))
    invalid("指定学生不在本班当前名单中");
  const allowed = [...new Set(options.studentIds ?? active)];
  if (!allowed.length) invalid("本班暂无在读学生");
  const selection = selectionSnapshotId
    ? await resolveReportSelectionSnapshot(selectionSnapshotId, {
        authorizedStudentIds: allowed,
        authorizedClassIds: [scope.classId],
      }).catch((err) => {
        if (err instanceof ServiceError)
          throw new ApiError(
            err.message,
            err.status,
            err.status === 404
              ? "not_found"
              : err.status === 409
                ? "conflict"
                : "invalid_request",
          );
        throw err;
      })
    : null;
  const evidenceIds = selection
    ? selection.originalSnapshot.rows.flatMap((row) =>
        Object.values(row.cells).flatMap((cell) =>
          cell.responseId ? [cell.responseId] : [],
        ),
      )
    : responseId
      ? [responseId]
      : [];
  const historyWhere = {
    studentId: { in: selection?.selectedStudentIds ?? allowed },
    occurredAt: { lt: session.date },
    AND: [
      { OR: [{ classId: null }, { classId: scope.classId }] },
      {
        OR: [
          { sessionId: null },
          { session: { ...scope, date: { lt: session.date } } },
        ],
      },
    ],
    question: { subject: options.subject ?? "chemistry" },
  };
  const origin = evidenceIds.length
    ? await prisma.studentQuestionResponse.findMany({
        where: { ...historyWhere, id: { in: evidenceIds } },
        select: responseFields,
        orderBy: { id: "asc" },
      })
    : [];
  if (origin.length !== new Set(evidenceIds).size)
    invalid("原答与本课学生、学科或日期不符，或原答已不可用");
  const ids =
    selection?.selectedStudentIds ??
    (responseId ? [origin[0].studentId] : allowed);
  if (ids.length > 200) invalid("请选择不超过 200 名在读学生");
  const materialIds = [...new Set(options.materialIds)];
  const [schedule, prior, materials, history, progress] = await Promise.all([
    prisma.classSession.findMany({
      where: scope,
      select: sessionFields,
      orderBy: [{ date: "asc" }, { semesterNumber: "asc" }],
    }),
    prisma.classSession.findMany({
      where: {
        ...scope,
        date: { lt: session.date },
        OR: [
          { transcriptFactsSnapshot: { not: null } },
          { questionUsageRecords: { some: { usageKind: "taught" } } },
        ],
      },
      select: {
        ...sessionFields,
        transcriptFactsSnapshot: true,
        questionUsageRecords: {
          where: { usageKind: "taught" },
          select: {
            id: true,
            questionId: true,
            questionVersionId: true,
            occurredAt: true,
          },
        },
      },
      orderBy: [{ date: "desc" }, { semesterNumber: "desc" }],
    }),
    prisma.sourceMaterial.findMany({
      where: { id: { in: materialIds } },
      select: {
        id: true,
        title: true,
        pageCount: true,
        sourceKind: true,
        _count: { select: { appearances: true } },
      },
    }),
    prisma.studentQuestionResponse.findMany({
      where: {
        ...historyWhere,
        studentId: { in: ids },
        submissionStatus: "submitted",
      },
      select: responseFields,
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: 101,
    }),
    Promise.all(
      ids.map(async (studentId) => {
        const memory = await getStudentProfileMemory(
          studentId,
          options.semesterKey ?? "current",
        );
        if (
          !memory ||
          memory.status !== "confirmed" ||
          !memory.confirmedAt ||
          memory.semesterId !== scope.semesterId
        )
          return { studentId, confirmed: null };
        const { schoolProgress, currentDifficulties, counterExamples } =
          memory.payload;
        return {
          studentId,
          confirmed: {
            memoryId: memory.id,
            confirmedAt: memory.confirmedAt,
            schoolProgress,
            currentDifficulties,
            counterExamples,
          },
        };
      }),
    ),
  ]);
  if (materialIds.length !== materials.length)
    invalid("指定材料不存在，不能自动扩大题源");
  const lastTaught =
    prior
      .map(({ transcriptFactsSnapshot, questionUsageRecords, ...lesson }) => {
        const facts = readTranscriptFacts(transcriptFactsSnapshot);
        return {
          ...lesson,
          questions: questionUsageRecords,
          confirmedAt: facts?.confirmedAt,
          lessonFacts:
            facts?.lessonFacts
              .filter((f) => f.selected)
              .map(({ id, kind, text }) => ({ id, kind, text })) ?? [],
        };
      })
      .find((lesson) => lesson.questions.length || lesson.lessonFacts.length) ??
    null;
  const summarize = ({ question, ...r }: (typeof history)[number]) => ({
    ...r,
    annotations: question.annotations.filter(
      (a) =>
        !a.questionVersionId || a.questionVersionId === r.questionVersionId,
    ),
  });
  const recent = history.slice(0, 100).map(summarize);
  const sourceResponses = origin.map(summarize);
  const candidateTags = [
    ...new Set(
      (sourceResponses.length ? sourceResponses : recent).flatMap((r) =>
        r.annotations
          .filter(
            (a) =>
              a.source === "teacher" &&
              ["capability", "teaching_goal", "knowledge"].includes(
                a.dimension,
              ),
          )
          .map((a) => a.tag),
      ),
    ),
  ];
  const focusTags =
    options.focusTags ??
    (sourceResponses.length && candidateTags.length === 1
      ? [candidateTags[0]]
      : undefined);
  const questions: Record<string, string> = {};
  if (!options.semesterGoal)
    questions.semester_goal_missing = "本学期这节课要达成什么目标？";
  if (!focusTags) questions.focus_missing = "本节准备训练哪些能力或知识点？";
  if (
    !options.schoolProgress &&
    !options.progressByStudent &&
    !options.coveredPrerequisites &&
    progress.some((m) => !m.confirmed?.schoolProgress?.trim())
  )
    questions.school_progress_missing =
      "当前校内已学到哪里，哪些内容需要避开？";
  if (selection?.restrictedByAuthorization)
    questions.selection_narrowed =
      "原选区包含本次范围外记录，是否按当前范围继续？";
  if (selection?.dataChangedSinceSnapshot)
    questions.selection_changed = "选区数据已有变化，是否刷新后再备课？";
  const parsed = PrepareLessonSchema.safeParse({
    ...options,
    operation: "prepare_lesson",
    studentIds: ids,
    focusTags,
    ...(selectionSnapshotId ? { selectionSnapshotId } : {}),
    ...(responseId ? { responseId } : {}),
  });
  return {
    session,
    teachingPolicy: await currentPolicy(prisma,scope.classId,session.date),
    schedule,
    participants: roster
      .filter((r) => ids.includes(r.student.id))
      .map((r) => r.student),
    progress,
    schoolProgress: options.schoolProgress,
    materials,
    lastTaught,
    recent,
    recentTruncated: history.length > 100,
    origin: {
      responseId,
      selectionSnapshotId,
      sourceResponses,
      questionIds:
        selection?.selectedQuestionIds ??
        sourceResponses.map((r) => r.questionId),
      denominatorMode: selection?.denominatorMode,
      snapshotChanged: selection?.dataChangedSinceSnapshot,
    },
    candidateTags,
    issues: Object.keys(questions),
    questions,
    suggestedRequest:
      parsed.success && !Object.keys(questions).length ? parsed.data : null,
  };
}
