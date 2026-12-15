import { z } from "zod";
import { dimensions } from "@/config/evaluation";
import type { StudentPopOverviewProps } from "@/features/b4-ui/StudentPopOverview";
import { buildPopReportDefinition, type ActionRef, type ReportDefinition } from "@/lib/b4-ui/catalog";
import { ServiceError } from "@/services/service-error";
import { queryEffectiveStudentDimensions } from "@/services/evaluation/formal-assessment-service";
import {
  queryStudentCreditSummary,
  queryStudentElementPointsSummary,
} from "@/services/evaluation/formal-ledger-service";

type Dimension = (typeof dimensions)[number];
import { prisma } from "@/lib/prisma";
import { buildQuestionSemanticIR, type SemanticAssetInfo } from "@/lib/question-bank/semantic-ir";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";
import { queryEvidenceEpisodes } from "@/services/evidence/episodes";
import { validEvidenceDay } from "@/services/evidence/time";
import { METRIC_REGISTRY, queryMetric, type MetricId } from "@/services/evidence/metrics";
import { getQuestionDetail } from "@/services/question-capture-service";
import { resolveReportSelectionSnapshot } from "@/services/question-matrix-service";

const nonEmpty = z.string().trim().min(1);
const dayString = z.string().refine(validEvidenceDay, "Invalid calendar day");
const instant = z.int().nonnegative().max(8_640_000_000_000_000);

export const REGISTERED_UI_ACTIONS: Record<ActionRef["actionId"], { requiresTeacherConfirm: boolean }> = {
  open_drilldown: { requiresTeacherConfirm: false },
  copy_agent_task: { requiresTeacherConfirm: false },
  open_lesson_prep: { requiresTeacherConfirm: true },
  open_student_pop: { requiresTeacherConfirm: false },
};

export function makeTrustedActionRef(
  actionId: ActionRef["actionId"],
  label: string,
  targetId: string,
): ActionRef {
  return {
    actionId,
    label,
    targetId,
    requiresTeacherConfirm: REGISTERED_UI_ACTIONS[actionId].requiresTeacherConfirm,
  };
}

export const b4ReportQueryInputSchema = z.discriminatedUnion("queryId", [
  z.strictObject({
    queryId: z.literal("b4.metrics.overview"),
    params: z.strictObject({
      semesterId: nonEmpty,
      classIds: z.array(nonEmpty).min(1),
      studentIds: z.array(nonEmpty).optional(),
      asOf: instant.optional(),
    }),
  }),
  z.strictObject({
    queryId: z.literal("b4.pop.student_live"),
    params: z.strictObject({
      semesterId: nonEmpty,
      classId: nonEmpty,
      studentId: nonEmpty,
      from: dayString,
      through: dayString,
      asOf: instant.optional(),
    }),
  }),
  z.strictObject({
    queryId: z.literal("b4.question_bank.selection_to_lesson"),
    params: z.strictObject({
      selectionSnapshotId: nonEmpty,
      includeAnswer: z.boolean().optional(),
    }),
  }),
]);

export type B4ReportQueryInput = z.output<typeof b4ReportQueryInputSchema>;

/** Server-resolved authorization scope. Never read directly from client request payloads. */
export type B4QueryAuthorization = {
  classIds: string[];
  studentIds: string[];
  observationHistoryStudentIds?: string[];
  allowTeacherAnswers?: boolean;
};

const DIMENSION_META: Record<Dimension, { label: string; group: "upper" | "lower" }> = {
  initiative: { label: "主动性", group: "upper" },
  ability: { label: "学习能力", group: "upper" },
  compliance: { label: "依从性", group: "upper" },
  external: { label: "外部表现", group: "lower" },
  internal: { label: "内部表现", group: "lower" },
  relationship: { label: "客户关系", group: "lower" },
};

const ALL_METRIC_IDS: MetricId[] = [
  "active_students",
  "valid_attempts",
  "independent_correct_rate",
  "observation_coverage",
];

const METRIC_LABELS: Record<MetricId, string> = {
  active_students: "在读人数",
  valid_attempts: "有效作答",
  independent_correct_rate: "独立正确率",
  observation_coverage: "课堂观察覆盖率",
};

export async function resolveLocalTeacherB4Authorization(semesterId?: string): Promise<B4QueryAuthorization> {
  const classes = await prisma.class.findMany({
    where: {
      deletedAt: null,
      semester: { deletedAt: null },
      ...(semesterId ? { semesterId } : {}),
    },
    select: { id: true },
  });
  const classIds = classes.map((c) => c.id);
  if (!classIds.length) {
    return { classIds: [], studentIds: [], observationHistoryStudentIds: [], allowTeacherAnswers: true };
  }
  const enrollments = await prisma.studentClassEnrollment.findMany({
    where: {
      classId: { in: classIds },
      ...(semesterId ? { semesterId } : {}),
    },
    select: { studentId: true },
  });
  const studentIds = [...new Set(enrollments.map((e) => e.studentId))];
  return {
    classIds,
    studentIds,
    observationHistoryStudentIds: studentIds,
    allowTeacherAnswers: true,
  };
}

async function runMetricsOverview(
  params: Extract<B4ReportQueryInput, { queryId: "b4.metrics.overview" }>["params"],
  authorization: B4QueryAuthorization,
) {
  const asOfMs = params.asOf ?? Date.now();
  const metricResults = await Promise.all(
    ALL_METRIC_IDS.map((metricId) =>
      queryMetric(
        {
          metricId,
          scope: {
            semesterId: params.semesterId,
            classIds: params.classIds,
            studentIds: params.studentIds,
          },
          ...(params.asOf !== undefined ? { asOf: new Date(params.asOf).toISOString() } : {}),
        },
        authorization,
      ),
    ),
  );

  const ruleVersion = "b4-metrics-v1";
  const dataFingerprint = canonicalSha256(
    metricResults.map((m) => ({
      id: m.metricId,
      status: m.status,
      value: m.value,
      num: m.numerator,
      den: m.denominator,
      scope: m.scope,
    })),
  );

  const definition: ReportDefinition = {
    id: `metrics-${params.semesterId}`,
    schemaVersion: "1.0",
    catalogVersion: "st-b4-v1",
    mode: "live",
    title: "实时核心教学指标总览",
    layoutSize: "2x1",
    generationPreference: "auto",
    queryRef: {
      queryId: "b4.metrics.overview",
      params: {
        semesterId: params.semesterId,
        classIds: metricResults[0]!.scope.classIds,
        ...(params.studentIds !== undefined && metricResults[0]!.scope.studentIds !== undefined ? { studentIds: metricResults[0]!.scope.studentIds } : {}),
        ...(params.asOf !== undefined ? { asOf: params.asOf } : {}),
      },
      asOf: asOfMs,
      ruleVersion,
    },
    actionRefs: [],
    components: [
      ...metricResults.map((m) => ({
        id: `mc-${m.metricId}`,
        kind: "metric_card" as const,
        label: METRIC_LABELS[m.metricId],
        value:
          m.status === "available" && m.value !== null
            ? m.metricId.includes("rate") || m.metricId.includes("coverage")
              ? `${Math.round(m.value * 100)}%`
              : m.value
            : null,
        status: m.status === "available" ? ("ok" as const) : ("unknown" as const),
        hint: m.denominator !== null ? `${m.numerator ?? "未知"}/${m.denominator} · ${m.capturePath}` : `${m.capturePath} · ${m.explanation}`,
      })),
      {
        id: "tbl-metrics-defs",
        kind: "data_table" as const,
        title: "指标口径与缺失规则",
        searchable: true,
        columns: [
          { key: "label", label: "指标", sortable: true },
          { key: "coverage", label: "实测覆盖", sortable: false },
          { key: "missingPolicy", label: "缺失口径", sortable: false },
        ],
        rows: metricResults.map((m) => ({
          label: METRIC_LABELS[m.metricId],
          coverage: m.coverage,
          missingPolicy: METRIC_REGISTRY[m.metricId].missingPolicy,
        })),
      },
    ],
  };

  return {
    queryId: "b4.metrics.overview" as const,
    definition,
    liveMeta: { dataFingerprint, asOf: asOfMs, ruleVersion },
    metrics: metricResults,
  };
}

async function runPopStudentLive(
  params: Extract<B4ReportQueryInput, { queryId: "b4.pop.student_live" }>["params"],
  authorization: B4QueryAuthorization,
) {
  if (!authorization.classIds.includes(params.classId) || !authorization.studentIds.includes(params.studentId)) {
    throw new ServiceError("无权访问该学生 POP 范围", 403);
  }
  const enrollment = await prisma.studentClassEnrollment.findFirst({
    where: {
      semesterId: params.semesterId,
      classId: params.classId,
      studentId: params.studentId,
      semester: { deletedAt: null },
      class: { deletedAt: null },
    },
    include: {
      student: { select: { id: true, name: true } },
      class: { select: { id: true, code: true, name: true } },
    },
  });
  if (!enrollment) {
    throw new ServiceError("未找到该学生在当前学期班级的有效在籍记录", 404);
  }

  if (params.from > params.through) throw new ServiceError("证据时间范围无效", 400);
  if (params.asOf !== undefined) throw new ServiceError("当前 POP 只支持实时查询，历史属性及账本回放尚未接入", 409);
  const asOfMs = Date.now();
  const asOfDate = new Date(asOfMs);
  const [episodesResult, elementPoints, creditSummary, effectiveDims] = await Promise.all([
    queryEvidenceEpisodes(
      {
        semesterId: params.semesterId,
        classIds: [params.classId],
        studentIds: [params.studentId],
        from: params.from,
        through: params.through,
        asOf: asOfDate,
      },
      authorization,
    ),
    queryStudentElementPointsSummary(prisma, { studentId: params.studentId, asOf: asOfDate }),
    queryStudentCreditSummary(prisma, { studentId: params.studentId, asOf: asOfDate }),
    queryEffectiveStudentDimensions(prisma, {
      studentId: params.studentId,
      scopeKey: "global",
      asOfMs,
    }),
  ]);

  const legacyNet = elementPoints.legacyNet;

  const events = episodesResult.episodes.slice(-20).reverse().map((ep) => {
    const matchedDims = effectiveDims.episodeDimensionMap[ep.canonicalKey];
    const dimensionLabel =
      matchedDims && matchedDims.length > 0
        ? matchedDims.map((d) => DIMENSION_META[d].label).join(" / ")
        : effectiveDims.ruleVersion
          ? "未评定"
          : "待正式评价接入";
    return {
      id: ep.canonicalKey,
      title:
        ep.description ??
        (ep.result ? `作答 (${ep.result.submissionStatus} / ${ep.result.outcome})` : "课堂学习事件"),
      occurredLabel: ep.occurredAt ?? "时间未知",
      dimensionLabel,
      sourceType: ep.kind,
    };
  });

  const ruleVersion = effectiveDims.ruleVersion
    ? `b4-pop-live-${effectiveDims.ruleVersion}`
    : "b4-pop-live-unknown-v1";
  const popProps: StudentPopOverviewProps = {
    student: {
      id: enrollment.student.id,
      name: enrollment.student.name,
      mainClassLabel: enrollment.class.name || enrollment.class.code,
    },
    dimensions: effectiveDims.dimensions,
    elementPoints,
    credit: {
      current: creditSummary.current,
      overdueDebt: creditSummary.overdueDebt,
      onTimeRate: creditSummary.onTimeRate,
    },
    events,
    asOf: asOfMs,
    ruleVersion,
  };

  const definition = buildPopReportDefinition(popProps);
  definition.queryRef = {
    queryId: "b4.pop.student_live",
    params: { semesterId: params.semesterId, classId: params.classId, studentId: params.studentId, from: params.from, through: params.through },
    asOf: asOfMs,
    ruleVersion,
  };
  const dataFingerprint = canonicalSha256({
    studentId: enrollment.student.id,
    legacyNet,
    elementPoints,
    creditSummary,
    events,
    dimensions: effectiveDims.dimensions,
  });

  return {
    queryId: "b4.pop.student_live" as const,
    popProps,
    definition,
    liveMeta: { dataFingerprint, asOf: asOfMs, ruleVersion },
    evidenceStatus: episodesResult.status,
    replayEligible: episodesResult.replayEligible,
  };
}

async function runSelectionToLesson(
  params: Extract<B4ReportQueryInput, { queryId: "b4.question_bank.selection_to_lesson" }>["params"],
  authorization: B4QueryAuthorization,
) {
  const snapshot = await resolveReportSelectionSnapshot(params.selectionSnapshotId, {
    authorizedStudentIds: authorization.studentIds,
    authorizedClassIds: authorization.classIds,
  });

  const allowAnswers = Boolean(authorization.allowTeacherAnswers && params.includeAnswer);
  const previewIds = snapshot.selectedQuestionIds.slice(0, 10);
  const details = (
    await Promise.all(previewIds.map((qId) => getQuestionDetail(qId)))
  ).filter((d): d is NonNullable<typeof d> => Boolean(d));

  if (!authorization.allowTeacherAnswers) {
    // Check the entire selection, not just the ten previewed items.
    const restrictedCount = await prisma.questionSourceAppearance.count({
      where: { questionId: { in: snapshot.selectedQuestionIds }, material: { usageScope: "teacher_only" } },
    });
    const hasRestricted = restrictedCount > 0 || details.some((d) =>
      d.appearances.some((a) => a.usageScope === "teacher_only"),
    );
    if (hasRestricted) {
      throw new ServiceError("选区包含仅教师可见材料，当前范围无权读取", 403);
    }
  }

  const assetIds = [
    ...new Set(
      details.flatMap((d) =>
        d.currentVersion
          ? [d.currentVersion.originalImageAssetId, ...d.currentVersion.diagramAssetIds].filter(
              (id): id is string => Boolean(id),
            )
          : [],
      ),
    ),
  ];

  const assets = assetIds.length
    ? await prisma.questionAsset.findMany({
        where: {
          OR: [
            { id: { in: assetIds } },
            { derivedFromAssetId: { in: assetIds }, assetKind: "display_derivative" },
          ],
        },
        select: {
          id: true,
          assetKind: true,
          mimeType: true,
          width: true,
          height: true,
          derivedFromAssetId: true,
        },
      })
    : [];

  const derivativeByParent = new Map<string, string>();
  for (const a of assets) {
    if (a.assetKind === "display_derivative" && a.derivedFromAssetId) {
      derivativeByParent.set(a.derivedFromAssetId, a.id);
    }
  }

  const assetInfos: SemanticAssetInfo[] = assets
    .filter((a) => assetIds.includes(a.id))
    .map((a) => {
      const derivId = derivativeByParent.get(a.id) ?? null;
      return {
        id: a.id,
        assetKind: a.assetKind,
        mimeType: a.mimeType,
        width: a.width,
        height: a.height,
        derivedFromAssetId: a.derivedFromAssetId,
        displayDerivativeAssetId: derivId,
        displayDerivativeReady: Boolean(derivId),
      };
    });

  const first = details[0];
  const firstIr = first
    ? buildQuestionSemanticIR({
        questionId: first.id,
        currentVersion: first.currentVersion,
        annotations: first.annotations,
        assets: assetInfos,
        includeAnswerAnalysis: allowAnswers,
      })
    : null;

  const previewBlocks = firstIr?.blocks.filter((block) =>
    allowAnswers || block.kind !== "image_ref"
  ) ?? [];
  const withheldImages = (firstIr?.blocks.length ?? 0) - previewBlocks.length;
  const asOfMs = Date.now();
  const ruleVersion = "b4-selection-lesson-v1";
  const dataFingerprint = canonicalSha256({
    selectionId: snapshot.selectionId,
    currentFingerprint: snapshot.currentFingerprint,
    questionVersions: details.map((d) => d.currentVersionId),
    allowAnswers,
  });

  const definition: ReportDefinition = {
    id: `sel-report-${snapshot.selectionId}`,
    schemaVersion: "1.0",
    catalogVersion: "st-b4-v1",
    mode: "live",
    title: `选区带入备课（${snapshot.selectedQuestionIds.length} 题）`,
    layoutSize: "2x2",
    generationPreference: "auto",
    queryRef: {
      queryId: "b4.question_bank.selection_to_lesson",
      params: { selectionSnapshotId: snapshot.selectionId, includeAnswer: allowAnswers },
      asOf: asOfMs,
      ruleVersion,
    },
    actionRefs: [makeTrustedActionRef("open_lesson_prep", "生成备课提案", snapshot.selectionId)],
    components: [
      {
        id: "sel-count",
        kind: "metric_card",
        label: "已选题目 / 学生",
        value: `${snapshot.selectedQuestionIds.length} 题 / ${snapshot.selectedStudentIds.length} 生`,
        status: "ok",
        hint: snapshot.dataChangedSinceSnapshot ? "选区自保存后作答数据已有更新" : "选区快照一致",
      },
      {
        id: "sel-questions-table",
        kind: "data_table",
        title: `选中题目预览（已加载 ${details.length}/${snapshot.selectedQuestionIds.length} 题，最多10题）`,
        searchable: true,
        columns: [
          { key: "questionId", label: "题目 ID", sortable: true },
          { key: "version", label: "当前版本", sortable: true },
          { key: "subject", label: "学科", sortable: true },
        ],
        rows: details.map((d) => ({
          questionId: d.id,
          version: d.currentVersion ? `v${d.currentVersion.versionNumber}` : null,
          subject: d.subject,
        })),
      },
      ...(firstIr
        ? [
            {
              id: `sel-first-ir-${first!.id}`,
              kind: "question_content" as const,
              title: withheldImages ? "代表题面预览（未核实答案隔离的图片已隐藏）" : "代表题面预览",
              ir: { blocks: previewBlocks, contentGaps: firstIr.contentGaps },
            },
          ]
        : []),
    ],
  };

  return {
    queryId: "b4.question_bank.selection_to_lesson" as const,
    snapshotSummary: {
      selectionId: snapshot.selectionId,
      selectedStudentCount: snapshot.selectedStudentIds.length,
      selectedQuestionCount: snapshot.selectedQuestionIds.length,
      previewQuestionCount: details.length,
      omittedQuestionCount: snapshot.selectedQuestionIds.length - details.length,
      dataChangedSinceSnapshot: snapshot.dataChangedSinceSnapshot,
    },
    definition,
    liveMeta: { dataFingerprint, asOf: asOfMs, ruleVersion },
  };
}

export async function runRegisteredB4ReportQuery(rawInput: unknown, authorization: B4QueryAuthorization) {
  const input = b4ReportQueryInputSchema.parse(rawInput);
  switch (input.queryId) {
    case "b4.metrics.overview":
      return runMetricsOverview(input.params, authorization);
    case "b4.pop.student_live":
      return runPopStudentLive(input.params, authorization);
    case "b4.question_bank.selection_to_lesson":
      return runSelectionToLesson(input.params, authorization);
  }
}
