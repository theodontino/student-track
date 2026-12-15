"use client";

import { displayDimensionScore, type DimensionEntry, type ReportDefinition } from "@/lib/b4-ui/catalog";

const STATUS_LABELS: Record<DimensionEntry["status"], string> = {
  published: "有效",
  unknown: "未知",
  provisional: "暂定",
  stale: "过期",
  not_started: "未开始",
};

export type PopEventItem = {
  id: string;
  title: string;
  occurredLabel: string;
  dimensionLabel: string;
  sourceType: string;
};

export type StudentPopOverviewProps = {
  student: {
    id: string;
    name: string;
    mainClassLabel: string;
    schoolLabel?: string;
  };
  dimensions: readonly DimensionEntry[];
  elementPoints: {
    availableBalance: number | null;
    cumulativeEarned: number | null;
    historicalCleared: number | null;
  };
  credit: {
    current: number | null;
    overdueDebt: number | null;
    onTimeRate: number | null;
  };
  events: readonly PopEventItem[];
  asOf?: number;
  ruleVersion?: string;
  onSelectDimension?: (dimensionKey: string) => void;
  onOpenElementLedger?: () => void;
  onOpenCreditLedger?: () => void;
};

export function buildPopReportDefinition({
  student,
  dimensions,
  elementPoints,
  credit,
  asOf,
  ruleVersion,
}: Pick<
  StudentPopOverviewProps,
  "student" | "dimensions" | "elementPoints" | "credit" | "asOf" | "ruleVersion"
>): ReportDefinition {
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
        hint: `累计 ${elementPoints.cumulativeEarned ?? "未知"} · 已清算 ${elementPoints.historicalCleared ?? "未知"}`,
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

function DimensionSection({
  title,
  items,
  onSelectDimension,
}: {
  title: string;
  items: readonly DimensionEntry[];
  onSelectDimension?: (dimensionKey: string) => void;
}) {
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase opacity-75">{title}</h4>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {items.map((dim) => (
          <button
            key={dim.key}
            type="button"
            data-dimension-key={dim.key}
            disabled={!onSelectDimension}
            onClick={() => onSelectDimension?.(dim.key)}
            className="rounded border border-[var(--color-border)] p-3 text-left"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{dim.label}</span>
              <span className="rounded border px-1.5 py-0.5 text-xs">{STATUS_LABELS[dim.status]}</span>
            </div>
            <div className="mt-1 text-lg font-semibold">
              {displayDimensionScore(dim)}
            </div>
            <div className="text-xs opacity-80">证据 {dim.evidenceCount} 条</div>
            {dim.decayRecovery && (
              <p className="mt-1 text-xs">时间衰减自然恢复（非实际学习进步）</p>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

export function StudentPopOverview({
  student,
  dimensions,
  elementPoints,
  credit,
  events,
  onSelectDimension,
  onOpenElementLedger,
  onOpenCreditLedger,
}: StudentPopOverviewProps) {
  const upper = dimensions.filter((d) => d.group === "upper");
  const lower = dimensions.filter((d) => d.group === "lower");

  return (
    <section aria-label={`${student.name} POP 总览`} className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3 rounded border border-[var(--color-border)] p-3">
        <div>
          <h3 className="text-base font-semibold">{student.name}</h3>
          <p className="text-xs opacity-80">
            主班：{student.mainClassLabel}
            {student.schoolLabel ? ` · 校内：${student.schoolLabel}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap gap-2" aria-label="独立资源账本">
          <button
            type="button"
            data-resource-kind="element_points"
            disabled={!onOpenElementLedger}
            onClick={() => onOpenElementLedger?.()}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 text-left text-xs"
          >
            <div className="font-medium">元素分余额：{elementPoints.availableBalance ?? "未知"}</div>
            <div className="opacity-75">
              累计 {elementPoints.cumulativeEarned ?? "未知"} · 已清算 {elementPoints.historicalCleared ?? "未知"}
            </div>
          </button>
          <button
            type="button"
            data-resource-kind="credit"
            disabled={!onOpenCreditLedger}
            onClick={() => onOpenCreditLedger?.()}
            className="rounded border border-[var(--color-border)] px-3 py-1.5 text-left text-xs"
          >
            <div className="font-medium">有效 Credit：{credit.current === null ? "未知" : credit.current.toFixed(1)}</div>
            <div className="opacity-75">
              逾期债务 {credit.overdueDebt ?? "未知"} · 按期率{" "}
              {credit.onTimeRate === null ? "未知" : `${Math.round(credit.onTimeRate * 100)}%`}
            </div>
          </button>
        </div>
      </header>

      <div className="space-y-3" data-testid="pop-six-dimensions">
        <DimensionSection title="上三维（行为与投入）" items={upper} onSelectDimension={onSelectDimension} />
        <DimensionSection title="下三维（表现与关系）" items={lower} onSelectDimension={onSelectDimension} />
      </div>

      <section aria-label="近期证据事件" className="space-y-2 rounded border border-[var(--color-border)] p-3">
        <h4 className="text-xs font-semibold">近期证据事件</h4>
        {events.length === 0 ? (
          <p className="text-xs opacity-75">暂无记录事件</p>
        ) : (
          <ul className="space-y-1 text-xs">
            {events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap justify-between gap-2 border-b pb-1">
                <span>
                  {ev.title}（{ev.dimensionLabel} · {ev.sourceType}）
                </span>
                <span className="opacity-75">{ev.occurredLabel}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
