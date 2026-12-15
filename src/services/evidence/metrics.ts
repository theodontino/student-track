import { buildObservationCoverageReport } from "@/services/fixed-reports-service";
import { prisma } from "@/lib/prisma";
import { listSemesterStudentIds } from "@/services/student-enrollment-service";
import { buildQuestionResponseMatrix, computeMatrixSummary } from "@/services/question-matrix-service";

export type MetricId = "active_students" | "valid_attempts" | "independent_correct_rate" | "observation_coverage";
export type MetricScope = { semesterId: string; classIds: string[]; studentIds?: string[] };
/** Supplied by a trusted server-side caller, never taken from the requested scope. */
export type MetricAuthorization = {
  classIds: string[];
  studentIds?: string[];
  /** Separate entitlement for unscoped TeacherObservation records, per student. */
  observationHistoryStudentIds?: string[];
};
export type MetricResult = {
  metricId: MetricId;
  scope: MetricScope;
  asOf: string;
  ruleVersion: string;
  status: "available" | "missing" | "unsupported";
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  grain: string;
  window: string;
  missingPolicy: string;
  sourceRefs: string[];
  capturePath: string;
  coverage: string;
  evidence: { type: string; id: string }[];
  explanation: string;
  breakdown?: Record<string, number>;
};

export const METRIC_REGISTRY: Record<
  MetricId,
  { grain: string; sourceRefs: string[]; capturePath: string; missingPolicy: string; explanation: string }
> = {
  active_students: {
    grain: "student",
    sourceRefs: ["StudentClassEnrollment"],
    capturePath: "学期花名册",
    missingPolicy: "无匹配名单为零；历史名单不可回放",
    explanation: "当前 ACTIVE 名单按学生去重，不代表历史在读人数。",
  },
  valid_attempts: {
    grain: "attempt",
    sourceRefs: ["StudentQuestionResponse"],
    capturePath: "作答记录",
    missingPolicy: "未采集不计作未交；无记录为零",
    explanation: "按 idempotencyKey 去重的已提交作答；未交和未布置单独计数。",
  },
  independent_correct_rate: {
    grain: "student-session-question",
    sourceRefs: ["StudentQuestionResponse", "question-matrix-service"],
    capturePath: "逐题矩阵",
    missingPolicy: "分母为零时未知；未采集不计入分母",
    explanation: "沿用矩阵按已交口径：独立答对 / 已交；同课次同学生同题取最新记录。",
  },
  observation_coverage: {
    grain: "student",
    sourceRefs: ["fixed-reports-service", "TeacherObservation", "StepElementEncounter", "StepCardAssignment"],
    capturePath: "课堂观察覆盖率报告",
    missingPolicy: "名单为空时未知；无记录不等于未观察",
    explanation: "沿用现有报告：有相关记录的学生 / 报告目标名单；不是应观察学生人次，也不是观察落实率。",
  },
};

function intersect(requested: string[] | undefined, allowed: string[]): string[] {
  const set = new Set(allowed);
  return [...new Set(requested === undefined ? allowed : requested)].filter((id) => set.has(id));
}

/** Live only: mutable roster, records, and matrix collapse cannot reconstruct a historical snapshot. */
export async function queryMetric(
  input: { metricId: MetricId; scope: MetricScope; asOf?: string },
  authorization: MetricAuthorization,
): Promise<MetricResult> {
  if (!Object.hasOwn(METRIC_REGISTRY, input.metricId)) throw new Error("Invalid metric request");
  const definition = METRIC_REGISTRY[input.metricId];
  if (
    !Array.isArray(input.scope.classIds) ||
    !input.scope.semesterId ||
    !authorization ||
    !Array.isArray(authorization.classIds)
  )
    throw new Error("Invalid metric request or authorization");
  const requestedClassIds = intersect(input.scope.classIds, authorization.classIds);
  const classes = requestedClassIds.length
    ? await prisma.class.findMany({
        where: {
          id: { in: requestedClassIds },
          semesterId: input.scope.semesterId,
          deletedAt: null,
          semester: { deletedAt: null },
        },
        select: { id: true },
      })
    : [];
  const classIds = classes.map((klass) => klass.id);
  const studentIds =
    authorization.studentIds === undefined
      ? input.scope.studentIds
      : intersect(input.scope.studentIds, authorization.studentIds);
  if (studentIds?.some((id) => !id || id.trim() !== id)) throw new Error("Invalid student scope");
  const scope: MetricScope = {
    semesterId: input.scope.semesterId,
    classIds,
    ...(studentIds === undefined ? {} : { studentIds }),
  };
  const now = new Date();
  const result: MetricResult = {
    metricId: input.metricId,
    scope,
    asOf: now.toISOString(),
    ruleVersion: "b4-metrics-live.v1",
    status: "missing",
    value: null,
    numerator: null,
    denominator: null,
    ...definition,
    window: "live",
    coverage: "未计算",
    evidence: [],
  };
  if (input.asOf !== undefined)
    return {
      ...result,
      asOf: input.asOf,
      status: "unsupported",
      window: "historical",
      explanation: `${definition.explanation} 历史时点回放尚不支持。`,
    };
  if (!classIds.length || (studentIds !== undefined && !studentIds.length))
    return { ...result, status: "missing", explanation: `${definition.explanation} 授权范围为空。` };

  if (input.metricId === "active_students") {
    const lists = await Promise.all(
      classIds.map((classId) =>
        listSemesterStudentIds(prisma, { semesterId: scope.semesterId, classId, activeOnly: true }),
      ),
    );
    const allowed = studentIds === undefined ? null : new Set(studentIds);
    const ids = [...new Set(lists.flat())].filter((id) => !allowed || allowed.has(id));
    return {
      ...result,
      status: "available",
      value: ids.length,
      numerator: ids.length,
      coverage: "当前有效花名册",
      evidence: ids.map((id) => ({ type: "student", id })),
    };
  }

  if (input.metricId === "valid_attempts") {
    const rows = await prisma.studentQuestionResponse.findMany({
      where: {
        classId: { in: classIds },
        class: { deletedAt: null, semesterId: scope.semesterId, semester: { deletedAt: null } },
        OR: [
          { sessionId: null },
          {
            session: {
              semesterId: scope.semesterId,
              classId: { in: classIds },
              class: { deletedAt: null },
              semester: { deletedAt: null },
            },
          },
        ],
        ...(studentIds === undefined ? {} : { studentId: { in: studentIds } }),
      },
      select: {
        id: true,
        classId: true,
        session: { select: { classId: true } },
        idempotencyKey: true,
        occurredAt: true,
        submissionStatus: true,
        assistLevel: true,
      },
    });
    const seen = new Set<string>();
    const breakdown = {
      submitted: 0,
      missing: 0,
      not_assigned: 0,
      independent: 0,
      prompted: 0,
      unknown: 0,
      invalidTime: 0,
    };
    const evidence: MetricResult["evidence"] = [];
    for (const row of rows) {
      if (row.session && row.session.classId !== row.classId) continue;
      if (seen.has(row.idempotencyKey)) continue;
      seen.add(row.idempotencyKey);
      const time = Date.parse(row.occurredAt);
      if (!Number.isFinite(time) || time > now.getTime()) {
        breakdown.invalidTime++;
        continue;
      }
      if (
        row.submissionStatus !== "submitted" &&
        row.submissionStatus !== "missing" &&
        row.submissionStatus !== "not_assigned"
      )
        continue;
      breakdown[row.submissionStatus]++;
      evidence.push({ type: "StudentQuestionResponse", id: row.id });
      if (row.submissionStatus === "submitted")
        breakdown[
          row.assistLevel === "independent" || row.assistLevel === "prompted" ? row.assistLevel : "unknown"
        ]++;
    }
    return {
      ...result,
      status: "available",
      value: breakdown.submitted,
      numerator: breakdown.submitted,
      coverage: "有有效时间的作答记录；无时间及未来记录单列",
      evidence,
      breakdown,
    };
  }

  if (input.metricId === "independent_correct_rate") {
    // The matrix service permits a response class and session to point to different
    // classes or semesters. Refuse that scope rather than exposing another class.
    const scoped = await prisma.studentQuestionResponse.findMany({
      where: { classId: { in: classIds }, ...(studentIds === undefined ? {} : { studentId: { in: studentIds } }) },
      select: {
        classId: true,
        sessionId: true,
        session: {
          select: {
            semesterId: true,
            classId: true,
            class: { select: { deletedAt: true } },
            semester: { select: { deletedAt: true } },
          },
        },
      },
    });
    if (
      scoped.some(
        ({ classId, sessionId, session }) =>
          sessionId !== null &&
          (!session ||
            session.semesterId !== scope.semesterId ||
            !session.classId ||
            session.classId !== classId ||
            !session.class ||
            session.class.deletedAt ||
            session.semester.deletedAt),
      )
    )
      return {
        ...result,
        status: "unsupported",
        explanation: `${definition.explanation} 存在跨授权范围或已删除课次，当前矩阵不能安全收窄。`,
      };
    const matrix = await buildQuestionResponseMatrix({
      semesterId: scope.semesterId,
      classIds,
      ...(studentIds === undefined ? {} : { studentIds }),
    });
    const cells = matrix.rows.flatMap((row) => Object.values(row.cells)).filter((cell) => cell.responseId);
    if (
      cells.some(
        (cell) =>
          !cell.occurredAt ||
          !Number.isFinite(Date.parse(cell.occurredAt)) ||
          Date.parse(cell.occurredAt) > now.getTime(),
      )
    )
      return {
        ...result,
        status: "unsupported",
        explanation: `${definition.explanation} 存在未来或无效时间的最新记录，无法安全还原矩阵。`,
      };
    const summary = computeMatrixSummary(
      matrix.rows,
      matrix.columns.map((column) => column.questionId),
    );
    const rate = summary.independentCorrectRateBySubmitted;
    return {
      ...result,
      status: rate.ratio === null ? "missing" : "available",
      value: rate.ratio,
      numerator: rate.numerator,
      denominator: rate.denominator,
      coverage: `已交 ${summary.submittedCount}，未采集 ${summary.submissionStatusCounts.not_collected}`,
      evidence: cells.map((cell) => ({ type: "StudentQuestionResponse", id: cell.responseId! })),
      breakdown: {
        ...summary.submissionStatusCounts,
        ...summary.classificationCounts,
        ungraded: summary.ungradedCount,
      },
    };
  }

  // The legacy denominator is the union of active enrollment and scoped responses.
  // Never pass arbitrary student IDs to the legacy report: it adds missing IDs to the roster.
  const history = new Set(authorization.observationHistoryStudentIds);
  if (!history.size) return { ...result, status: "unsupported", explanation: "缺少跨班教师观察历史的读取权限。" };
  const students = studentIds === undefined ? {} : { studentId: { in: studentIds } };
  const [enrolled, responded] = await Promise.all([
    prisma.studentClassEnrollment.findMany({
      where: { ...students, classId: { in: classIds }, semesterId: scope.semesterId, rosterStatus: "ACTIVE" },
      select: { studentId: true },
    }),
    prisma.studentQuestionResponse.findMany({
      where: {
        ...students,
        classId: { in: classIds },
        OR: [
          { sessionId: null },
          {
            session: { semesterId: scope.semesterId, classId: { in: classIds } },
          },
        ],
      },
      select: { studentId: true, classId: true, session: { select: { classId: true } } },
    }),
  ]);
  const roster = [
    ...new Set(
      [...enrolled, ...responded.filter((r) => !r.session || r.session.classId === r.classId)].map(
        (r) => r.studentId,
      ),
    ),
  ];
  if (!roster.length) return result;
  if (roster.some((id) => !history.has(id)))
    return { ...result, status: "unsupported", explanation: "原报表包含未授权的教师观察历史，无法按原分母计算。" };
  const report = await buildObservationCoverageReport({ semesterId: scope.semesterId, classIds, studentIds: roster });
  const rate = report.coverageRate;
  return {
    ...result,
    status: rate.ratio === null ? "missing" : "available",
    value: rate.ratio,
    numerator: rate.numerator,
    denominator: rate.denominator,
    coverage: "原报表口径，教师观察含学生跨班历史，巡堂及卡片限所选班级。",
    evidence: report.students.map((s) => ({ type: "student", id: s.studentId })),
    breakdown: { observed: report.observedStudentCount, unobserved: report.unobservedStudentCount },
  };
}
