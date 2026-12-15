"use client";

import { requestJson } from "@/lib/api-client";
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
  const [selected,setSelected]=useState<string[]>([]);
  const [message,setMessage]=useState("");
  const [analysis,setAnalysis]=useState<{text:string;model:string;usage:number|null;dataFingerprint:string;ruleVersion:string;asOf:number}|null>(null);
  const [task,setTask]=useState("");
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

      {report.queryRef.queryId==="b4.metrics.overview"&&liveMeta&&<div className="flex flex-wrap gap-2 text-xs">
        <button disabled={!selected.length} className="rounded border px-2 py-1 disabled:opacity-50" onClick={async()=>{
          try{
            const r=await requestJson<{selectionId:string}>("/api/b4/reports/query",{method:"POST",headers:{"Content-Type":"application/json"},
              body:JSON.stringify({action:"save_metric_selection",payload:{params:report.queryRef.params,selected,fingerprint:liveMeta.dataFingerprint}})});
            setTask(JSON.stringify({operation:"rc_metric_selection",selectionId:r.selectionId}));
            setMessage("已保存选区。复制任务后交给 Agent，未发送。");
          }catch(e){setMessage(e instanceof Error?e.message:"保存失败");}
        }}>保存指标选区 · {selected.length}</button>
        {task&&<button className="underline" onClick={()=>navigator.clipboard.writeText(task).then(()=>setMessage("已复制选区任务"),()=>setMessage(task))}>复制选区任务</button>}
        <span role="status">{message}</span>
        {task&&<details className="w-full"><summary>教师主动分析选区</summary>
          <form onSubmit={async e=>{
            e.preventDefault();
            const input=e.currentTarget.elements.namedItem("credential") as HTMLInputElement;
            const secret=input.value;input.value="";
            setMessage("正在分析汇总指标…");
            try{
              const result=await requestJson<NonNullable<typeof analysis>>("/api/b4/reports/query",{method:"POST",
                headers:{"Content-Type":"application/json","X-ST-Teacher-Confirmation":secret},
                body:JSON.stringify({action:"analyze_selection",selectionId:JSON.parse(task).selectionId,confirmAggregateProcessing:true})});
              setAnalysis(result);setMessage("");
            }catch(e){setMessage(e instanceof Error?e.message:"分析失败");}
          }}>
            <p>选中指标的当前汇总数值、分母及缺失口径可能发送到已配置的外部模型。不会发送姓名或原文。</p>
            <input type="password" name="credential" autoComplete="off" placeholder="本次教师凭据" minLength={12} required/>
            <button className="rounded border px-2 py-1">确认并{analysis?"重新":""}分析</button>
          </form>
          {analysis&&<aside className="whitespace-pre-wrap"><b>{analysis.dataFingerprint!==liveMeta.dataFingerprint||analysis.ruleVersion!==liveMeta.ruleVersion?"分析已过期 · ":""}{analysis.model} · {new Date(analysis.asOf).toLocaleString()} · Token {analysis.usage??"未知"}</b><p>{analysis.text}</p></aside>}
        </details>}
      </div>}
      <div className={report.generationPreference==="rich"?"grid gap-2 md:grid-cols-2":"space-y-2"}>
        {report.components.map((component) => {
          const body=<ComponentView component={component} onDrilldown={onDrilldown}/>;
          const id=component.id.slice(3);
          return <div key={component.id} className="min-w-0">
            {component.kind==="metric_card"&&liveMeta&&report.queryRef.queryId==="b4.metrics.overview"&&<label className="text-xs"><input type="checkbox" checked={selected.includes(id)} onChange={e=>{setTask("");setAnalysis(null);setMessage("");setSelected(e.target.checked?[...selected,id]:selected.filter(k=>k!==id));}}/> 圈选{component.label}</label>}
            {component.kind==="data_table"&&report.generationPreference==="minimal"?<details><summary>{component.title}</summary>{body}</details>:body}
          </div>;
        })}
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
