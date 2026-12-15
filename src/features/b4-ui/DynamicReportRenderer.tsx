"use client";

import { useState } from "react";
import { QuestionContent } from "@/features/questions/QuestionContent";
import {
  displayDimensionScore,
  filterAndSortTableRows,
  isAiAnalysisStale,
  parseReportDefinition,
  type ActionRef,
  type CatalogComponent,
  type UiDensity,
} from "@/lib/b4-ui/catalog";

const STATUS_LABELS: Record<"ok" | "published" | "unknown" | "stale" | "provisional" | "not_started", string> = {
  ok: "正常",
  published: "有效",
  unknown: "未知",
  stale: "过期",
  provisional: "暂定",
  not_started: "未开始",
};

const DENSITY_CLASSES: Record<UiDensity, string> = {
  chat: "space-y-4 p-4 text-sm",
  dashboard: "space-y-2 p-3 text-sm",
  outliner: "space-y-1 p-2 text-xs",
};

function DataTableBlock({ component }: { component: Extract<CatalogComponent, { kind: "data_table" }> }) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const rows = filterAndSortTableRows(component.rows, search, sortKey, sortDir);

  function toggleSort(key: string) {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  return (
    <section className="space-y-2 rounded border border-[var(--color-border)] p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">{component.title}</h4>
        {component.searchable && (
          <input
            type="search"
            aria-label={`筛选${component.title}`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="本地筛选..."
            className="rounded border border-[var(--color-border)] px-2 py-1 text-xs"
          />
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr>
              {component.columns.map((col) => (
                <th key={col.key} scope="col" className="border-b px-2 py-1">
                  {col.sortable ? (
                    <button type="button" onClick={() => toggleSort(col.key)} className="font-medium underline">
                      {col.label}
                      {sortKey === col.key ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr key={idx}>
                {component.columns.map((col) => (
                  <td key={col.key} className="border-b px-2 py-1">
                    {row[col.key] === null || row[col.key] === undefined ? "未知" : String(row[col.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ComponentView({
  component,
  onDrilldown,
}: {
  component: CatalogComponent;
  onDrilldown?: (id: string) => void;
}) {
  if (component.kind === "metric_card") {
    const isUnknown = component.status === "unknown" || component.value === null;
    return (
      <div className="rounded border border-[var(--color-border)] p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{component.label}</span>
          <span className="rounded border px-1.5 py-0.5 text-xs">{STATUS_LABELS[component.status]}</span>
        </div>
        <div className="mt-1 text-lg font-semibold">
          {isUnknown ? "未知" : `${component.value}${component.unit ? ` ${component.unit}` : ""}`}
        </div>
        {component.hint && <p className="text-xs opacity-80">{component.hint}</p>}
        {component.drilldownId && onDrilldown && (
          <button
            type="button"
            onClick={() => onDrilldown(component.drilldownId!)}
            className="mt-1 text-xs underline"
          >
            下钻证据
          </button>
        )}
      </div>
    );
  }

  if (component.kind === "progress_bar") {
    const pct = component.total !== null ? Math.round((component.current / component.total) * 100) : null;
    return (
      <div className="rounded border border-[var(--color-border)] p-2">
        <div className="flex items-center justify-between gap-2">
          <span>{component.label}</span>
          <span>
            {pct !== null
              ? `${component.current} / ${component.total} (${pct}%)`
              : `${component.stageLabel ?? "阶段进行中"} · ${component.current}`}
          </span>
        </div>
        {component.total !== null && (
          <progress aria-label={component.label} value={component.current} max={component.total} className="mt-1 w-full" />
        )}
      </div>
    );
  }

  if (component.kind === "trend_sparkline") {
    const max = Math.max(...component.points.map((p) => p.value), 1);
    const min = Math.min(...component.points.map((p) => p.value), 0);
    const span = Math.max(max - min, 1);
    const coords = component.points
      .map((p, i) => {
        const x = component.points.length === 1 ? 150 : Math.round((i / (component.points.length - 1)) * 280 + 10);
        const y = Math.round(70 - ((p.value - min) / span) * 60);
        return `${x},${y}`;
      })
      .join(" ");
    return (
      <div className="rounded border border-[var(--color-border)] p-2">
        <div className="font-medium">{component.title}</div>
        <svg viewBox="0 0 300 80" role="img" aria-label={`${component.title} 趋势`} className="mt-1 h-16 w-full">
          <polyline fill="none" stroke="currentColor" strokeWidth="2.5" points={coords} />
        </svg>
      </div>
    );
  }

  if (component.kind === "data_table") return <DataTableBlock component={component} />;

  if (component.kind === "question_content") {
    return (
      <div className="rounded border border-[var(--color-border)] p-2">
        {component.title && <h4 className="mb-2 font-medium">{component.title}</h4>}
        <QuestionContent ir={component.ir} />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {component.dimensions.map((d) => (
        <div key={d.key} className="rounded border border-[var(--color-border)] p-2">
          <div className="flex items-center justify-between gap-1">
            <span className="font-medium">{d.label}</span>
            <span className="text-xs">{STATUS_LABELS[d.status]}</span>
          </div>
          <div className="mt-1 text-base font-semibold">
            {displayDimensionScore(d)}
          </div>
          <div className="text-xs opacity-80">有效证据 {d.evidenceCount} 条</div>
          {d.decayRecovery && <p className="mt-1 text-xs">时间衰减自然恢复（非实际学习进步）</p>}
        </div>
      ))}
    </div>
  );
}

export type DynamicReportRendererProps = {
  definition: unknown;
  density?: UiDensity;
  liveMeta?: { dataFingerprint: string; asOf: number; ruleVersion: string };
  onDrilldown?: (id: string) => void;
  onAction?: (action: ActionRef) => void;
};

export function DynamicReportRenderer({
  definition,
  density = "dashboard",
  liveMeta,
  onDrilldown,
  onAction,
}: DynamicReportRendererProps) {
  const parsed = parseReportDefinition(definition);
  if (!parsed.ok) {
    return (
      <div role="alert" className="rounded border border-amber-400 p-3 text-sm">
        动态报表协议不受支持或定义无效（{parsed.error}）
      </div>
    );
  }

  const report = parsed.value;
  const aiStale = Boolean(report.aiAnalysis && (
    report.aiAnalysis.asOf !== report.queryRef.asOf ||
    report.aiAnalysis.ruleVersion !== report.queryRef.ruleVersion ||
    (liveMeta && isAiAnalysisStale(report.aiAnalysis, liveMeta))
  ));
  const aiUnverified = Boolean(report.aiAnalysis && !liveMeta && !aiStale);

  return (
    <article
      data-report-id={report.id}
      data-layout-size={report.layoutSize}
      data-density={density}
      data-generation-preference={report.generationPreference}
      className={`rounded border border-[var(--color-border)] ${DENSITY_CLASSES[density]}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">{report.title}</h3>
          <p className="text-xs opacity-75">
            {report.mode === "live" ? "实时定义" : "冻结快照"} · {report.layoutSize} · 规则 {report.queryRef.ruleVersion}
          </p>
        </div>
        {report.actionRefs.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {report.actionRefs.map((action) => (
              <button
                key={`${action.actionId}:${action.targetId}`}
                type="button"
                disabled={!onAction}
                onClick={() => onAction?.(action)}
                className="rounded border border-[var(--color-border)] px-2 py-1 text-xs"
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="space-y-2">
        {report.components.map((component) => (
          <ComponentView key={component.id} component={component} onDrilldown={onDrilldown} />
        ))}
      </div>

      {report.aiAnalysis && (
        <aside className="rounded border border-[var(--color-border)] p-2 text-xs">
          <div className="flex items-center justify-between gap-2 font-medium">
            <span>AI 辅助分析</span>
            {aiStale && <span>AI 分析已过期（数据或规则已变化，需教师主动重分析）</span>}
            {aiUnverified && <span>AI 分析版本尚未核实</span>}
          </div>
          <p className="mt-1">{report.aiAnalysis.text}</p>
        </aside>
      )}
    </article>
  );
}
