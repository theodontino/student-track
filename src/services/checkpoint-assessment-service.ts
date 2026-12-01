import type { AssessmentStatus, Prisma, PrismaClient, StudentRosterStatus } from "@/generated/prisma/client";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import { metricDescriptors, disabledDimensions, metricEnabled, deriveAssessmentA, ASSESSMENT_CONVERSION_VERSION, type SessionType } from "@/lib/session-semantics";
import { prisma } from "@/lib/prisma";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { invalidateFeedbackPlans } from "@/services/feedback-plan-invalidation-service";
import { ServiceError } from "@/services/service-error";

type AssessmentDb = PrismaClient | Prisma.TransactionClient;
type AssessmentStatusValue = AssessmentStatus;

export interface CheckpointAssessmentInput {
  studentId: string;
  assessmentStatus: AssessmentStatusValue;
  rawScore?: number | null;
  maxScore?: number | null;
}

export interface CheckpointAssessmentHistory {
  id: string;
  rawScore: number | null;
  maxScore: number | null;
  assessmentStatus: AssessmentStatusValue | null;
  scoreA: number | null;
  conversionRuleVersion: string | null;
  sessionConfigSnapshot: string | null;
  archivedAt: string;
  changeType: string;
}

export interface CheckpointAssessmentRow {
  id: string;
  studentId: string;
  name: string;
  classId: string | null;
  classCode: string | null;
  className: string | null;
  rosterStatus: StudentRosterStatus | null;
  editable: boolean;
  rawScore: number | null;
  maxScore: number | null;
  assessmentStatus: AssessmentStatusValue | null;
  scoreA: number | null;
  conversionRuleVersion: string | null;
  history: CheckpointAssessmentHistory[];
}

export interface CheckpointAssessmentResponse {
  session: {
    id: string;
    code: string;
    semesterId: string;
    semesterNumber: number;
    date: string;
    type: "CHECKPOINT";
    lessonNumber: number | null;
    displayLabel: string | null;
    classId: string | null;
    class: { id: string; code: string; name: string | null } | null;
    disabledMetrics: string[];
    metricDescriptors: Record<"A" | "B" | "C" | "D", string>;
  };
  roster: CheckpointAssessmentRow[];
}

export interface SaveCheckpointAssessmentsResult {
  success: true;
  updated: number;
  unchanged: number;
}

const sessionSelect = {
  id: true,
  code: true,
  semesterId: true,
  semesterNumber: true,
  date: true,
  type: true,
  lessonNumber: true,
  displayLabel: true,
  classId: true,
  disabledMetrics: true,
  metricDescriptors: true,
  class: { select: { id: true, code: true, name: true } },
} as const;

function isAssessmentStatus(value: unknown): value is AssessmentStatusValue {
  return value === "RECORDED" || value === "NOT_COLLECTED" || value === "ABSENT";
}

function assertStudentId(value: unknown, index: number): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ServiceError(`第 ${index + 1} 行缺少学生 ID`, 400);
  }
}

function assertFiniteNumber(value: unknown, label: string, index: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ServiceError(`第 ${index + 1} 行的${label}必须是有效数字`, 400);
  }
}

function normalizeAssessmentInput(value: unknown, index: number): CheckpointAssessmentInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServiceError(`第 ${index + 1} 行测评数据格式无效`, 400);
  }
  const input = value as Record<string, unknown>;
  assertStudentId(input.studentId, index);
  if (!isAssessmentStatus(input.assessmentStatus)) {
    throw new ServiceError(`第 ${index + 1} 行的测评状态无效`, 400);
  }
  // A is a derived fact for raw assessment rows. It is intentionally not an
  // accepted write field, even when a caller tries to send a matching value.
  if (Object.prototype.hasOwnProperty.call(input, "scoreA")) {
    throw new ServiceError("A 必须由原始得分和满分换算，不能直接修改", 400);
  }

  if (input.assessmentStatus === "RECORDED") {
    assertFiniteNumber(input.rawScore, "原始得分", index);
    assertFiniteNumber(input.maxScore, "满分", index);
    const rawScore = input.rawScore as number;
    const maxScore = input.maxScore as number;
    if (rawScore < 0 || maxScore <= 0 || rawScore > maxScore) {
      throw new ServiceError(`第 ${index + 1} 行原始得分必须在 0 与满分之间，且满分必须大于 0`, 400);
    }
    return { studentId: input.studentId, assessmentStatus: input.assessmentStatus, rawScore, maxScore };
  }

  if (input.rawScore !== undefined && input.rawScore !== null) {
    throw new ServiceError(`第 ${index + 1} 行状态为${input.assessmentStatus}时不能填写原始得分`, 400);
  }
  if (input.maxScore !== undefined && input.maxScore !== null) {
    throw new ServiceError(`第 ${index + 1} 行状态为${input.assessmentStatus}时不能填写满分`, 400);
  }
  return { studentId: input.studentId, assessmentStatus: input.assessmentStatus, rawScore: null, maxScore: null };
}

function sessionResponse(session: {
  id: string;
  code: string;
  semesterId: string;
  semesterNumber: number;
  date: string;
  type: SessionType;
  lessonNumber: number | null;
  displayLabel: string | null;
  classId: string | null;
  disabledMetrics: string;
  metricDescriptors: string;
  class: { id: string; code: string; name: string | null } | null;
}): CheckpointAssessmentResponse["session"] {
  return {
    id: session.id,
    code: session.code,
    semesterId: session.semesterId,
    semesterNumber: session.semesterNumber,
    date: session.date,
    type: "CHECKPOINT",
    lessonNumber: session.lessonNumber,
    displayLabel: session.displayLabel,
    classId: session.classId,
    class: session.class,
    disabledMetrics: disabledDimensions(session),
    metricDescriptors: metricDescriptors(session),
  };
}

async function loadCheckpointSession(db: AssessmentDb, sessionId: string, forWrite = false) {
  await assertSessionAvailable(sessionId, db);
  const session = await db.classSession.findUnique({ where: { id: sessionId }, select: sessionSelect });
  if (!session) throw new ServiceError("课次不存在", 404);
  if (session.type !== "CHECKPOINT") throw new ServiceError("只有 CHECKPOINT 课次支持原始测评录入", 400);
  if (forWrite && !metricEnabled(session, "A")) throw new ServiceError("该检查点已禁用 A，不能录入原始测评", 400);
  return session;
}

function activeRosterWhere(session: { semesterId: string; classId: string | null }) {
  return {
    semesterId: session.semesterId,
    rosterStatus: "ACTIVE" as const,
    ...(session.classId ? { classId: session.classId } : {}),
    class: { deletedAt: null, semester: { deletedAt: null } },
  };
}

async function assertActiveAssessmentRoster(
  db: AssessmentDb,
  session: { id: string; semesterId: string; classId: string | null },
  studentIds: string[],
) {
  if (studentIds.length === 0) return;
  const students = await db.student.findMany({
    where: {
      id: { in: studentIds },
      enrollments: { some: activeRosterWhere(session) },
    },
    select: { id: true },
  });
  if (students.length !== studentIds.length) {
    throw new ServiceError("存在不属于当前课次学期班级 ACTIVE 花名册的学生", 409);
  }
}

async function loadCheckpointAssessmentResponse(db: AssessmentDb, sessionId: string, includeHistory = true): Promise<CheckpointAssessmentResponse> {
  const session = await loadCheckpointSession(db, sessionId);
  const historicalStudentRows = await db.sessionMetricHistory.findMany({
    where: { sessionId: session.id },
    select: { studentId: true },
  });
  const historicalStudentIds = [...new Set(historicalStudentRows.map((row) => row.studentId))];
  const students = await db.student.findMany({
    where: {
      OR: [
        { enrollments: { some: activeRosterWhere(session) } },
        { sessionMetrics: { some: { sessionId: session.id } } },
        ...(historicalStudentIds.length ? [{ id: { in: historicalStudentIds } }] : []),
      ],
    },
    orderBy: [{ studentId: "asc" }],
    select: {
      id: true,
      studentId: true,
      name: true,
      enrollments: {
        where: { semesterId: session.semesterId },
        select: {
          classId: true,
          rosterStatus: true,
          class: { select: { id: true, code: true, name: true, deletedAt: true, semester: { select: { deletedAt: true } } } },
        },
      },
    },
  });
  const studentIds = students.map((student) => student.id);
  const metrics = await db.sessionMetric.findMany({ where: { sessionId: session.id, studentId: { in: studentIds } } });
  const actualHistories = includeHistory && studentIds.length
    ? await db.sessionMetricHistory.findMany({ where: { sessionId: session.id, studentId: { in: studentIds } }, orderBy: { archivedAt: "desc" } })
    : [];
  const metricByStudent = new Map(metrics.map((metric) => [metric.studentId, metric]));
  const historyByStudent = new Map<string, CheckpointAssessmentHistory[]>();
  for (const history of actualHistories) {
    const rows = historyByStudent.get(history.studentId) ?? [];
    rows.push({
      id: history.id,
      rawScore: history.rawScore,
      maxScore: history.maxScore,
      assessmentStatus: history.assessmentStatus,
      scoreA: history.scoreA,
      conversionRuleVersion: history.conversionRuleVersion,
      sessionConfigSnapshot: history.sessionConfigSnapshot,
      archivedAt: history.archivedAt.toISOString(),
      changeType: history.changeType,
    });
    historyByStudent.set(history.studentId, rows);
  }
  return {
    session: sessionResponse(session),
    roster: students.map((student) => {
      const metric = metricByStudent.get(student.id);
      const enrollment = student.enrollments.find((item) => item.classId === session.classId) ?? student.enrollments[0] ?? null;
      // A transfer changes the current roster, not the class that owns this
      // checkpoint. Enrollment remains the authority for editability only.
      const checkpointClass = session.class ?? enrollment?.class;
      return {
        id: student.id,
        studentId: student.studentId,
        name: student.name,
        classId: checkpointClass?.id ?? null,
        classCode: checkpointClass?.code ?? null,
        className: checkpointClass?.name ?? null,
        rosterStatus: enrollment?.rosterStatus ?? null,
        editable: Boolean(
          enrollment
          && enrollment.rosterStatus === "ACTIVE"
          && (!session.classId || enrollment.classId === session.classId)
          && !enrollment.class.deletedAt
          && !enrollment.class.semester.deletedAt,
        ),
        rawScore: metric?.rawScore ?? null,
        maxScore: metric?.maxScore ?? null,
        assessmentStatus: metric?.assessmentStatus ?? null,
        scoreA: metric?.scoreA ?? null,
        conversionRuleVersion: metric?.conversionRuleVersion ?? null,
        history: historyByStudent.get(student.id) ?? [],
      } satisfies CheckpointAssessmentRow;
    }),
  };
}

export async function getCheckpointAssessments(sessionId: string, db: AssessmentDb = prisma, includeHistory = true) {
  return loadCheckpointAssessmentResponse(db, sessionId, includeHistory);
}

export async function saveCheckpointAssessments(
  sessionId: string,
  rawResults: unknown,
  db: AssessmentDb = prisma,
): Promise<SaveCheckpointAssessmentsResult> {
  if (!Array.isArray(rawResults)) throw new ServiceError("results 必须是数组", 400);
  const results = rawResults.map(normalizeAssessmentInput);
  const studentIds = results.map((result) => result.studentId);
  if (new Set(studentIds).size !== studentIds.length) throw new ServiceError("同一批次不能重复提交同一学生", 400);

  return db.$transaction(async (tx) => {
    const session = await loadCheckpointSession(tx, sessionId, results.length > 0);
    await assertActiveAssessmentRoster(tx, session, studentIds);
    if (results.length === 0) return { success: true, updated: 0, unchanged: 0 };

    const existingMetrics = await tx.sessionMetric.findMany({
      where: { sessionId: session.id, studentId: { in: studentIds } },
    });
    const existingByStudent = new Map(existingMetrics.map((metric) => [metric.studentId, metric]));
    let updated = 0;
    let unchanged = 0;
    for (const result of results) {
      const current = existingByStudent.get(result.studentId);
      const next = result.assessmentStatus === "RECORDED"
        ? {
            rawScore: result.rawScore!,
            maxScore: result.maxScore!,
            scoreA: deriveAssessmentA(result.rawScore!, result.maxScore!),
            assessmentStatus: "RECORDED" as const,
            conversionRuleVersion: ASSESSMENT_CONVERSION_VERSION,
          }
        : {
            rawScore: null,
            maxScore: null,
            scoreA: null,
            assessmentStatus: result.assessmentStatus,
            conversionRuleVersion: null,
          };
      const changed = !current
        || current.rawScore !== next.rawScore
        || current.maxScore !== next.maxScore
        || current.scoreA !== next.scoreA
        || current.assessmentStatus !== next.assessmentStatus
        || current.conversionRuleVersion !== next.conversionRuleVersion;
      if (!changed) {
        unchanged += 1;
        continue;
      }
      if (current) {
        await archiveMetricBeforeUpdate(current.id, "update", tx);
        await tx.sessionMetric.update({ where: { id: current.id }, data: next });
      } else {
        await tx.sessionMetric.create({
          data: {
            studentId: result.studentId,
            date: session.date,
            sessionId: session.id,
            scoreA: next.scoreA,
            scoreB: null,
            scoreC: null,
            scoreD: null,
            rawScore: next.rawScore,
            maxScore: next.maxScore,
            assessmentStatus: next.assessmentStatus,
            conversionRuleVersion: next.conversionRuleVersion,
            operator: "teacher",
          },
        });
      }
      updated += 1;
    }

    if (updated > 0) {
      await tx.teachingSummaryCache.deleteMany({
        where: {
          OR: [
            { scopeType: "session", scopeKey: `session:${session.code}` },
            { scopeType: "date", scopeKey: `date:${session.semesterId}:${session.date}` },
          ],
        },
      });
      await invalidateFeedbackPlans({
        classId: session.classId ?? undefined,
        semesterId: session.semesterId,
        sessionId: session.id,
        studentIds,
      }, tx);
    }

    return { success: true, updated, unchanged };
  }, { timeout: 15_000 });
}
