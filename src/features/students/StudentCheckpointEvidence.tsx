"use client";

import { useRef, useState } from "react";
import { Button, Dialog, EmptyState, LoadingState, Section, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import { metricDescriptors, metricEnabled, sessionDisplayLabel, type SessionSemantics } from "@/lib/session-semantics";
import type { StudentSessionMetric } from "./types";

interface AssessmentHistory extends StudentSessionMetric {
  sessionId: string | null;
  archivedAt: string;
  sessionConfigSnapshot: string | null;
}

export function assessmentStatusLabel(status: StudentSessionMetric["assessmentStatus"], scoreA: number | null = null) {
  return status === "RECORDED" ? "已录入" : status === "ABSENT" ? "缺考" : status === "NOT_COLLECTED" ? "未收集" : scoreA === null ? "未录入" : "仅有 A 评价";
}

function rawResult(metric: StudentSessionMetric) {
  return metric.assessmentStatus === "RECORDED" && metric.rawScore != null && metric.maxScore != null
    ? `${metric.rawScore} / ${metric.maxScore}` : "—";
}

export function StudentCheckpointEvidence({ studentId, metrics }: { studentId: string; metrics: StudentSessionMetric[] }) {
  const [selected, setSelected] = useState<StudentSessionMetric | null>(null);
  const [history, setHistory] = useState<AssessmentHistory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const historyRequest = useRef(0);
  const checkpoints = metrics.filter((metric) => metric.session?.type === "CHECKPOINT");

  async function showHistory(metric: StudentSessionMetric) {
    const request = ++historyRequest.current;
    setSelected(metric);
    setLoading(true);
    setError("");
    try {
      const records = await requestJson<AssessmentHistory[]>(`/api/students/${encodeURIComponent(studentId)}/history`);
      if (request !== historyRequest.current) return;
      setHistory(records.filter((record) => record.sessionId === metric.session?.id));
    } catch (reason) { if (request === historyRequest.current) setError(reason instanceof Error ? reason.message : "读取成绩历史失败"); }
    finally { if (request === historyRequest.current) setLoading(false); }
  }

  if (!checkpoints.length) return null;
  return <Section title="检查点与考试成绩" description="原始成绩保留各自满分；折算 A 不代表不同试卷难度相同，不参与课堂综合分与授课风险。">
    <div className="semester-session-table-wrap"><table className="semester-session-table">
      <thead><tr><th>日期 / 检查点</th><th>指标说明</th><th>状态</th><th>原始成绩 / 满分</th><th>A 评价</th><th>历史</th></tr></thead>
      <tbody>{checkpoints.map((metric) => <tr key={metric.id}>
        <td>{metric.date}<small>{sessionDisplayLabel(metric.session)}</small></td>
        <td>{metricDescriptors(metric.session).A}</td>
        <td>{assessmentStatusLabel(metric.assessmentStatus, metric.scoreA)}</td>
        <td>{rawResult(metric)}</td>
        <td>{!metricEnabled(metric.session, "A") ? "N/A（原值保留）" : metric.scoreA === null ? "未录入" : `${metric.scoreA} / 5`}</td>
        <td><Button variant="ghost" uiSize="sm" onClick={() => void showHistory(metric)}>查看成绩历史</Button></td>
      </tr>)}</tbody>
    </table></div>
    <Dialog open={selected !== null} title={`${sessionDisplayLabel(selected?.session)} · 成绩变更历史`} size="wide" onClose={() => setSelected(null)}>
      <div className="dialog-form">
        <p>以下为每次修改前的快照，按当时的名称、指标说明和换算规则回看。</p>
        {loading ? <LoadingState label="正在读取成绩历史…" /> : error ? <StatusBanner tone="danger">{error}<Button variant="ghost" onClick={() => { if (selected) void showHistory(selected); }}>重试</Button></StatusBanner> : !history.length ? <EmptyState title="暂无变更历史" description="首次录入后的后续修改会在这里保留原值。" /> : history.map((record) => {
          const config = record.sessionConfigSnapshot ? JSON.parse(record.sessionConfigSnapshot) as SessionSemantics : undefined;
          return <article key={record.id} className="student-record-detail">
            <header><time>{new Date(record.archivedAt).toLocaleString("zh-CN")}</time><strong>{sessionDisplayLabel(config)}</strong></header>
            <p>{metricDescriptors(config).A} · {assessmentStatusLabel(record.assessmentStatus, record.scoreA)} · 原始成绩 {rawResult(record)} · A {metricEnabled(config, "A") ? record.scoreA ?? "未录入" : "N/A"}</p>
            <small>{record.conversionRuleVersion ? "换算：原始得分 ÷ 满分 × 5，保留一位小数" : "历史 A 评价，没有原始成绩，不反推得分。"}</small>
          </article>;
        })}
      </div>
    </Dialog>
  </Section>;
}
