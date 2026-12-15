import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import {
  AssistLevelSchema,
  OutcomeSchema,
  ResponseClassificationSchema,
  SubmissionStatusSchema,
  QuestionUsageKindSchema,
} from "@/lib/contracts/question-bank";
import {
  CreateSavedReportViewInputSchema,
  ExportStampedReportInputSchema,
  FixedReportFiltersSchema,
  SavedReportKindSchema,
  SavedViewModeSchema,
  type CapabilityBucketMetric,
  type ClassCapabilityComparisonReport,
  type ClassCapabilityRow,
  type CreateSavedReportViewInput,
  type ExportStampedReportInput,
  type FixedReportFilters,
  type NormalizedFixedReportFilters,
  type ObservationCoverageReport,
  type ObservationCoverageStudentRow,
  type QuestionUsageHistoryReport,
  type QuestionUsageHistoryRow,
  type ReportDenominatorMode,
  type ReportRateMetric,
  type ReportStampDto,
  type SavedReportKind,
  type SavedReportViewDto,
  type SavedViewMode,
  type StudentLongitudinalPoint,
  type StudentLongitudinalReport,
  type StudentLongitudinalRow,
} from "@/lib/contracts/fixed-reports";
import { isAssignedResponse, isSubmittedResponse } from "@/lib/question-bank/classification";
import { prisma } from "@/lib/prisma";
import {
  buildQuestionResponseMatrix,
  computeMatrixSummary,
  type QuestionResponseMatrixResult,
} from "@/services/question-matrix-service";
import { safeParseJson } from "@/services/question-response-service";
import { ServiceError } from "@/services/service-error";

export type StampedQuestionMatrixReport = QuestionResponseMatrixResult & {
  reportKind: "question_matrix";
  dataFingerprint: string;
  stamp: ReportStampDto;
};

export type AnyStampedReport =
  | StampedQuestionMatrixReport
  | StudentLongitudinalReport
  | ClassCapabilityComparisonReport
  | ObservationCoverageReport
  | QuestionUsageHistoryReport;

export interface SavedReportViewResolution {
  view: SavedReportViewDto;
  mode: SavedViewMode;
  report: AnyStampedReport;
  originalFingerprint: string | null;
  currentFingerprint: string;
  dataChangedSinceSnapshot: boolean;
  changeSummary: string[];
  restrictedByAuthorization: boolean;
}

const REPORT_TITLES: Record<SavedReportKind, string> = {
  question_matrix: "逐题作答矩阵",
  student_longitudinal: "学生历次作答表现报告",
  class_capability_comparison: "班级与知识点/能力横向对比报告",
  observation_coverage: "课堂观察覆盖率报告",
  question_usage_history: "题目使用史与备选分离报告",
};

const CAPABILITY_DIMENSIONS = ["knowledge_point", "capability", "cognitive_level"] as const;
const LIVE_SESSION_FILTER: Prisma.ClassSessionWhereInput = {
  semester: { deletedAt: null },
  OR: [{ classId: null }, { class: { deletedAt: null } }],
};

function normalizeIdList(values?: string[]): string[] {
  return Array.from(new Set((values ?? []).map((v) => v.trim()).filter(Boolean)));
}

export function normalizeFixedReportFilters(
  raw?: FixedReportFilters,
  overrideDenominator?: ReportDenominatorMode,
): NormalizedFixedReportFilters {
  const parsed = raw ? FixedReportFiltersSchema.parse(raw) : {};
  return {
    ...(parsed.semesterId ? { semesterId: parsed.semesterId } : {}),
    classIds: normalizeIdList(parsed.classIds),
    studentIds: normalizeIdList(parsed.studentIds),
    questionIds: normalizeIdList(parsed.questionIds),
    sessionIds: normalizeIdList(parsed.sessionIds),
    ...(parsed.dateFrom ? { dateFrom: parsed.dateFrom } : {}),
    ...(parsed.dateTo ? { dateTo: parsed.dateTo } : {}),
    denominatorMode: overrideDenominator ?? parsed.denominatorMode ?? "submitted",
  };
}

function makeRate(numerator: number, denominator: number): ReportRateMetric {
  return {
    numerator,
    denominator,
    ratio: denominator > 0 ? numerator / denominator : null,
    display: `${numerator}/${denominator}`,
  };
}

function matchesDateRange(dateValue: string | null | undefined, dateFrom?: string, dateTo?: string): boolean {
  if (!dateFrom && !dateTo) return true;
  if (!dateValue) return false;
  const day = dateValue.trim().slice(0, 10);
  if (dateFrom && day < dateFrom.slice(0, 10)) return false;
  if (dateTo && day > dateTo.slice(0, 10)) return false;
  return true;
}

function computeCanonicalFingerprint(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildDenominatorFormula(reportKind: SavedReportKind, denominatorMode: ReportDenominatorMode): string {
  if (reportKind === "observation_coverage") {
    return `覆盖率 = 已覆盖学生数 / 目标名单总人数（默认作答口径参数: ${denominatorMode}）`;
  }
  if (reportKind === "question_usage_history") {
    return `实际使用次数仅计 QuestionUsageRecord；备选清单独立计 shortlistCount；分母参数: ${denominatorMode}`;
  }
  return denominatorMode === "submitted"
    ? "独立答对率（按已交）= independent_correct / submitted（仅含已交卷作答，不含未交与未布置）"
    : "独立答对率（按已布置）= independent_correct / (submitted + missing)（含已布置未交，不含未布置）";
}

function buildScopeDescription(filters: NormalizedFixedReportFilters): string {
  const parts: string[] = [];
  if (filters.semesterId) parts.push(`学期=${filters.semesterId}`);
  if (filters.classIds.length) parts.push(`班级(${filters.classIds.length})`);
  if (filters.studentIds.length) parts.push(`学生(${filters.studentIds.length})`);
  if (filters.questionIds.length) parts.push(`题目(${filters.questionIds.length})`);
  if (filters.sessionIds.length) parts.push(`课次(${filters.sessionIds.length})`);
  if (filters.dateFrom || filters.dateTo) parts.push(`日期=${filters.dateFrom ?? ".."}~${filters.dateTo ?? ".."}`);
  return parts.length > 0 ? parts.join(" · ") : "全量未删除教学范围";
}

function buildReportStamp(params: {
  reportKind: SavedReportKind;
  filters: NormalizedFixedReportFilters;
  sampleSize: { students: number; questions: number; records: number };
  missingSummary: {
    missingCount: number;
    ungradedCount: number;
    unknownPromptCount: number;
    notCollectedCount: number;
  };
  dataFingerprint: string;
  viewMode?: SavedViewMode;
  snapshotTakenAt?: string | null;
}): ReportStampDto {
  return {
    reportKind: params.reportKind,
    title: REPORT_TITLES[params.reportKind],
    scopeDescription: buildScopeDescription(params.filters),
    timeRange: {
      dateFrom: params.filters.dateFrom ?? null,
      dateTo: params.filters.dateTo ?? null,
    },
    sampleSize: params.sampleSize,
    denominatorMode: params.filters.denominatorMode,
    denominatorFormula: buildDenominatorFormula(params.reportKind, params.filters.denominatorMode),
    missingSummary: params.missingSummary,
    dataFingerprint: params.dataFingerprint,
    generatedAt: new Date().toISOString(),
    viewMode: params.viewMode ?? "live",
    snapshotTakenAt: params.snapshotTakenAt ?? null,
  };
}

interface MetricAccumulator {
  submittedCount: number;
  assignedCount: number;
  notAssignedCount: number;
  independentCorrectCount: number;
  promptedCorrectCount: number;
  promptedWrongCount: number;
  independentWrongCount: number;
  missingCount: number;
  ungradedCount: number;
  unknownAssistCount: number;
}

function createMetricAccumulator(): MetricAccumulator {
  return {
    submittedCount: 0,
    assignedCount: 0,
    notAssignedCount: 0,
    independentCorrectCount: 0,
    promptedCorrectCount: 0,
    promptedWrongCount: 0,
    independentWrongCount: 0,
    missingCount: 0,
    ungradedCount: 0,
    unknownAssistCount: 0,
  };
}

function addResponseToAccumulator(
  acc: MetricAccumulator,
  row: { submissionStatus: string; outcome: string; assistLevel: string; classification: string },
) {
  const submissionStatus = SubmissionStatusSchema.parse(row.submissionStatus);
  const outcome = OutcomeSchema.parse(row.outcome);
  const assistLevel = AssistLevelSchema.parse(row.assistLevel);
  const classification = ResponseClassificationSchema.parse(row.classification);

  if (submissionStatus === "not_assigned") {
    acc.notAssignedCount += 1;
    return;
  }
  if (isSubmittedResponse(submissionStatus)) acc.submittedCount += 1;
  if (isAssignedResponse(submissionStatus)) acc.assignedCount += 1;

  if (submissionStatus === "missing") {
    acc.missingCount += 1;
    return;
  }
  if (outcome === "ungraded") {
    acc.ungradedCount += 1;
    return;
  }
  if (assistLevel === "unknown" || classification === "unknown") {
    acc.unknownAssistCount += 1;
    return;
  }
  if (classification === "independent_correct") acc.independentCorrectCount += 1;
  else if (classification === "prompted_correct") acc.promptedCorrectCount += 1;
  else if (classification === "prompted_wrong") acc.promptedWrongCount += 1;
  else if (classification === "independent_wrong") acc.independentWrongCount += 1;
}

async function fetchCollapsedScopedResponses(filters: NormalizedFixedReportFilters) {
  const rawResponses = await prisma.studentQuestionResponse.findMany({
    where: {
      AND: [
        ...(filters.semesterId
          ? [{ OR: [{ class: { semesterId: filters.semesterId } }, { session: { semesterId: filters.semesterId } }] }]
          : []),
        { OR: [{ classId: null }, { class: { deletedAt: null, semester: { deletedAt: null } } }] },
        { OR: [{ sessionId: null }, { session: LIVE_SESSION_FILTER }] },
      ],
      ...(filters.questionIds.length > 0 ? { questionId: { in: filters.questionIds } } : {}),
      ...(filters.classIds.length > 0 ? { classId: { in: filters.classIds } } : {}),
      ...(filters.studentIds.length > 0 ? { studentId: { in: filters.studentIds } } : {}),
      ...(filters.sessionIds.length > 0 ? { sessionId: { in: filters.sessionIds } } : {}),
    },
    include: {
      student: { select: { id: true, name: true, studentId: true } },
      class: { select: { id: true, code: true, name: true } },
      session: { select: { id: true, code: true, date: true } },
      sourceAppearance: { select: { questionNo: true } },
      question: {
        select: {
          id: true,
          appearances: { select: { questionNo: true }, orderBy: { createdAt: "asc" }, take: 1 },
        },
      },
    },
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const dateFiltered = rawResponses.filter((row) =>
    matchesDateRange(row.occurredAt, filters.dateFrom, filters.dateTo),
  );

  const collapsed = new Map<string, { row: (typeof dateFiltered)[number]; attemptCount: number }>();
  for (const row of dateFiltered) {
    const key = JSON.stringify([row.studentId, row.classId, row.sessionId, row.questionId]);
    const prev = collapsed.get(key);
    collapsed.set(key, {
      row,
      attemptCount: (prev?.attemptCount ?? 0) + 1,
    });
  }

  return Array.from(collapsed.values());
}

export async function buildStudentLongitudinalReport(
  rawFilters?: FixedReportFilters,
): Promise<StudentLongitudinalReport> {
  const filters = normalizeFixedReportFilters(rawFilters);
  const collapsed = await fetchCollapsedScopedResponses(filters);

  const studentBuckets = new Map<string, {
    studentId: string;
    studentName: string;
    studentCode: string;
    classId: string | null;
    className: string | null;
    acc: MetricAccumulator;
    points: StudentLongitudinalPoint[];
  }>();

  for (const { row, attemptCount } of collapsed) {
    let bucket = studentBuckets.get(row.studentId);
    if (!bucket) {
      bucket = {
        studentId: row.student.id,
        studentName: row.student.name,
        studentCode: row.student.studentId,
        classId: row.classId,
        className: row.class ? (row.class.name ?? row.class.code) : null,
        acc: createMetricAccumulator(),
        points: [],
      };
      studentBuckets.set(row.studentId, bucket);
    }
    addResponseToAccumulator(bucket.acc, row);
    const questionNo = row.sourceAppearance?.questionNo ?? row.question.appearances[0]?.questionNo ?? null;
    const textPreview = (row.initialAnswerText ?? "").trim();
    bucket.points.push({
      responseId: row.id,
      occurredAt: row.occurredAt,
      sessionId: row.sessionId,
      sessionCode: row.session?.code ?? null,
      classId: row.classId,
      className: row.class ? (row.class.name ?? row.class.code) : null,
      questionId: row.questionId,
      questionNo,
      classification: ResponseClassificationSchema.parse(row.classification),
      submissionStatus: SubmissionStatusSchema.parse(row.submissionStatus),
      assistLevel: AssistLevelSchema.parse(row.assistLevel),
      outcome: OutcomeSchema.parse(row.outcome),
      attemptCount,
      originalAnswerPreview: textPreview
        ? textPreview.slice(0, 120)
        : row.initialImageAssetId
          ? "[附图作答]"
          : null,
    });
  }

  const students: StudentLongitudinalRow[] = Array.from(studentBuckets.values())
    .map((b) => ({
      studentId: b.studentId,
      studentName: b.studentName,
      studentCode: b.studentCode,
      classId: b.classId,
      className: b.className,
      assignedCount: b.acc.assignedCount,
      submittedCount: b.acc.submittedCount,
      notAssignedCount: b.acc.notAssignedCount,
      independentCorrectCount: b.acc.independentCorrectCount,
      promptedCorrectCount: b.acc.promptedCorrectCount,
      promptedWrongCount: b.acc.promptedWrongCount,
      independentWrongCount: b.acc.independentWrongCount,
      missingCount: b.acc.missingCount,
      ungradedCount: b.acc.ungradedCount,
      unknownAssistCount: b.acc.unknownAssistCount,
      independentCorrectRateBySubmitted: makeRate(b.acc.independentCorrectCount, b.acc.submittedCount),
      independentCorrectRateByAssigned: makeRate(b.acc.independentCorrectCount, b.acc.assignedCount),
      points: b.points,
    }))
    .sort((a, b) => a.studentName.localeCompare(b.studentName) || a.studentId.localeCompare(b.studentId));

  const overall = createMetricAccumulator();
  const questionSet = new Set<string>();
  for (const { row } of collapsed) {
    addResponseToAccumulator(overall, row);
    questionSet.add(row.questionId);
  }

  const summary = {
    studentCount: students.length,
    recordCount: collapsed.length,
    submittedCount: overall.submittedCount,
    assignedCount: overall.assignedCount,
    independentCorrectCount: overall.independentCorrectCount,
    independentCorrectRateBySubmitted: makeRate(overall.independentCorrectCount, overall.submittedCount),
    independentCorrectRateByAssigned: makeRate(overall.independentCorrectCount, overall.assignedCount),
  };

  const dataFingerprint = computeCanonicalFingerprint({
    reportKind: "student_longitudinal",
    filters,
    students,
    summary,
  });

  return {
    reportKind: "student_longitudinal",
    filters,
    students,
    summary,
    dataFingerprint,
    stamp: buildReportStamp({
      reportKind: "student_longitudinal",
      filters,
      sampleSize: {
        students: students.length,
        questions: questionSet.size,
        records: collapsed.length,
      },
      missingSummary: {
        missingCount: overall.missingCount,
        ungradedCount: overall.ungradedCount,
        unknownPromptCount: overall.unknownAssistCount,
        notCollectedCount: 0,
      },
      dataFingerprint,
    }),
  };
}

export async function buildClassCapabilityComparisonReport(
  rawFilters?: FixedReportFilters,
): Promise<ClassCapabilityComparisonReport> {
  const filters = normalizeFixedReportFilters(rawFilters);
  const collapsed = await fetchCollapsedScopedResponses(filters);

  const questionIds = Array.from(new Set(collapsed.map((c) => c.row.questionId)));
  const annotations = questionIds.length > 0
    ? await prisma.questionAnnotation.findMany({
      where: {
        questionId: { in: questionIds },
        isActive: true,
        dimension: { in: [...CAPABILITY_DIMENSIONS] },
      },
      select: {
        questionId: true,
        questionVersionId: true,
        dimension: true,
        tag: true,
      },
    })
    : [];

  const classMap = new Map<string, {
    classId: string | null;
    classCode: string | null;
    className: string;
    students: Set<string>;
    questions: Set<string>;
    acc: MetricAccumulator;
    buckets: Map<string, { dimension: string; tag: string; acc: MetricAccumulator }>;
  }>();

  if (filters.classIds.length > 0) {
    const requestedClasses = await prisma.class.findMany({
      where: { id: { in: filters.classIds }, deletedAt: null, semester: { deletedAt: null } },
      select: { id: true, code: true, name: true },
    });
    for (const c of requestedClasses) {
      classMap.set(c.id, {
        classId: c.id,
        classCode: c.code,
        className: c.name ?? c.code,
        students: new Set(),
        questions: new Set(),
        acc: createMetricAccumulator(),
        buckets: new Map(),
      });
    }
  }

  for (const { row } of collapsed) {
    const key = row.classId ?? "__unassigned__";
    let entry = classMap.get(key);
    if (!entry) {
      entry = {
        classId: row.classId,
        classCode: row.class?.code ?? null,
        className: row.class ? (row.class.name ?? row.class.code) : "未分班",
        students: new Set(),
        questions: new Set(),
        acc: createMetricAccumulator(),
        buckets: new Map(),
      };
      classMap.set(key, entry);
    }
    entry.students.add(row.studentId);
    entry.questions.add(row.questionId);
    addResponseToAccumulator(entry.acc, row);

    const matchedAnns = annotations.filter(
      (a) => a.questionId === row.questionId && (!a.questionVersionId || a.questionVersionId === row.questionVersionId),
    );
    const seenDimTag = new Set<string>();
    for (const ann of matchedAnns) {
      const dimKey = `${ann.dimension}::${ann.tag}`;
      if (seenDimTag.has(dimKey)) continue;
      seenDimTag.add(dimKey);
      let bucket = entry.buckets.get(dimKey);
      if (!bucket) {
        bucket = { dimension: ann.dimension, tag: ann.tag, acc: createMetricAccumulator() };
        entry.buckets.set(dimKey, bucket);
      }
      addResponseToAccumulator(bucket.acc, row);
    }
  }

  const classes: ClassCapabilityRow[] = Array.from(classMap.values())
    .map((c) => {
      const dimensionBuckets: CapabilityBucketMetric[] = Array.from(c.buckets.values())
        .map((b) => ({
          dimension: b.dimension,
          tag: b.tag,
          submittedCount: b.acc.submittedCount,
          assignedCount: b.acc.assignedCount,
          independentCorrectCount: b.acc.independentCorrectCount,
          promptedCorrectCount: b.acc.promptedCorrectCount,
          missingCount: b.acc.missingCount,
          ungradedCount: b.acc.ungradedCount,
          unknownAssistCount: b.acc.unknownAssistCount,
          independentCorrectRateBySubmitted: makeRate(b.acc.independentCorrectCount, b.acc.submittedCount),
          independentCorrectRateByAssigned: makeRate(b.acc.independentCorrectCount, b.acc.assignedCount),
        }))
        .sort((a, b) => a.dimension.localeCompare(b.dimension) || a.tag.localeCompare(b.tag));

      return {
        classId: c.classId,
        classCode: c.classCode,
        className: c.className,
        studentCount: c.students.size,
        questionCount: c.questions.size,
        questionIds: Array.from(c.questions).sort(),
        submittedCount: c.acc.submittedCount,
        assignedCount: c.acc.assignedCount,
        independentCorrectCount: c.acc.independentCorrectCount,
        promptedCorrectCount: c.acc.promptedCorrectCount,
        promptedWrongCount: c.acc.promptedWrongCount,
        independentWrongCount: c.acc.independentWrongCount,
        missingCount: c.acc.missingCount,
        ungradedCount: c.acc.ungradedCount,
        unknownAssistCount: c.acc.unknownAssistCount,
        independentCorrectRateBySubmitted: makeRate(c.acc.independentCorrectCount, c.acc.submittedCount),
        independentCorrectRateByAssigned: makeRate(c.acc.independentCorrectCount, c.acc.assignedCount),
        dimensionBuckets,
      };
    })
    .sort((a, b) => a.className.localeCompare(b.className));

  const dimGroups = new Map<string, {
    dimension: string;
    tag: string;
    classBreakdown: Array<CapabilityBucketMetric & { classId: string | null; className: string }>;
  }>();
  for (const cls of classes) {
    for (const bucket of cls.dimensionBuckets) {
      const key = `${bucket.dimension}::${bucket.tag}`;
      const group = dimGroups.get(key) ?? { dimension: bucket.dimension, tag: bucket.tag, classBreakdown: [] };
      group.classBreakdown.push({ ...bucket, classId: cls.classId, className: cls.className });
      dimGroups.set(key, group);
    }
  }
  const capabilityDimensions = Array.from(dimGroups.values())
    .sort((a, b) => a.dimension.localeCompare(b.dimension) || a.tag.localeCompare(b.tag));

  const classesWithQuestions = classes.filter((c) => c.questionIds.length > 0);
  let sharedQuestionIds: string[] = [];
  let allClassesShareExactQuestionSet = false;
  let comparabilityNotice = "当前仅包含单个班级（或无跨班作答数据），不涉及跨班同题集可比性差异。";

  if (classesWithQuestions.length >= 2) {
    const firstSet = new Set(classesWithQuestions[0]!.questionIds);
    sharedQuestionIds = classesWithQuestions[0]!.questionIds.filter((qId) =>
      classesWithQuestions.every((c) => c.questionIds.includes(qId)),
    );
    allClassesShareExactQuestionSet = classesWithQuestions.every(
      (c) => c.questionIds.length === firstSet.size && c.questionIds.every((qId) => firstSet.has(qId)),
    );
    comparabilityNotice = allClassesShareExactQuestionSet
      ? `各对比班级作答了完全相同的题目集合（共 ${sharedQuestionIds.length} 题），具备直接横向可比性；仍需同时对照按已交与按已布置两种口径。`
      : `各对比班级作答题目集合不完全相同（共同题 ${sharedQuestionIds.length} 题），横向对比率仅供趋势参考，请结合各班题集与未交人数解读。`;
  } else if (classesWithQuestions.length === 1) {
    sharedQuestionIds = [...classesWithQuestions[0]!.questionIds];
    allClassesShareExactQuestionSet = true;
  }

  const allStudents = new Set(collapsed.map((c) => c.row.studentId));
  const overall = createMetricAccumulator();
  for (const { row } of collapsed) addResponseToAccumulator(overall, row);

  const dataFingerprint = computeCanonicalFingerprint({
    reportKind: "class_capability_comparison",
    filters,
    classes,
    capabilityDimensions,
    sharedQuestionIds,
    allClassesShareExactQuestionSet,
  });

  return {
    reportKind: "class_capability_comparison",
    filters,
    classes,
    capabilityDimensions,
    sharedQuestionIds,
    allClassesShareExactQuestionSet,
    comparabilityNotice,
    dataFingerprint,
    stamp: buildReportStamp({
      reportKind: "class_capability_comparison",
      filters,
      sampleSize: {
        students: allStudents.size,
        questions: questionIds.length,
        records: collapsed.length,
      },
      missingSummary: {
        missingCount: overall.missingCount,
        ungradedCount: overall.ungradedCount,
        unknownPromptCount: overall.unknownAssistCount,
        notCollectedCount: 0,
      },
      dataFingerprint,
    }),
  };
}

export async function buildObservationCoverageReport(
  rawFilters?: FixedReportFilters,
): Promise<ObservationCoverageReport> {
  const filters = normalizeFixedReportFilters(rawFilters);

  const scopedSessions = filters.sessionIds.length > 0
    ? await prisma.classSession.findMany({
      where: { id: { in: filters.sessionIds }, ...LIVE_SESSION_FILTER },
      select: { id: true, classId: true, semesterId: true },
    })
    : [];

  const enrollmentClassIds = normalizeIdList([
    ...filters.classIds,
    ...scopedSessions.flatMap((s) => (s.classId ? [s.classId] : [])),
  ]);
  const enrollmentSemesterIds = normalizeIdList([
    ...(filters.semesterId ? [filters.semesterId] : []),
    ...scopedSessions.map((s) => s.semesterId),
  ]);

  const enrollments = await prisma.studentClassEnrollment.findMany({
    where: {
      rosterStatus: "ACTIVE",
      class: { deletedAt: null },
      semester: { deletedAt: null },
      ...(enrollmentSemesterIds.length > 0 ? { semesterId: { in: enrollmentSemesterIds } } : {}),
      ...(enrollmentClassIds.length > 0 ? { classId: { in: enrollmentClassIds } } : {}),
      ...(filters.studentIds.length > 0 ? { studentId: { in: filters.studentIds } } : {}),
    },
    include: {
      student: { select: { id: true, name: true, studentId: true } },
      class: { select: { id: true, code: true, name: true } },
    },
  });

  const rosterMap = new Map<string, {
    studentId: string;
    studentName: string;
    studentCode: string;
    classId: string | null;
    className: string | null;
  }>();

  for (const e of enrollments) {
    if (!rosterMap.has(e.studentId)) {
      rosterMap.set(e.studentId, {
        studentId: e.student.id,
        studentName: e.student.name,
        studentCode: e.student.studentId,
        classId: e.classId,
        className: e.class.name ?? e.class.code,
      });
    }
  }

  const scopedResponses = await fetchCollapsedScopedResponses(filters);
  for (const { row } of scopedResponses) {
    if (!rosterMap.has(row.studentId)) {
      rosterMap.set(row.studentId, {
        studentId: row.student.id,
        studentName: row.student.name,
        studentCode: row.student.studentId,
        classId: row.classId,
        className: row.class ? (row.class.name ?? row.class.code) : null,
      });
    }
  }

  if (filters.studentIds.length > 0) {
    const missingIds = filters.studentIds.filter((id) => !rosterMap.has(id));
    if (missingIds.length > 0) {
      const extraStudents = await prisma.student.findMany({
        where: { id: { in: missingIds } },
        select: { id: true, name: true, studentId: true },
      });
      for (const s of extraStudents) {
        rosterMap.set(s.id, {
          studentId: s.id,
          studentName: s.name,
          studentCode: s.studentId,
          classId: null,
          className: null,
        });
      }
    }
  }

  const rosterStudentIds = Array.from(rosterMap.keys());
  const sessionWhere = {
    ...LIVE_SESSION_FILTER,
    ...(filters.semesterId ? { semesterId: filters.semesterId } : {}),
    ...(filters.classIds.length > 0 ? { classId: { in: filters.classIds } } : {}),
    ...(filters.sessionIds.length > 0 ? { id: { in: filters.sessionIds } } : {}),
  };

  const [observations, encounters, cards] = rosterStudentIds.length > 0
    ? await Promise.all([
      prisma.teacherObservation.findMany({
        where: { studentId: { in: rosterStudentIds } },
        select: { id: true, studentId: true, lastDetectedAt: true },
      }),
      prisma.stepElementEncounter.findMany({
        where: {
          deletedAt: null,
          studentId: { in: rosterStudentIds },
          session: sessionWhere,
        },
        select: { id: true, studentId: true, occurredAt: true },
      }),
      prisma.stepCardAssignment.findMany({
        where: {
          studentId: { in: rosterStudentIds },
          session: sessionWhere,
        },
        select: { assignmentId: true, studentId: true, assignedAt: true },
      }),
    ])
    : [[], [], []];

  const obsStats = new Map<string, { obs: number; classroom: number; card: number; lastAt: string | null }>();
  const touch = (studentId: string, kind: "obs" | "classroom" | "card", ts: string) => {
    const entry = obsStats.get(studentId) ?? { obs: 0, classroom: 0, card: 0, lastAt: null };
    entry[kind] += 1;
    if (!entry.lastAt || ts > entry.lastAt) entry.lastAt = ts;
    obsStats.set(studentId, entry);
  };

  for (const o of observations) {
    const iso = o.lastDetectedAt.toISOString();
    if (matchesDateRange(iso, filters.dateFrom, filters.dateTo)) {
      touch(o.studentId, "obs", iso);
    }
  }
  for (const e of encounters) {
    if (e.studentId && matchesDateRange(e.occurredAt, filters.dateFrom, filters.dateTo)) {
      touch(e.studentId, "classroom", e.occurredAt);
    }
  }
  for (const c of cards) {
    if (c.studentId && matchesDateRange(c.assignedAt, filters.dateFrom, filters.dateTo)) {
      touch(c.studentId, "card", c.assignedAt);
    }
  }

  const students: ObservationCoverageStudentRow[] = Array.from(rosterMap.values())
    .map((meta) => {
      const st = obsStats.get(meta.studentId) ?? { obs: 0, classroom: 0, card: 0, lastAt: null };
      const totalTouchCount = st.obs + st.classroom + st.card;
      return {
        ...meta,
        observationCount: st.obs,
        classroomEventCount: st.classroom,
        cardEventCount: st.card,
        totalTouchCount,
        isObserved: totalTouchCount > 0,
        lastObservedAt: st.lastAt,
      };
    })
    .sort((a, b) => a.studentName.localeCompare(b.studentName) || a.studentId.localeCompare(b.studentId));

  const observedStudentCount = students.filter((s) => s.isObserved).length;
  const totalStudents = students.length;
  const unobservedStudents = students
    .filter((s) => !s.isObserved)
    .map((s) => ({
      studentId: s.studentId,
      studentName: s.studentName,
      studentCode: s.studentCode,
      classId: s.classId,
      className: s.className,
    }));
  const coverageRate = makeRate(observedStudentCount, totalStudents);
  const totalTouchRecords = students.reduce((acc, s) => acc + s.totalTouchCount, 0);

  const dataFingerprint = computeCanonicalFingerprint({
    reportKind: "observation_coverage",
    filters,
    students,
    observedStudentCount,
    totalStudents,
  });

  return {
    reportKind: "observation_coverage",
    filters,
    students,
    observedStudentCount,
    unobservedStudentCount: unobservedStudents.length,
    totalStudents,
    coverageRate,
    unobservedStudents,
    dataFingerprint,
    stamp: buildReportStamp({
      reportKind: "observation_coverage",
      filters,
      sampleSize: {
        students: totalStudents,
        questions: 0,
        records: totalTouchRecords,
      },
      missingSummary: {
        missingCount: unobservedStudents.length,
        ungradedCount: 0,
        unknownPromptCount: 0,
        notCollectedCount: 0,
      },
      dataFingerprint,
    }),
  };
}

export async function buildQuestionUsageHistoryReport(
  rawFilters?: FixedReportFilters,
): Promise<QuestionUsageHistoryReport> {
  const filters = normalizeFixedReportFilters(rawFilters);
  const hasSessionScope = Boolean(filters.semesterId || filters.classIds.length || filters.sessionIds.length);

  const scopedSessionWhere = {
    ...LIVE_SESSION_FILTER,
    ...(filters.semesterId ? { semesterId: filters.semesterId } : {}),
    ...(filters.classIds.length > 0 ? { classId: { in: filters.classIds } } : {}),
    ...(filters.sessionIds.length > 0 ? { id: { in: filters.sessionIds } } : {}),
  };

  const [usageRowsRaw, shortlistRows, responseRows] = await Promise.all([
    prisma.questionUsageRecord.findMany({
      where: {
        ...(filters.questionIds.length > 0 ? { questionId: { in: filters.questionIds } } : {}),
        ...(hasSessionScope
          ? { session: scopedSessionWhere }
          : { OR: [{ sessionId: null }, { session: LIVE_SESSION_FILTER }] }),
      },
      include: { session: { select: { id: true, code: true } } },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.lessonQuestionShortlistItem.findMany({
      where: {
        status: "shortlisted",
        ...(filters.questionIds.length > 0 ? { questionId: { in: filters.questionIds } } : {}),
        targetSession: scopedSessionWhere,
      },
      include: { targetSession: { select: { id: true, code: true } } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    fetchCollapsedScopedResponses(filters),
  ]);

  const usageRows = usageRowsRaw.filter((u) => matchesDateRange(u.occurredAt, filters.dateFrom, filters.dateTo));

  const targetQuestionIds = filters.questionIds.length > 0
    ? filters.questionIds
    : normalizeIdList([
      ...usageRows.map((u) => u.questionId),
      ...shortlistRows.map((s) => s.questionId),
      ...responseRows.map((r) => r.row.questionId),
    ]);

  const questions = targetQuestionIds.length > 0
    ? await prisma.question.findMany({
      where: { id: { in: targetQuestionIds } },
      include: { versions: { orderBy: { versionNumber: "asc" } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
    : !hasSessionScope && !filters.studentIds.length && !filters.dateFrom && !filters.dateTo
      ? await prisma.question.findMany({
        include: { versions: { orderBy: { versionNumber: "asc" } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 500,
      })
      : [];

  const rows: QuestionUsageHistoryRow[] = questions.map((q) => {
    const currentVersion = (q.currentVersionId
      ? q.versions.find((v) => v.id === q.currentVersionId)
      : null) ?? q.versions.at(-1) ?? null;

    const qUsage = usageRows.filter((u) => u.questionId === q.id);
    const qShortlist = shortlistRows.filter((s) => s.questionId === q.id);
    const qSubmittedResponses = responseRows
      .filter((r) => r.row.questionId === q.id && r.row.submissionStatus === "submitted")
      .map((r) => r.row);

    const seenStudentMap = new Map<string, QuestionUsageHistoryRow["seenStudents"][number]>();
    for (const r of qSubmittedResponses) {
      seenStudentMap.set(r.studentId, {
        studentId: r.student.id,
        studentName: r.student.name,
        studentCode: r.student.studentId,
        latestOccurredAt: r.occurredAt,
        latestClassification: ResponseClassificationSchema.parse(r.classification),
      });
    }

    const seenSessionMap = new Map<string, QuestionUsageHistoryRow["seenSessions"][number]>();
    for (const u of qUsage) {
      if (u.sessionId) {
        seenSessionMap.set(u.sessionId, {
          sessionId: u.sessionId,
          sessionCode: u.session?.code ?? null,
          source: "usage_record",
        });
      }
    }
    for (const r of qSubmittedResponses) {
      if (r.sessionId && !seenSessionMap.has(r.sessionId)) {
        seenSessionMap.set(r.sessionId, {
          sessionId: r.sessionId,
          sessionCode: r.session?.code ?? null,
          source: "response",
        });
      }
    }

    const actualUsageCount = qUsage.length;
    const responseStudentCount = seenStudentMap.size;
    const hasHistory = actualUsageCount > 0 || responseStudentCount > 0;

    return {
      questionId: q.id,
      subject: q.subject,
      level: q.level,
      stemText: currentVersion?.stemText ?? null,
      actualUsageCount,
      usageRecords: qUsage.map((u) => ({
        id: u.id,
        sessionId: u.sessionId,
        sessionCode: u.session?.code ?? null,
        usageKind: QuestionUsageKindSchema.parse(u.usageKind),
        occurredAt: u.occurredAt,
        questionVersionId: u.questionVersionId,
      })),
      shortlistCount: qShortlist.length,
      shortlistSessions: qShortlist.map((s) => ({
        targetSessionId: s.targetSessionId,
        sessionCode: s.targetSession.code,
        selectionSourceRef: s.selectionSourceRef,
      })),
      responseStudentCount,
      seenStudents: Array.from(seenStudentMap.values()).sort((a, b) => a.studentName.localeCompare(b.studentName)),
      seenSessions: Array.from(seenSessionMap.values()).sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
      usageHistoryStatus: hasHistory ? "recorded" : "unknown_no_records",
      usageHistoryLabel: hasHistory ? "已查到记录" : "未查到记录",
    };
  });

  const recordedQuestionCount = rows.filter((r) => r.usageHistoryStatus === "recorded").length;
  const totalActualUsageRecords = rows.reduce((sum, r) => sum + r.actualUsageCount, 0);
  const totalShortlistedItems = rows.reduce((sum, r) => sum + r.shortlistCount, 0);
  const distinctStudents = new Set(rows.flatMap((r) => r.seenStudents.map((s) => s.studentId)));
  const summary = {
    questionCount: rows.length,
    recordedQuestionCount,
    unknownNoRecordsCount: rows.length - recordedQuestionCount,
    totalActualUsageRecords,
    totalShortlistedItems,
  };

  const dataFingerprint = computeCanonicalFingerprint({
    reportKind: "question_usage_history",
    filters,
    questions: rows,
    summary,
  });

  return {
    reportKind: "question_usage_history",
    filters,
    questions: rows,
    summary,
    dataFingerprint,
    stamp: buildReportStamp({
      reportKind: "question_usage_history",
      filters,
      sampleSize: {
        students: distinctStudents.size,
        questions: rows.length,
        records: totalActualUsageRecords + responseRows.filter((r) => r.row.submissionStatus === "submitted").length,
      },
      missingSummary: {
        missingCount: summary.unknownNoRecordsCount,
        ungradedCount: 0,
        unknownPromptCount: 0,
        notCollectedCount: 0,
      },
      dataFingerprint,
    }),
  };
}

export async function buildStampedQuestionMatrixReport(
  rawFilters?: FixedReportFilters,
): Promise<StampedQuestionMatrixReport> {
  const filters = normalizeFixedReportFilters(rawFilters);
  const matrix = await buildQuestionResponseMatrix({
    semesterId: filters.semesterId,
    classIds: filters.classIds,
    questionIds: filters.questionIds,
    studentIds: filters.studentIds,
    sessionIds: filters.sessionIds,
  });

  let rows = matrix.rows;
  let columns = matrix.columns;
  let summary = matrix.summary;

  if (filters.dateFrom || filters.dateTo) {
    rows = matrix.rows
      .map((row) => ({
        ...row,
        cells: Object.fromEntries(
          Object.entries(row.cells).filter(([, cell]) =>
            cell.submissionStatus === "not_collected"
            || matchesDateRange(cell.occurredAt, filters.dateFrom, filters.dateTo),
          ),
        ),
      }))
      .filter((row) => Object.values(row.cells).some((c) => c.submissionStatus !== "not_collected"));
    const qIds = columns.map((c) => c.questionId);
    summary = computeMatrixSummary(rows, qIds);
    columns = columns.map((col) => {
      const colSummary = computeMatrixSummary(rows, [col.questionId]);
      return { ...col, questionStats: {
        submittedCount: colSummary.submittedCount,
        assignedCount: colSummary.assignedCount,
        independentCorrectCount: colSummary.independentCorrectCount,
        independentCorrectRateBySubmitted: colSummary.independentCorrectRateBySubmitted,
        independentCorrectRateByAssigned: colSummary.independentCorrectRateByAssigned,
        classificationCounts: colSummary.classificationCounts,
      } };
    });
  }

  const totalRecords = rows.reduce(
    (sum, r) => sum + Object.values(r.cells).filter((c) => c.submissionStatus !== "not_collected").length,
    0,
  );
  const dataFingerprint = computeCanonicalFingerprint({
    reportKind: "question_matrix",
    filters,
    columns,
    rows,
    summary,
  });

  return {
    reportKind: "question_matrix",
    filters: matrix.filters,
    columns,
    rows,
    summary,
    dataFingerprint,
    stamp: buildReportStamp({
      reportKind: "question_matrix",
      filters,
      sampleSize: {
        students: summary.studentCount,
        questions: summary.questionCount,
        records: totalRecords,
      },
      missingSummary: {
        missingCount: summary.classificationCounts.missing,
        ungradedCount: summary.ungradedCount,
        unknownPromptCount: summary.unknownCount,
        notCollectedCount: summary.submissionStatusCounts.not_collected,
      },
      dataFingerprint,
    }),
  };
}

export async function runFixedReportByKind(
  reportKind: SavedReportKind,
  filters?: FixedReportFilters,
): Promise<AnyStampedReport> {
  const kind = SavedReportKindSchema.parse(reportKind);
  switch (kind) {
    case "question_matrix":
      return buildStampedQuestionMatrixReport(filters);
    case "student_longitudinal":
      return buildStudentLongitudinalReport(filters);
    case "class_capability_comparison":
      return buildClassCapabilityComparisonReport(filters);
    case "observation_coverage":
      return buildObservationCoverageReport(filters);
    case "question_usage_history":
      return buildQuestionUsageHistoryReport(filters);
  }
}

function mapSavedViewDto(row: {
  id: string;
  name: string;
  reportKind: string;
  viewMode: string;
  filtersJson: string;
  denominatorMode: string;
  selectionSnapshotId: string | null;
  dataFingerprint: string | null;
  snapshotTakenAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}): SavedReportViewDto {
  const parsedFilters = normalizeFixedReportFilters(
    safeParseJson<FixedReportFilters>(row.filtersJson, {}),
    row.denominatorMode === "assigned" ? "assigned" : "submitted",
  );
  return {
    id: row.id,
    name: row.name,
    reportKind: SavedReportKindSchema.parse(row.reportKind),
    viewMode: SavedViewModeSchema.parse(row.viewMode),
    filters: parsedFilters,
    denominatorMode: parsedFilters.denominatorMode,
    selectionSnapshotId: row.selectionSnapshotId,
    dataFingerprint: row.dataFingerprint,
    snapshotTakenAt: row.snapshotTakenAt ? row.snapshotTakenAt.toISOString() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function createSavedReportView(rawInput: CreateSavedReportViewInput): Promise<SavedReportViewDto> {
  const input = CreateSavedReportViewInputSchema.parse(rawInput);
  const filters = normalizeFixedReportFilters(input.filters, input.denominatorMode);

  if (input.selectionSnapshotId) {
    const sel = await prisma.reportSelectionSnapshot.findUnique({
      where: { id: input.selectionSnapshotId },
      select: { id: true },
    });
    if (!sel) {
      throw new ServiceError(`选区快照不存在: ${input.selectionSnapshotId}`, 404);
    }
  }

  const liveReport = await runFixedReportByKind(input.reportKind, filters);
  const takenAt = input.viewMode === "snapshot" ? new Date() : null;
  const reportForStorage: AnyStampedReport = takenAt
    ? {
      ...liveReport,
      stamp: {
        ...liveReport.stamp,
        viewMode: "snapshot",
        snapshotTakenAt: takenAt.toISOString(),
      },
    }
    : liveReport;

  const created = await prisma.savedReportView.create({
    data: {
      name: input.name,
      reportKind: input.reportKind,
      viewMode: input.viewMode,
      filtersJson: JSON.stringify(filters),
      denominatorMode: filters.denominatorMode,
      selectionSnapshotId: input.selectionSnapshotId ?? null,
      frozenSnapshotJson: input.viewMode === "snapshot" ? JSON.stringify(reportForStorage) : null,
      dataFingerprint: liveReport.dataFingerprint,
      snapshotTakenAt: takenAt,
      createdBy: input.createdBy ?? "teacher",
    },
  });

  return mapSavedViewDto(created);
}

export async function listSavedReportViews(reportKind?: SavedReportKind): Promise<SavedReportViewDto[]> {
  const kind = reportKind ? SavedReportKindSchema.parse(reportKind) : undefined;
  const rows = await prisma.savedReportView.findMany({
    where: kind ? { reportKind: kind } : undefined,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map(mapSavedViewDto);
}

function intersectScope(requested: string[], authorized?: string[]): { values: string[]; empty: boolean } {
  if (!authorized) return { values: requested, empty: false };
  const authSet = new Set(normalizeIdList(authorized));
  if (authSet.size === 0) return { values: [], empty: true };
  if (requested.length === 0) return { values: Array.from(authSet), empty: false };
  const intersection = requested.filter((id) => authSet.has(id));
  return { values: intersection, empty: intersection.length === 0 };
}

function narrowFrozenSnapshot(
  frozen: AnyStampedReport,
  authStudents?: Set<string>,
  authClasses?: Set<string>,
): { report: AnyStampedReport; restricted: boolean } {
  if (!authStudents && !authClasses) return { report: frozen, restricted: false };
  const allowStudent = (id: string) => !authStudents || authStudents.has(id);
  const allowClass = (id: string | null) => !authClasses || (id !== null && authClasses.has(id));

  if (frozen.reportKind === "student_longitudinal") {
    const filtered = frozen.students.filter((s) => allowStudent(s.studentId) && allowClass(s.classId));
    if (frozen.students.length > 0 && filtered.length === 0) {
      throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
    }
    const restricted = filtered.length !== frozen.students.length;
    if (!restricted) return { report: frozen, restricted: false };
    const summary = {
      studentCount: filtered.length,
      recordCount: filtered.reduce((sum, s) => sum + s.points.length, 0),
      submittedCount: filtered.reduce((sum, s) => sum + s.submittedCount, 0),
      assignedCount: filtered.reduce((sum, s) => sum + s.assignedCount, 0),
      independentCorrectCount: filtered.reduce((sum, s) => sum + s.independentCorrectCount, 0),
      independentCorrectRateBySubmitted: makeRate(
        filtered.reduce((sum, s) => sum + s.independentCorrectCount, 0),
        filtered.reduce((sum, s) => sum + s.submittedCount, 0),
      ),
      independentCorrectRateByAssigned: makeRate(
        filtered.reduce((sum, s) => sum + s.independentCorrectCount, 0),
        filtered.reduce((sum, s) => sum + s.assignedCount, 0),
      ),
    };
    const fp = computeCanonicalFingerprint({
      reportKind: frozen.reportKind,
      filters: frozen.filters,
      students: filtered,
      summary,
    });
    return {
      restricted: true,
      report: {
        ...frozen,
        students: filtered,
        summary,
        dataFingerprint: fp,
        stamp: {
          ...frozen.stamp,
          sampleSize: {
            students: filtered.length,
            questions: new Set(filtered.flatMap((s) => s.points.map((p) => p.questionId))).size,
            records: summary.recordCount,
          },
          dataFingerprint: fp,
        },
      },
    };
  }

  if (frozen.reportKind === "observation_coverage") {
    const filtered = frozen.students.filter((s) => allowStudent(s.studentId) && allowClass(s.classId));
    if (frozen.students.length > 0 && filtered.length === 0) {
      throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
    }
    const restricted = filtered.length !== frozen.students.length;
    if (!restricted) return { report: frozen, restricted: false };
    const observedStudentCount = filtered.filter((s) => s.isObserved).length;
    const totalStudents = filtered.length;
    const unobservedStudents = filtered
      .filter((s) => !s.isObserved)
      .map((s) => ({
        studentId: s.studentId,
        studentName: s.studentName,
        studentCode: s.studentCode,
        classId: s.classId,
        className: s.className,
      }));
    const fp = computeCanonicalFingerprint({
      reportKind: frozen.reportKind,
      filters: frozen.filters,
      students: filtered,
      observedStudentCount,
      totalStudents,
    });
    return {
      restricted: true,
      report: {
        ...frozen,
        students: filtered,
        observedStudentCount,
        unobservedStudentCount: unobservedStudents.length,
        totalStudents,
        coverageRate: makeRate(observedStudentCount, totalStudents),
        unobservedStudents,
        dataFingerprint: fp,
        stamp: {
          ...frozen.stamp,
          sampleSize: {
            students: totalStudents,
            questions: 0,
            records: filtered.reduce((sum, s) => sum + s.totalTouchCount, 0),
          },
          dataFingerprint: fp,
        },
      },
    };
  }

  if (frozen.reportKind === "question_matrix") {
    const filteredRows = frozen.rows.filter((r) => allowStudent(r.studentId) && allowClass(r.classId));
    if (frozen.rows.length > 0 && filteredRows.length === 0) {
      throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
    }
    const restricted = filteredRows.length !== frozen.rows.length;
    if (!restricted) return { report: frozen, restricted: false };
    const summary = computeMatrixSummary(filteredRows, frozen.columns.map((c) => c.questionId));
    const fp = computeCanonicalFingerprint({
      reportKind: "question_matrix",
      filters: frozen.filters,
      columns: frozen.columns,
      rows: filteredRows,
      summary,
    });
    return {
      restricted: true,
      report: {
        ...frozen,
        rows: filteredRows,
        summary,
        dataFingerprint: fp,
        stamp: { ...frozen.stamp, dataFingerprint: fp },
      },
    };
  }

  if (frozen.reportKind === "class_capability_comparison") {
    const filteredClasses = frozen.classes.filter((c) => allowClass(c.classId));
    if (frozen.classes.length > 0 && filteredClasses.length === 0) {
      throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
    }
    const restricted = filteredClasses.length !== frozen.classes.length;
    return {
      restricted,
      report: restricted ? { ...frozen, classes: filteredClasses } : frozen,
    };
  }

  if (frozen.reportKind === "question_usage_history" && authStudents) {
    const hadAnySeen = frozen.questions.some((q) => q.seenStudents.length > 0);
    const narrowedQuestions = frozen.questions.map((q) => {
      const seenStudents = q.seenStudents.filter((s) => allowStudent(s.studentId));
      return {
        ...q,
        seenStudents,
        responseStudentCount: seenStudents.length,
      };
    });
    const hasRemainingSeen = narrowedQuestions.some((q) => q.seenStudents.length > 0);
    if (hadAnySeen && !hasRemainingSeen) {
      throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
    }
    const restricted = narrowedQuestions.some((q, idx) => q.responseStudentCount !== frozen.questions[idx]!.responseStudentCount);
    return {
      restricted,
      report: restricted ? { ...frozen, questions: narrowedQuestions } : frozen,
    };
  }

  return { report: frozen, restricted: false };
}

function buildViewChangeSummary(original: AnyStampedReport, current: AnyStampedReport, changed: boolean): string[] {
  if (!changed) return [];
  const diffs: string[] = [];
  if (original.stamp.sampleSize.records !== current.stamp.sampleSize.records) {
    diffs.push(`样本记录数变化: ${original.stamp.sampleSize.records} -> ${current.stamp.sampleSize.records}`);
  }
  if (original.stamp.sampleSize.students !== current.stamp.sampleSize.students) {
    diffs.push(`涉及学生数变化: ${original.stamp.sampleSize.students} -> ${current.stamp.sampleSize.students}`);
  }
  if (original.stamp.missingSummary.missingCount !== current.stamp.missingSummary.missingCount) {
    diffs.push(`未交/缺口数变化: ${original.stamp.missingSummary.missingCount} -> ${current.stamp.missingSummary.missingCount}`);
  }
  if (diffs.length === 0) {
    diffs.push("底层数据指纹已变化，实时结果与快照存在差异");
  }
  return diffs;
}

export async function resolveSavedReportView(
  viewId: string,
  authorization?: {
    authorizedStudentIds?: string[];
    authorizedClassIds?: string[];
  },
): Promise<SavedReportViewResolution> {
  const row = await prisma.savedReportView.findUnique({ where: { id: viewId.trim() } });
  if (!row) {
    throw new ServiceError(`收藏视图不存在: ${viewId}`, 404);
  }
  const view = mapSavedViewDto(row);

  const studentScope = intersectScope(view.filters.studentIds, authorization?.authorizedStudentIds);
  const classScope = intersectScope(view.filters.classIds, authorization?.authorizedClassIds);
  if (studentScope.empty || classScope.empty) {
    throw new ServiceError("无权访问该收藏视图范围内的学生数据", 403);
  }

  const effectiveFilters: NormalizedFixedReportFilters = {
    ...view.filters,
    studentIds: studentScope.values,
    classIds: classScope.values,
  };
  const scopeNarrowed = Boolean(authorization?.authorizedStudentIds || authorization?.authorizedClassIds);

  if (view.viewMode === "live") {
    const currentReport = await runFixedReportByKind(view.reportKind, effectiveFilters);
    return {
      view,
      mode: "live",
      report: currentReport,
      originalFingerprint: view.dataFingerprint,
      currentFingerprint: currentReport.dataFingerprint,
      dataChangedSinceSnapshot: false,
      changeSummary: [],
      restrictedByAuthorization: scopeNarrowed,
    };
  }

  if (!row.frozenSnapshotJson) {
    throw new ServiceError(`快照视图缺少冻结数据: ${view.id}`, 409);
  }
  const parsedFrozen = safeParseJson<AnyStampedReport | null>(row.frozenSnapshotJson, null);
  if (!parsedFrozen) {
    throw new ServiceError(`快照视图数据损坏: ${view.id}`, 409);
  }

  const authStudentsSet = authorization?.authorizedStudentIds
    ? new Set(normalizeIdList(authorization.authorizedStudentIds))
    : undefined;
  const authClassesSet = authorization?.authorizedClassIds
    ? new Set(normalizeIdList(authorization.authorizedClassIds))
    : undefined;

  const narrowed = narrowFrozenSnapshot(parsedFrozen, authStudentsSet, authClassesSet);
  const currentReport = await runFixedReportByKind(view.reportKind, effectiveFilters);
  const originalFingerprint = narrowed.report.dataFingerprint;
  const currentFingerprint = currentReport.dataFingerprint;
  const dataChangedSinceSnapshot = currentFingerprint !== originalFingerprint;

  return {
    view,
    mode: "snapshot",
    report: narrowed.report,
    originalFingerprint,
    currentFingerprint,
    dataChangedSinceSnapshot,
    changeSummary: buildViewChangeSummary(narrowed.report, currentReport, dataChangedSinceSnapshot),
    restrictedByAuthorization: narrowed.restricted || scopeNarrowed,
  };
}

export async function deleteSavedReportView(viewId: string): Promise<{ deleted: true; id: string }> {
  const existing = await prisma.savedReportView.findUnique({
    where: { id: viewId.trim() },
    select: { id: true },
  });
  if (!existing) {
    throw new ServiceError(`收藏视图不存在: ${viewId}`, 404);
  }
  await prisma.savedReportView.delete({ where: { id: existing.id } });
  return { deleted: true, id: existing.id };
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function extractReportTable(report: AnyStampedReport): { headers: string[]; rows: Array<Array<string | number>> } {
  switch (report.reportKind) {
    case "question_matrix": {
      const headers = ["学生", "学号", "班级", "课次", ...report.columns.map((c) => c.appearancesSummary[0]?.questionNo ?? c.questionId)];
      const rows = report.rows.map((r) => [
        r.studentName,
        r.studentCode,
        r.className ?? "未分班",
        r.sessionCode ?? "无课次",
        ...report.columns.map((c) => {
          const cell = r.cells[c.questionId];
          if (!cell) return "-";
          if (cell.submissionStatus === "not_collected") return "未采集";
          if (cell.submissionStatus === "submitted" && cell.outcome === "ungraded") return "未评分";
          return cell.classification;
        }),
      ]);
      return { headers, rows };
    }
    case "student_longitudinal": {
      const headers = ["学生", "学号", "班级", "已布置", "已交", "独立答对", "提示后答对", "提示仍错", "独立答错", "未交", "未评分", "未知独立性", "按已交独立答对率", "按已布置独立答对率"];
      const rows = report.students.map((s) => [
        s.studentName,
        s.studentCode,
        s.className ?? "未分班",
        s.assignedCount,
        s.submittedCount,
        s.independentCorrectCount,
        s.promptedCorrectCount,
        s.promptedWrongCount,
        s.independentWrongCount,
        s.missingCount,
        s.ungradedCount,
        s.unknownAssistCount,
        s.independentCorrectRateBySubmitted.display,
        s.independentCorrectRateByAssigned.display,
      ]);
      return { headers, rows };
    }
    case "class_capability_comparison": {
      const headers = ["班级", "学生数", "题数", "已交", "已布置", "独立答对", "提示后答对", "未交", "按已交独立答对率", "按已布置独立答对率", "可比性说明"];
      const rows = report.classes.map((c) => [
        c.className,
        c.studentCount,
        c.questionCount,
        c.submittedCount,
        c.assignedCount,
        c.independentCorrectCount,
        c.promptedCorrectCount,
        c.missingCount,
        c.independentCorrectRateBySubmitted.display,
        c.independentCorrectRateByAssigned.display,
        report.comparabilityNotice,
      ]);
      return { headers, rows };
    }
    case "observation_coverage": {
      const headers = ["学生", "学号", "班级", "沟通观察数", "课堂事件数", "元素卡数", "总记录数", "已覆盖", "最近观察时间"];
      const rows = report.students.map((s) => [
        s.studentName,
        s.studentCode,
        s.className ?? "未分班",
        s.observationCount,
        s.classroomEventCount,
        s.cardEventCount,
        s.totalTouchCount,
        s.isObserved ? "是" : "否",
        s.lastObservedAt ?? "",
      ]);
      return { headers, rows };
    }
    case "question_usage_history": {
      const headers = ["题目ID", "题干摘要", "使用史状态", "实际使用次数", "备选清单数(非实际使用)", "已交作答学生数"];
      const rows = report.questions.map((q) => [
        q.questionId,
        (q.stemText ?? "").slice(0, 60),
        q.usageHistoryLabel,
        q.actualUsageCount,
        q.shortlistCount,
        q.responseStudentCount,
      ]);
      return { headers, rows };
    }
  }
}

export async function exportStampedReport(rawInput: ExportStampedReportInput): Promise<{
  format: "csv" | "markdown" | "json";
  filename: string;
  mimeType: string;
  content: string;
  stamp: ReportStampDto;
}> {
  const input = ExportStampedReportInputSchema.parse(rawInput);

  let report: AnyStampedReport;
  if (input.viewId) {
    const resolved = await resolveSavedReportView(input.viewId);
    if (resolved.view.reportKind !== input.reportKind) {
      throw new ServiceError("导出报表类型与所选收藏视图类型不一致", 400);
    }
    report = resolved.report;
  } else {
    report = await runFixedReportByKind(input.reportKind, input.filters);
  }

  const stamp = report.stamp;
  const datePart = stamp.generatedAt.slice(0, 10);
  const baseName = `${stamp.reportKind}-${datePart}`;

  if (input.format === "json") {
    return {
      format: "json",
      filename: `${baseName}.json`,
      mimeType: "application/json; charset=utf-8",
      content: JSON.stringify({ stamp, report }, null, 2),
      stamp,
    };
  }

  const table = extractReportTable(report);
  const missingText = `missingCount=${stamp.missingSummary.missingCount}, ungradedCount=${stamp.missingSummary.ungradedCount}, unknownPromptCount=${stamp.missingSummary.unknownPromptCount}, notCollectedCount=${stamp.missingSummary.notCollectedCount}`;
  const sampleText = `students=${stamp.sampleSize.students}, questions=${stamp.sampleSize.questions}, records=${stamp.sampleSize.records}`;

  if (input.format === "markdown") {
    const headerRow = `| ${table.headers.join(" | ")} |`;
    const sepRow = `| ${table.headers.map(() => "---").join(" | ")} |`;
    const bodyRows = table.rows.map((r) => `| ${r.map((cell) => String(cell).replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`);
    const lines = [
      `# ${stamp.title}`,
      "",
      "## 统计口径与数据印章 (Statistical Stamp)",
      `- reportKind: \`${stamp.reportKind}\``,
      `- scopeDescription: ${stamp.scopeDescription}`,
      `- timeRange: ${stamp.timeRange.dateFrom ?? "不限"} ~ ${stamp.timeRange.dateTo ?? "不限"}`,
      `- sampleSize: ${sampleText}`,
      `- denominatorMode: \`${stamp.denominatorMode}\``,
      `- denominatorFormula: ${stamp.denominatorFormula}`,
      `- missingSummary: ${missingText}`,
      `- dataFingerprint: \`${stamp.dataFingerprint}\``,
      `- viewMode: \`${stamp.viewMode}\``,
      `- snapshotTakenAt: ${stamp.snapshotTakenAt ?? "无（实时视图）"}`,
      `- generatedAt: ${stamp.generatedAt}`,
      "",
      "## 报表明细",
      headerRow,
      sepRow,
      ...bodyRows,
    ];
    return {
      format: "markdown",
      filename: `${baseName}.md`,
      mimeType: "text/markdown; charset=utf-8",
      content: lines.join("\n"),
      stamp,
    };
  }

  const stampHeaderLines = [
    `# title: ${stamp.title}`,
    `# reportKind: ${stamp.reportKind}`,
    `# scopeDescription: ${stamp.scopeDescription}`,
    `# timeRange: ${stamp.timeRange.dateFrom ?? ""}..${stamp.timeRange.dateTo ?? ""}`,
    `# sampleSize: ${sampleText}`,
    `# denominatorMode: ${stamp.denominatorMode}`,
    `# denominatorFormula: ${stamp.denominatorFormula}`,
    `# missingSummary: ${missingText}`,
    `# dataFingerprint: ${stamp.dataFingerprint}`,
    `# viewMode: ${stamp.viewMode}`,
    `# snapshotTakenAt: ${stamp.snapshotTakenAt ?? ""}`,
    `# generatedAt: ${stamp.generatedAt}`,
  ];
  const csvRows = [
    table.headers.map(escapeCsvCell).join(","),
    ...table.rows.map((r) => r.map(escapeCsvCell).join(",")),
  ];
  return {
    format: "csv",
    filename: `${baseName}.csv`,
    mimeType: "text/csv; charset=utf-8",
    content: `${stampHeaderLines.join("\n")}\n${csvRows.join("\n")}`,
    stamp,
  };
}
