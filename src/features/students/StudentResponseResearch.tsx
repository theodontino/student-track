"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { LoadingState } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type { StudentLongitudinalProfileResult, StudentTimelineItem } from "@/services/student-profile-analytics-service";
import { shortDate } from "./StudentProfileResearch";
import styles from "./StudentPop.module.css";

function responseLabel(row: StudentTimelineItem) {
  if (row.submissionStatus === "not_assigned") return "未布置";
  if (row.submissionStatus === "missing") return "明确未交";
  if (row.outcome === "ungraded") return "已交未评分";
  switch (row.classification) {
    case "independent_correct": return "独立答对";
    case "independent_wrong": return "独立答错";
    case "prompted_correct": return "提示后答对";
    case "prompted_wrong": return "提示后答错";
    default: return "独立性未知";
  }
}

function responsePath(matrixHref: string, row: StudentTimelineItem) {
  const query = new URLSearchParams(matrixHref.split("?")[1]);
  if (row.classId) query.set("classId", row.classId);
  else query.delete("classId");
  if (row.sessionId) query.set("sessionId", row.sessionId);
  query.set("questionId", row.questionId);
  query.set("responseId", row.responseId);
  return "/questions?" + query;
}

export function StudentResponseResearch({ studentId, semesterId, matrixHref }: {
  studentId: string;
  semesterId: string;
  matrixHref: string;
}) {
  const [data, setData] = useState<StudentLongitudinalProfileResult | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ semesterId, includeComparability: "false" });
    void requestJson<{ profile: StudentLongitudinalProfileResult }>(
      `/api/students/${encodeURIComponent(studentId)}/profile-analytics?${query}`, { signal: controller.signal },
    ).then(result => {
      if (!controller.signal.aborted) setData(result.profile);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取作答证据失败");
    });
    return () => controller.abort();
  }, [studentId, semesterId, attempt]);

  const summary = data?.sessionSummaries.reduce((totals, row) => ({
    assigned: totals.assigned + row.assignedCount,
    submitted: totals.submitted + row.submittedCount,
    independent: totals.independent + row.independentCorrectCount,
    prompted: totals.prompted + row.promptedCorrectCount,
  }), { assigned: 0, submitted: 0, independent: 0, prompted: 0 });
  const recent = data?.timeline.toSorted((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 5) ?? [];
  const buckets = data?.errorDistribution.toSorted((a, b) => b.count - a.count).slice(0, 4) ?? [];

  return <section className={styles.panel}>
    <header className={styles.panelHead}><div><h2><BookOpen size={16} /> 作答证据</h2><p>本学期有记录的作答尝试</p></div>
      <Link className={styles.textLink} href={matrixHref}>打开作答矩阵 <ArrowUpRight size={14} /></Link>
    </header>
    {error && <p className={styles.message} role="alert">{error}{" "}<button className={styles.textLink} onClick={() => { setError(""); setAttempt(count => count + 1); }}>重试</button></p>}
    {!data && !error && <LoadingState label="正在加载作答证据…" />}
    {data && !data.timeline.length && <p className={styles.message}>本学期暂无该学生的作答记录。</p>}
    {data && summary && data.timeline.length > 0 && <>
      <div className={styles.dimensionStats}>
        <div><span>已布置记录</span><strong>{summary.assigned}</strong></div>
        <div><span>已提交记录</span><strong>{summary.submitted}</strong></div>
        <div><span>独立答对</span><strong>{summary.independent}</strong></div>
        <div><span>提示后答对</span><strong>{summary.prompted}</strong></div>
      </div>
      <div className={styles.history}>
        <h3>近期作答</h3>
        {recent.map(row => <Link key={row.responseId} className={styles.historyRow} href={responsePath(matrixHref, row)}>
          <div><strong>{row.stemPreview || row.materialTitle || "查看题面与作答"}</strong>
            <small>{shortDate(row.occurredAt)} · {row.questionNo ? `题号 ${row.questionNo} · ` : ""}题面 v{row.questionVersionNumber}{row.originalLayer.prompts.length > 0 ? ` · 提示 ${row.originalLayer.prompts.length} 次` : ""}</small>
          </div><span className={styles.responseLabel}>{responseLabel(row)} <ArrowUpRight size={12} /></span>
        </Link>)}
      </div>
      {buckets.length > 0 && <div className={styles.history}>
        <h3>常见失分与提示主题</h3>
        {buckets.map(row => <div className={styles.historyRow} key={`${row.dimension}:${row.tag}:${row.classification}`}>
          <div><strong>{row.tag}</strong><small>{row.classification === "missing" ? "明确未交" : row.classification === "prompted_correct" ? "提示后答对" : row.classification === "prompted_wrong" ? "提示后答错" : "独立答错"}</small></div><span>{row.count} 条</span>
        </div>)}
      </div>}
    </>}
  </section>;
}
