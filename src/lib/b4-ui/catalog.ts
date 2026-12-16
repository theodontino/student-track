import { z } from "zod";
import { dimensions } from "@/config/evaluation";
import type { ContentGapCode, SemanticBlock } from "@/lib/question-bank/semantic-ir";

export const REPORT_LAYOUT_SIZES = ["1x1", "2x1", "1x2", "2x2"] as const;
export const UI_DENSITIES = ["chat", "dashboard", "outliner"] as const;
export const GENERATION_PREFERENCES = ["minimal", "auto", "rich"] as const;

export type ReportLayoutSize = (typeof REPORT_LAYOUT_SIZES)[number];
export type UiDensity = (typeof UI_DENSITIES)[number];
export type GenerationPreference = (typeof GENERATION_PREFERENCES)[number];

const nonEmpty = z.string().trim().min(1);
const instant = z.int().nonnegative().max(8_640_000_000_000_000);
const paramValue = z.union([z.string(), z.number().finite(), z.boolean(), z.null(), z.array(z.string())]);

export const queryRefSchema = z.strictObject({
  queryId: nonEmpty,
  params: z.record(nonEmpty, paramValue),
  asOf: instant,
  ruleVersion: nonEmpty,
});

export const actionRefSchema = z.strictObject({
  actionId: z.enum(["open_drilldown", "copy_agent_task", "open_lesson_prep", "open_student_pop"]),
  label: nonEmpty,
  targetId: nonEmpty,
  requiresTeacherConfirm: z.boolean(),
});

export const aiAnalysisSchema = z.strictObject({
  text: nonEmpty,
  dataFingerprint: nonEmpty,
  asOf: instant,
  ruleVersion: nonEmpty,
});

const contentGapValues = [
  "unresolved_formula",
  "missing_diagram_asset",
  "unverified_critical_diagram",
  "unreadable_diagram",
  "missing_display_derivative",
  "stale_version_check",
  "prerequisite_check_conflict",
] as const satisfies readonly ContentGapCode[];

const semanticTextBlockSchema = z.strictObject({
  kind: z.literal("text"),
  sourcePart: z.enum(["shared_stem", "stem", "options", "answer", "analysis"]),
  text: z.string(),
});

const semanticTableBlockSchema = z.strictObject({
  kind: z.literal("table"),
  sourcePart: z.enum(["shared_stem", "stem", "analysis"]),
  headers: z.array(z.string()),
  rows: z.array(z.array(z.string())),
  markdown: z.string(),
});

const semanticImageRefBlockSchema = z.strictObject({
  kind: z.literal("image_ref"),
  assetId: nonEmpty,
  mimeType: nonEmpty,
  assetKind: nonEmpty,
  role: z.enum(["diagram", "original"]),
  displayDerivativeAssetId: nonEmpty.nullable(),
  displayDerivativeStatus: z.enum(["ready", "not_needed", "missing"]),
  semanticDescription: z.string().nullable(),
  semanticVerificationStatus: z.enum(["unverified", "ai_verified", "teacher_verified", "unreadable"]),
  missingInfo: z.array(z.string()),
});

const semanticBlockSchema: z.ZodType<SemanticBlock> = z.discriminatedUnion("kind", [
  semanticTextBlockSchema,
  semanticTableBlockSchema,
  semanticImageRefBlockSchema,
]);

export const dimensionEntrySchema = z.strictObject({
  key: z.enum(dimensions),
  label: nonEmpty,
  group: z.enum(["upper", "lower"]),
  score: z.number().finite().nonnegative().lt(100).nullable(),
  status: z.enum(["published", "unknown", "provisional", "stale", "not_started"]),
  evidenceCount: z.int().nonnegative(),
  decayRecovery: z.boolean().optional(),
  explanation: z.string().optional(),
}).superRefine((entry, ctx) => {
  const upper = ["initiative", "ability", "compliance"].includes(entry.key);
  const accumulation = ["initiative", "compliance", "internal"].includes(entry.key);
  if (entry.group !== (upper ? "upper" : "lower"))
    ctx.addIssue({ code: "custom", message: "Dimension group does not match key" });
  if (entry.status === "not_started") {
    if (!accumulation || entry.score !== 0 || entry.evidenceCount !== 0)
      ctx.addIssue({ code: "custom", message: "Only unstarted accumulation can have initial zero" });
  } else if (entry.score === 0 || (entry.status === "published" && entry.score === null) ||
      (entry.status === "unknown" && entry.score !== null)) {
    ctx.addIssue({ code: "custom", message: "Dimension score does not match status" });
  }
});

export function displayDimensionScore(entry: z.output<typeof dimensionEntrySchema>): string {
  if (entry.status === "unknown" || entry.score === null) return "未知";
  if (entry.score > 0 && entry.score < 0.05) return "<0.1";
  return entry.score.toFixed(1);
}

export const catalogComponentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("metric_card"),
    label: nonEmpty,
    value: z.union([z.string(), z.number().finite(), z.null()]),
    status: z.enum(["ok", "unknown", "stale", "provisional", "not_started"]),
    unit: nonEmpty.optional(),
    hint: z.string().optional(),
    drilldownId: nonEmpty.optional(),
  }),
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("progress_bar"),
    label: nonEmpty,
    current: z.int().nonnegative(),
    total: z.int().positive().nullable(),
    stageLabel: nonEmpty.optional(),
  }).refine((p) => p.total === null || p.current <= p.total, "Progress exceeds total"),
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("trend_sparkline"),
    title: nonEmpty,
    points: z.array(z.strictObject({ label: nonEmpty, value: z.number().finite() })).min(1),
  }),
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("data_table"),
    title: nonEmpty,
    columns: z.array(z.strictObject({ key: nonEmpty, label: nonEmpty, sortable: z.boolean().optional() })).min(1),
    rows: z.array(z.record(nonEmpty, z.union([z.string(), z.number().finite(), z.null()]))),
    searchable: z.boolean().optional(),
  }),
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("question_content"),
    title: nonEmpty.optional(),
    ir: z.strictObject({
      blocks: z.array(semanticBlockSchema),
      contentGaps: z.array(z.enum(contentGapValues)),
    }),
  }),
  z.strictObject({
    id: nonEmpty,
    kind: z.literal("dimension_grid"),
    dimensions: z.array(dimensionEntrySchema).min(1).refine((rows) => new Set(rows.map((r) => r.key)).size === rows.length, "Duplicate dimension"),
  }),
]);

export const reportDefinitionSchema = z.strictObject({
  id: nonEmpty,
  schemaVersion: z.literal("1.0"),
  catalogVersion: z.literal("st-b4-v1"),
  mode: z.enum(["live", "snapshot"]),
  title: nonEmpty,
  layoutSize: z.enum(REPORT_LAYOUT_SIZES),
  generationPreference: z.enum(GENERATION_PREFERENCES).default("auto"),
  queryRef: queryRefSchema,
  actionRefs: z.array(actionRefSchema),
  components: z.array(catalogComponentSchema).min(1),
  aiAnalysis: aiAnalysisSchema.optional(),
});

export type ActionRef = z.output<typeof actionRefSchema>;
export type AiAnalysis = z.output<typeof aiAnalysisSchema>;
export type CatalogComponent = z.output<typeof catalogComponentSchema>;
export type DimensionEntry = z.output<typeof dimensionEntrySchema>;
export type ReportDefinition = z.output<typeof reportDefinitionSchema>;

export function parseReportDefinition(
  raw: unknown,
): { ok: true; value: ReportDefinition } | { ok: false; error: string } {
  const parsed = reportDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Unsupported report definition",
    };
  }
  return { ok: true, value: parsed.data };
}

export function isAiAnalysisStale(
  aiAnalysis: AiAnalysis,
  current: { dataFingerprint: string; asOf: number; ruleVersion: string },
): boolean {
  return (
    aiAnalysis.dataFingerprint !== current.dataFingerprint ||
    aiAnalysis.asOf !== current.asOf ||
    aiAnalysis.ruleVersion !== current.ruleVersion
  );
}

export type TableRow = Record<string, string | number | null>;

export function filterAndSortTableRows(
  rows: readonly TableRow[],
  search: string,
  sortKey: string | null,
  sortDir: "asc" | "desc" = "asc",
): TableRow[] {
  const needle = search.trim().toLowerCase();
  const filtered = needle
    ? rows.filter((row) =>
        Object.values(row).some((val) => val !== null && String(val).toLowerCase().includes(needle)),
      )
    : [...rows];

  if (!sortKey) return filtered;
  const factor = sortDir === "desc" ? -1 : 1;
  return filtered.sort((a, b) => {
    const va = a[sortKey] ?? null;
    const vb = b[sortKey] ?? null;
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * factor;
    return String(va).localeCompare(String(vb), "zh-Hans-CN") * factor;
  });
}

export type PopSummaryInput = {
  student: { id: string; name: string };
  dimensions: readonly DimensionEntry[];
  elementPoints: {
    availableBalance: number | null;
    cumulativeEarned: number | null;
    historicalCleared: number | null;
    legacyNet?: number;
  };
  credit: {
    current: number | null;
    overdueDebt: number | null;
    onTimeRate: number | null;
  };
  asOf?: number;
  ruleVersion?: string;
};

export function buildPopReportDefinition({
  student,
  dimensions,
  elementPoints,
  credit,
  asOf,
  ruleVersion,
}: PopSummaryInput): ReportDefinition {
  if (asOf === undefined || !ruleVersion) throw new Error("POP report requires explicit asOf and ruleVersion");
  return {
    id: `pop-${student.id}`,
    schemaVersion: "1.0",
    catalogVersion: "st-b4-v1",
    mode: "live",
    title: `${student.name} · POP 概览`,
    layoutSize: "2x2",
    generationPreference: "auto",
    queryRef: {
      queryId: "pop.student.overview",
      params: { studentId: student.id },
      asOf,
      ruleVersion,
    },
    actionRefs: [
      {
        actionId: "open_student_pop",
        label: "查看学生完整档案",
        targetId: student.id,
        requiresTeacherConfirm: false,
      },
    ],
    components: [
      {
        id: `pop-el-${student.id}`,
        kind: "metric_card",
        label: "元素分可用余额",
        value: elementPoints.availableBalance,
        status: elementPoints.availableBalance === null ? "unknown" : "ok",
        hint: elementPoints.legacyNet !== undefined ? `旧奖励流水净额 ${elementPoints.legacyNet}（新账本未接入）` : `累计 ${elementPoints.cumulativeEarned ?? "未知"} · 已清算 ${elementPoints.historicalCleared ?? "未知"}`,
      },
      {
        id: `pop-cr-${student.id}`,
        kind: "metric_card",
        label: "当前有效 Credit",
        value: credit.current === null ? null : Number(credit.current.toFixed(1)),
        status: credit.current === null ? "unknown" : "ok",
        hint: `逾期债务 ${credit.overdueDebt ?? "未知"}`,
      },
      {
        id: `pop-dims-${student.id}`,
        kind: "dimension_grid",
        dimensions: [...dimensions],
      },
    ],
  };
}

export const FORMAL_DIMENSION_META: Record<DimensionEntry["key"], { label: string; group: "upper" | "lower" }> = {
  initiative: { label: "主动性", group: "upper" },
  ability: { label: "学习能力", group: "upper" },
  compliance: { label: "依从性", group: "upper" },
  external: { label: "外部表现", group: "lower" },
  internal: { label: "内部表现", group: "lower" },
  relationship: { label: "客户关系", group: "lower" },
};

export const DIMENSION_STATUS_LABELS: Record<DimensionEntry["status"], string> = {
  published: "有效",
  unknown: "未知",
  provisional: "暂定",
  stale: "过期",
  not_started: "未开始",
};
