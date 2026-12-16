"use client";

import { useState } from "react";
import { Activity, BookOpen, CircleCheck, ClipboardList, FileStack, Grid2X2, TrendingUp } from "lucide-react";
import type { PaperCatalogSummary } from "@/lib/contracts/paper-catalog";
import { CoverageMap } from "./CoverageMap";
import { leafTag } from "./PaperCatalogControls";
import styles from "./QuestionArea.module.css";

export function PaperCatalogMetrics({ summary, refreshing }: { summary?: PaperCatalogSummary; refreshing?: boolean }) {
  const metrics = [
    { label: "入库题目", compact: "入库", value: summary?.nominal, icon: BookOpen },
    { label: "范围可用", compact: "可用", value: refreshing ? undefined : summary?.usable, icon: CircleCheck, tone: "accent", help: "通过当前筛选、先备与图意检查" },
    { label: "正式试卷", compact: "试卷", value: summary?.papers, icon: FileStack },
    { label: "提交作答", compact: "作答", value: summary?.submittedResponses, icon: ClipboardList },
    { label: "近30日新增", compact: "30日新增", value: summary?.newLast30Days, icon: TrendingUp, tone: "gold", help: "近30日新建且当前仍在库的题目" },
  ];
  return <div className={styles.metrics} aria-label="题库资产">
    {metrics.map(({ label, compact, value, icon: Icon, tone, help }) => <div className={styles.metric} data-tone={tone} key={label} title={help}>
      <div className={styles.metricLabel}><Icon size={13} aria-hidden="true" /><span className={styles.metricFull}>{label}</span><span className={styles.metricCompact}>{compact}</span></div>
      <strong className={styles.metricValue}>{value?.toLocaleString("zh-CN") ?? "—"}</strong>
    </div>)}
  </div>;
}

export default function PaperCatalogOverview({ summary, onSelect }: { summary?: PaperCatalogSummary; onSelect: (knowledge: string, capability: string) => void }) {
  const [limit, setLimit] = useState(20);
  if (!summary) return <div className={styles.empty} role="status"><Activity size={23} aria-hidden="true" />正在核对题库资产…</div>;
  const meters = [
    { label: "已有语义标注", value: summary.annotated },
    { label: "含教师确认标注", value: summary.teacherAnnotated },
    { label: "先备与图意已核实", value: summary.verified },
    { label: "有完整解析", value: summary.analysisComplete, tone: "gold" },
  ];
  const totals = [
    ["当前筛选命中", summary.scopeMatched],
    ["待加工题", summary.pending],
    ["正式试卷修订", summary.paperRevisions],
    ["实际使用记录", summary.actualUsage],
  ] as const;
  return <>
    <div className={styles.assetLayouts}>
      <section className={styles.assetSection}>
        <div className={styles.assetHeading}><h2><Activity size={16} aria-hidden="true" />资产构成</h2><span className={styles.tag}>当前题目版本</span></div>
        {meters.map(({ label, value, tone }) => <div className={styles.assetMeter} data-tone={tone} key={label}>
          <span>{label}</span><strong>{value} / {summary.nominal}</strong>
          <div className={styles.meterTrack} aria-hidden="true"><span style={{ width: `${summary.nominal ? Math.min(100, value / summary.nominal * 100) : 0}%` }} /></div>
        </div>)}
      </section>
      <section className={styles.assetSection}>
        <div className={styles.assetHeading}><h2><FileStack size={16} aria-hidden="true" />范围与使用</h2></div>
        <dl>{totals.map(([label, value]) => <div className={styles.assetList} key={label}><dt>{label}</dt><dd>{value.toLocaleString("zh-CN")}</dd></div>)}</dl>
        <p>范围可用量按当前教学条件核验。近30日新增统计当前仍在库的题目。</p>
      </section>
    </div>
    <section className={styles.assetSection}>
      <div className={styles.assetHeading}><h2><Grid2X2 size={16} aria-hidden="true" />知识 × 能力覆盖</h2><span className={styles.tag}>{summary.coverage.length} 个组合</span></div>
      {summary.coverage.length ? <>
        <CoverageMap summary={summary} onSelect={onSelect}/>
        <details><summary>按组合查看明细</summary>
        <table className={styles.assetTable}>
          <thead><tr><th scope="col">知识路径</th><th scope="col">能力标签</th><th scope="col">题量</th><th scope="col">已双重确认</th></tr></thead>
          <tbody>{summary.coverage.slice(0, limit).map((row) => <tr key={JSON.stringify([row.knowledge, row.capability])}>
            <td><button type="button" title={`浏览 ${row.knowledge} × ${row.capability} 的题目`} onClick={() => onSelect(row.knowledge, row.capability)}>{leafTag(row.knowledge)}</button></td><td>{row.capability}</td><td>{row.count}</td><td>{row.teacherCount}</td>
          </tr>)}</tbody>
        </table>
        {summary.coverage.length > limit && <button className={styles.quiet} type="button" onClick={() => setLimit((current) => current + 20)}>查看更多组合</button>}
      </details></> : <div className={styles.empty}>暂无同时标注知识与能力的题目</div>}
      <p>按当前题目版本去重，已双重确认指两个标签都由教师确认。数据时间 {new Date(summary.asOf).toLocaleString("zh-CN")}。</p>
    </section>
  </>;
}
