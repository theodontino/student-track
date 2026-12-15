"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Input, LoadingState, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type {
  ClassCapabilityComparisonReport,
  FixedReportKind,
  ObservationCoverageReport,
  QuestionUsageHistoryReport,
  ReportDenominatorMode,
  ReportStampDto,
  SavedReportKind,
  SavedReportViewDto,
  StudentLongitudinalReport,
} from "@/lib/contracts/fixed-reports";

type PanelReport =
  | StudentLongitudinalReport
  | ClassCapabilityComparisonReport
  | ObservationCoverageReport
  | QuestionUsageHistoryReport
  | { reportKind: "question_matrix"; stamp: ReportStampDto };

interface ResolvedViewPayload {
  view: SavedReportViewDto;
  mode: "live" | "snapshot";
  report: PanelReport & { reportKind: SavedReportKind };
  dataChangedSinceSnapshot: boolean;
  changeSummary: string[];
}

interface Beta2FixedReportsPanelProps {
  mode: FixedReportKind | "saved_views";
  semesterId: string;
  classId: string;
  studentId: string;
  questionId: string;
  denominatorMode: ReportDenominatorMode;
}

function downloadText(filename: string, content: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function Beta2FixedReportsPanel({
  mode, semesterId, classId, studentId, questionId, denominatorMode,
}: Beta2FixedReportsPanelProps) {
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [report, setReport] = useState<PanelReport | null>(null);
  const [views, setViews] = useState<SavedReportViewDto[]>([]);
  const [activeResolved, setActiveResolved] = useState<ResolvedViewPayload | null>(null);
  const [viewName, setViewName] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const buildFilterObj = useCallback(() => ({
    ...(semesterId ? { semesterId } : {}),
    ...(classId ? { classIds: [classId] } : {}),
    ...(studentId ? { studentIds: [studentId] } : {}),
    ...(questionId ? { questionIds: [questionId] } : {}),
    ...(dateFrom.trim() ? { dateFrom: dateFrom.trim() } : {}),
    ...(dateTo.trim() ? { dateTo: dateTo.trim() } : {}),
    denominatorMode,
  }), [semesterId, classId, studentId, questionId, dateFrom, dateTo, denominatorMode]);

  const loadViews = useCallback(async () => {
    try {
      const data = await requestJson<{ items: SavedReportViewDto[] }>("/api/reports/views");
      setViews(data.items ?? []);
    } catch {
      setViews([]);
    }
  }, []);

  const loadReport = useCallback(async () => {
    if (mode === "saved_views") { setReport(null); return; }
    setLoading(true); setError(""); setActiveResolved(null);
    try {
      const sp = new URLSearchParams({ reportKind: mode, denominatorMode });
      if (semesterId) sp.set("semesterId", semesterId);
      if (classId) sp.set("classIds", classId);
      if (studentId) sp.set("studentIds", studentId);
      if (questionId) sp.set("questionIds", questionId);
      if (dateFrom.trim()) sp.set("dateFrom", dateFrom.trim());
      if (dateTo.trim()) sp.set("dateTo", dateTo.trim());
      setReport(await requestJson<PanelReport>(`/api/reports/fixed?${sp.toString()}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载固定报表失败");
    } finally {
      setLoading(false);
    }
  }, [mode, semesterId, classId, studentId, questionId, dateFrom, dateTo, denominatorMode]);

  useEffect(() => { void loadViews(); void loadReport(); }, [loadViews, loadReport]);

  async function runAction(fn: () => Promise<void>, fallbackErr: string) {
    setBusyAction(true); setError("");
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : fallbackErr); } finally { setBusyAction(false); }
  }

  async function handleSaveView(viewMode: "live" | "snapshot") {
    const kind: SavedReportKind = mode === "saved_views" ? "student_longitudinal" : mode;
    const name = viewName.trim() || `${kind}-${viewMode === "live" ? "动态" : "快照"}-${new Date().toISOString().slice(0, 10)}`;
    setNotice("");
    await runAction(async () => {
      const created = await requestJson<SavedReportViewDto>("/api/reports/views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, reportKind: kind, viewMode, filters: buildFilterObj(), denominatorMode }),
      });
      setViewName("");
      setNotice(`已保存${viewMode === "live" ? "动态视图 (Live)" : "静态快照 (Snapshot)"}：${created.name}`);
      await loadViews();
    }, "保存视图失败");
  }

  async function handleExport(format: "csv" | "markdown") {
    const target = activeResolved?.report ?? report;
    if (!target) return;
    await runAction(async () => {
      const res = await requestJson<{ filename: string; mimeType: string; content: string }>("/api/reports/fixed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportKind: target.reportKind, format,
          ...(activeResolved ? { viewId: activeResolved.view.id } : { filters: buildFilterObj() }),
        }),
      });
      downloadText(res.filename, res.content, res.mimeType);
    }, "导出报表失败");
  }

  const displayedReport = activeResolved?.report ?? report;
  const stamp = displayedReport?.stamp;

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-center gap-2">
        <Input type="date" aria-label="起始日期" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-40" />
        <Input type="date" aria-label="截止日期" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-40" />
        <Input placeholder="收藏视图名称" value={viewName} onChange={(e) => setViewName(e.target.value)} className="w-48" />
        {mode !== "saved_views" && (
          <>
            <Button variant="secondary" uiSize="sm" disabled={busyAction} onClick={() => void handleSaveView("live")}>保存动态视图 (Live)</Button>
            <Button variant="secondary" uiSize="sm" disabled={busyAction} onClick={() => void handleSaveView("snapshot")}>保存静态快照 (Snapshot)</Button>
            <Button variant="ghost" uiSize="sm" disabled={busyAction || !displayedReport} onClick={() => void handleExport("csv")}>导出 CSV</Button>
            <Button variant="ghost" uiSize="sm" disabled={busyAction || !displayedReport} onClick={() => void handleExport("markdown")}>导出 Markdown</Button>
          </>
        )}
      </Card>
      {notice && <StatusBanner tone="info">{notice}</StatusBanner>}
      {error && <ErrorState message={error} />}
      {activeResolved?.mode === "snapshot" && activeResolved.dataChangedSinceSnapshot && (
        <StatusBanner tone="warning">
          数据已更新（展示 {activeResolved.view.snapshotTakenAt?.slice(0, 10) ?? ""} 冻结快照）：{activeResolved.changeSummary.join("；")}
        </StatusBanner>
      )}
      {stamp && (
        <Card className="p-3 text-xs space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={stamp.viewMode === "snapshot" ? "warning" : "info"}>{stamp.viewMode === "snapshot" ? "静态快照" : "实时视图"}</Badge>
            <span>样本：{stamp.sampleSize.students} 人 · {stamp.sampleSize.questions} 题 · {stamp.sampleSize.records} 条</span>
            <span>缺失统计：未交 {stamp.missingSummary.missingCount} · 未评分 {stamp.missingSummary.ungradedCount} · 未知独立性 {stamp.missingSummary.unknownPromptCount}</span>
            <code className="font-mono">指纹 {stamp.dataFingerprint.slice(0, 12)}</code>
          </div>
          <div className="text-[var(--color-muted)]">统计口径：{stamp.denominatorFormula}</div>
        </Card>
      )}
      {mode === "saved_views" && (
        <Card className="p-4 space-y-2">
          {views.length === 0 ? <EmptyState title="暂无收藏视图" description="在任意固定报表标签页保存动态视图或静态快照。" /> : views.map((v) => (
            <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] pb-2 text-sm">
              <div className="flex items-center gap-2">
                <strong>{v.name}</strong>
                <Badge tone={v.viewMode === "snapshot" ? "warning" : "info"}>{v.viewMode === "snapshot" ? "静态快照" : "动态视图"}</Badge>
                <span className="text-xs text-[var(--color-muted)]">{v.reportKind} · {v.denominatorMode}</span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" uiSize="sm" onClick={() => void runAction(async () => setActiveResolved(await requestJson(`/api/reports/views/${encodeURIComponent(v.id)}`)), "打开失败")}>查看</Button>
                <Button variant="ghost" uiSize="sm" onClick={() => void runAction(async () => { await requestJson(`/api/reports/views/${encodeURIComponent(v.id)}`, { method: "DELETE" }); if (activeResolved?.view.id === v.id) setActiveResolved(null); await loadViews(); }, "删除失败")}>删除</Button>
              </div>
            </div>
          ))}
        </Card>
      )}
      {loading && <LoadingState label="正在计算统计报表…" />}
      {!loading && displayedReport && <ReportTableBody report={displayedReport} />}
    </div>
  );
}

function DataTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return (
    <Card className="p-4 overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead><tr className="border-b text-left">{headers.map((h) => <th key={h} className="py-1.5 pr-3">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b">{r.map((c, j) => <td key={j} className="py-2 pr-3">{c}</td>)}</tr>)}</tbody>
      </table>
    </Card>
  );
}

function ReportTableBody({ report }: { report: PanelReport }) {
  if (report.reportKind === "student_longitudinal") {
    return report.students.length === 0 ? <EmptyState title="暂无学生历次作答记录" /> : (
      <DataTable headers={["学生", "班级", "已交/已布置", "独立答对", "提示后答对", "未交/未评分/未知", "按已交/按已布置"]}
        rows={report.students.map((s) => [s.studentName, s.className ?? "未分班", `${s.submittedCount}/${s.assignedCount}`, s.independentCorrectCount, s.promptedCorrectCount, `${s.missingCount}/${s.ungradedCount}/${s.unknownAssistCount}`, `${s.independentCorrectRateBySubmitted.display} · ${s.independentCorrectRateByAssigned.display}`])} />
    );
  }
  if (report.reportKind === "class_capability_comparison") {
    return (
      <div className="space-y-3">
        <StatusBanner tone={report.allClassesShareExactQuestionSet ? "info" : "warning"}>{report.comparabilityNotice}</StatusBanner>
        <DataTable headers={["班级", "人数/题数", "独立答对(已交)", "独立答对(已布置)", "提示后答对", "未交"]}
          rows={report.classes.map((c) => [c.className, `${c.studentCount}/${c.questionCount}`, c.independentCorrectRateBySubmitted.display, c.independentCorrectRateByAssigned.display, c.promptedCorrectCount, c.missingCount])} />
      </div>
    );
  }
  if (report.reportKind === "observation_coverage") {
    return (
      <div className="space-y-2">
        <div className="text-sm">已覆盖 {report.observedStudentCount}/{report.totalStudents} 人；未观察：{report.unobservedStudents.map((s) => s.studentName).join("、") || "无"}</div>
        <DataTable headers={["学生", "班级", "沟通观察", "课堂事件", "元素卡", "状态"]}
          rows={report.students.map((s) => [s.studentName, s.className ?? "未分班", s.observationCount, s.classroomEventCount, s.cardEventCount, <Badge key={s.studentId} tone={s.isObserved ? "success" : "warning"}>{s.isObserved ? "已覆盖" : "未观察"}</Badge>])} />
      </div>
    );
  }
  if (report.reportKind === "question_usage_history") {
    return (
      <DataTable headers={["题目", "使用史状态", "实际使用次数", "备选清单数(不计入使用)", "已交学生数"]}
        rows={report.questions.map((q) => [q.stemText?.slice(0, 40) ?? q.questionId, <Badge key={q.questionId} tone={q.usageHistoryStatus === "recorded" ? "info" : "neutral"}>{q.usageHistoryLabel}</Badge>, q.actualUsageCount, q.shortlistCount, q.responseStudentCount])} />
    );
  }
  return <Card className="p-4 text-sm">已载入逐题作答矩阵视图：{report.stamp.sampleSize.students} 人 · {report.stamp.sampleSize.questions} 题 · {report.stamp.sampleSize.records} 条记录。</Card>;
}
