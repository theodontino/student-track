"use client";

import Link from "next/link";
import { ArrowUpRight, ListChecks } from "lucide-react";
import styles from "./QuestionArea.module.css";
import { Badge, EmptyState, MetricCard } from "@/components/ui";
import {
  CLASSIFICATION_META,
  formatRatePercent,
  type MatrixCell,
  type MatrixColumn,
  type MatrixRow,
  type QuestionResponseMatrixResult,
} from "./types";

interface QuestionMatrixTableProps {
  matrix: QuestionResponseMatrixResult;
  studentHref: (row: MatrixRow) => string;
  selecting: boolean;
  selectionBusy: boolean;
  selectedStudentIds: string[];
  selectedQuestionIds: string[];
  onToggleSelecting: () => void;
  onToggleStudent: (id: string) => void;
  onToggleQuestion: (id: string) => void;
  onSelectCell: (questionId: string, studentId: string | null, responseId?: string | null) => void;
}

function getColumnLabel(col: MatrixColumn): string {
  const firstApp = col.appearancesSummary[0];
  if (firstApp) return `第 ${firstApp.questionNo} 题`;
  return `题目 ${col.questionId.slice(-6)}`;
}

function getCellDisplay(cell: MatrixCell | undefined) {
  if (!cell) return { label: "未命中筛选", tone: "neutral" as const };
  if (cell.submissionStatus === "not_collected") return { label: "未采集", tone: "neutral" as const };
  if (cell.submissionStatus === "submitted" && cell.outcome === "ungraded") return { label: "未评分", tone: "neutral" as const };
  if (cell.submissionStatus === "not_assigned") {
    return { label: "未布置", tone: "neutral" as const };
  }
  const meta = CLASSIFICATION_META[cell.classification];
  return { label: meta.shortLabel, tone: meta.tone };
}

export function QuestionMatrixTable({
  matrix, onSelectCell, studentHref, selecting, selectionBusy,
  selectedStudentIds, selectedQuestionIds, onToggleSelecting, onToggleStudent, onToggleQuestion,
}: QuestionMatrixTableProps) {
  const { summary, columns, rows } = matrix;
  const pc = summary.evidenceCredibilitySummary.promptedCorrectBreakdown;

  return (
    <div className={styles.matrixResults}>
      <div className={styles.matrixMetrics}>
        <MetricCard
          label="按已交统计（独立答对 / 已交）"
          value={`${summary.independentCorrectRateBySubmitted.display} (${formatRatePercent(summary.independentCorrectRateBySubmitted)})`}
          detail={`已交 ${summary.submittedCount} 人次 · 不含未交与未布置`}
          tone="brand"
        />
        <MetricCard
          label="按已布置统计（独立答对 / 已布置）"
          value={`${summary.independentCorrectRateByAssigned.display} (${formatRatePercent(summary.independentCorrectRateByAssigned)})`}
          detail={`已布置 ${summary.assignedCount} 人次 · 含未交 ${summary.submissionStatusCounts.missing}`}
          tone="neutral"
        />
        <MetricCard
          label="提示后答对（独立统计）"
          value={`${summary.classificationCounts.prompted_correct} 人次`}
          detail={`文字依据 ${pc.withExplanationCount} · 仅选项 ${pc.optionOnlyCount} · 仅图片 ${pc.imageOnlyCount}`}
          tone="warning"
        />
        <MetricCard
          label="错题与未交分布"
          value={`提示仍错 ${summary.classificationCounts.prompted_wrong} · 独立错 ${summary.classificationCounts.independent_wrong}`}
          detail={`未交 ${summary.classificationCounts.missing} · 未评分 ${summary.ungradedCount} · 未知 ${summary.unknownCount}`}
          tone="danger"
        />
      </div>

      <div className={`${styles.matrixCard} space-y-3`}>
        <div className={styles.matrixTools}>
        {rows.length > 0 && columns.length > 0 && <div className={styles.matrixSelectTools}>
          <button type="button" className={selecting ? styles.primary : styles.button} aria-pressed={selecting} disabled={selectionBusy} onClick={onToggleSelecting}><ListChecks size={14} aria-hidden="true" />{selecting ? "结束选择" : "选择学生和题目"}</button>
          {selecting && <span>取用 {selectedStudentIds.length ? `${selectedStudentIds.length} 名学生` : "全部学生"} · {selectedQuestionIds.length ? `${selectedQuestionIds.length} 道题` : "全部题目"}</span>}
        </div>}
        <details className={styles.matrixKey}>
          <summary>统计口径与图例</summary>
          <p className="text-sm">按学生、班级和课次分行，每题取该课次最近一条记录。无课次的作答单列，比例按作答人次计算。</p>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-muted)]">
          <div className="flex flex-wrap items-center gap-2">
            <span>状态图例：</span>
            <Badge tone="success">独立答对 ({summary.classificationCounts.independent_correct})</Badge>
            <Badge tone="info">提示后答对 ({summary.classificationCounts.prompted_correct})</Badge>
            <Badge tone="danger">提示后仍错 ({summary.classificationCounts.prompted_wrong})</Badge>
            <Badge tone="danger">独立答错 ({summary.classificationCounts.independent_wrong})</Badge>
            <Badge tone="warning">未交 ({summary.classificationCounts.missing})</Badge>
            <Badge tone="neutral">未布置 ({summary.submissionStatusCounts.not_assigned})</Badge>
            <Badge tone="neutral">未采集 ({summary.submissionStatusCounts.not_collected})</Badge>
            <Badge tone="neutral">未评分 ({summary.ungradedCount})</Badge>
            <Badge tone="neutral">未知 ({summary.unknownCount})</Badge>
          </div>
          <span>点击任一单元格或题号查看原题、版本差异与四层作答证据</span>
          </div>
        </details>
        </div>

        {columns.length === 0 || rows.length === 0 ? (
          <EmptyState
            title="当前筛选范围暂无逐题作答记录"
            description="请调整上方班级、学生、题目或作答状态筛选条件，或先录入试卷题目与学生作答。"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-left">
                  <th className="sticky left-0 z-10 bg-[var(--color-surface-subtle)] px-3 py-2.5 font-semibold text-[var(--color-ink-soft)]">
                    学生 / 班级
                  </th>
                  {columns.map((col) => (
                    <th key={col.questionId} className="min-w-[10rem] px-3 py-2.5 align-top">
                      {selecting && <label className={`${styles.check} ${styles.matrixChoice}`}>
                        <input type="checkbox" checked={selectedQuestionIds.includes(col.questionId)} disabled={selectionBusy} onChange={() => onToggleQuestion(col.questionId)} aria-label={`选择 ${getColumnLabel(col)}`} />选入范围
                      </label>}
                      <button
                        type="button"
                        onClick={() => onSelectCell(col.questionId, null)}
                        className="w-full text-left hover:underline focus:outline-none"
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-[var(--color-brand-700)]">
                          <span>{getColumnLabel(col)}</span>
                          {col.currentVersionNumber !== null && (
                            <Badge tone="neutral">v{col.currentVersionNumber}</Badge>
                          )}
                        </div>
                        <div className="mt-0.5 line-clamp-1 text-xs font-normal text-[var(--color-muted)]">
                          {col.appearancesSummary[0]?.materialTitle ?? col.stemText ?? col.questionId}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-normal text-[var(--color-muted)]">
                          <span>已交 {col.questionStats.independentCorrectRateBySubmitted.display}</span>
                          <span>·</span>
                          <span>已布置 {col.questionStats.independentCorrectRateByAssigned.display}</span>
                        </div>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={JSON.stringify([row.studentId, row.classId, row.sessionId])}
                    className="border-b border-[var(--color-border)] hover:bg-[var(--color-surface-hover)]"
                  >
                    <td className="sticky left-0 z-10 bg-[var(--color-surface)] px-3 py-2.5 font-medium text-[var(--color-ink)]">
                      {selecting && <label className={`${styles.check} ${styles.matrixChoice}`}>
                        <input type="checkbox" checked={selectedStudentIds.includes(row.studentId)} disabled={selectionBusy} onChange={() => onToggleStudent(row.studentId)} aria-label={`选择学生 ${row.studentName}`} />选入范围
                      </label>}
                      <Link className={`${styles.studentLink} inline-flex items-center gap-1`} href={studentHref(row)}>{row.studentName}<ArrowUpRight size={12} aria-hidden="true" /></Link>
                      <div className="text-xs font-normal text-[var(--color-muted)]">
                        {row.className ?? "未分班"} · {row.studentCode} · {row.sessionCode ?? "无课次"}
                      </div>
                    </td>
                    {columns.map((col) => {
                      const cell = row.cells[col.questionId];
                      const display = getCellDisplay(cell);
                      return (
                        <td key={col.questionId} className="px-3 py-2 align-middle">
                          <button
                            type="button"
                            disabled={!cell?.responseId}
                            onClick={() => onSelectCell(col.questionId, row.studentId, cell.responseId)}
                            className="flex w-full flex-col items-start gap-1 rounded-md p-1 text-left hover:bg-[var(--color-surface-subtle)]"
                          >
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge tone={display.tone}>{display.label}</Badge>
                              {cell?.isOutdatedVersion && cell.questionVersionNumber !== null && (
                                <Badge tone="warning">v{cell.questionVersionNumber}旧版</Badge>
                              )}
                              {cell && cell.attemptCount > 1 && (
                                <Badge tone="neutral">{cell.attemptCount}次</Badge>
                              )}
                            </div>
                            {cell && cell.submissionStatus === "submitted" && (
                              <span className="line-clamp-1 text-xs text-[var(--color-muted)]">
                                {cell.originalLayer.initialAnswerText
                                  ?? (cell.originalLayer.initialImageAssetId ? "附图作答" : "未录文字")}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
