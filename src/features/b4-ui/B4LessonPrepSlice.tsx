"use client";

import { useState } from "react";
import { requestJson } from "@/lib/api-client";

export type LessonPrepSessionOption = {
  id: string;
  code: string;
  date: string;
  type: string;
  displayLabel: string | null;
};

export type SelectionSnapshotOption = {
  id: string;
  reportKind: string;
  questionCount: number;
  studentCount: number;
};

type PreviewResponse = {
  targetSessionId: string;
  sessionCode: string;
  sessionDate: string;
  readOnlyPreview: true;
  requiresTeacherApprovalForSave: true;
  hasExistingSavedRevision: boolean;
  selectionSummary: {
    selectionId: string;
    selectedQuestionCount: number;
    selectedStudentCount: number;
    restrictedByAuthorization: boolean;
    dataChangedSinceSnapshot: boolean;
  } | null;
  preview: {
    deliverable: boolean;
    unconfirmedPrerequisites: string[];
    exerciseMinutes: number;
    totalMinutes: number;
    shortfall: number;
    lesson: {
      title: string;
      walkMinutes: number;
      activities: Array<{
        number: number;
        questionId: string;
        versionId: string;
        role: string;
        minutes: number;
        lock: "none" | "question" | "module";
      }>;
      backupCandidates: Array<{ questionId: string; versionId: string; triggerCondition: string }>;
      staleSlots: Array<{ number: number; questionId: string; reason: string }>;
    };
  };
};

export function B4LessonPrepSlice({
  sessions,
  selectionSnapshots,
}: {
  sessions: readonly LessonPrepSessionOption[];
  selectionSnapshots: readonly SelectionSnapshotOption[];
}) {
  const [sessionId, setSessionId] = useState(sessions[0]?.id ?? "");
  const [snapshotId, setSnapshotId] = useState(selectionSnapshots[0]?.id ?? "");
  const [minutes, setMinutes] = useState(120);
  const [walkMinutes, setWalkMinutes] = useState(20);
  const [lessonMode, setLessonMode] = useState<"sync" | "preview">("sync");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PreviewResponse | null>(null);

  const selectedSessionId = sessions.some((s) => s.id === sessionId) ? sessionId : (sessions[0]?.id ?? "");
  const selectedSnapshotId = selectionSnapshots.some((s) => s.id === snapshotId) ? snapshotId : "";
  const inputKey = JSON.stringify([selectedSessionId, selectedSnapshotId, minutes, walkMinutes, lessonMode]);
  const [resultKey, setResultKey] = useState("");

  async function runPreview() {
    if (!selectedSessionId) return;
    setLoading(true);
    setError("");
    setResult(null);
    try {
      const data = await requestJson<PreviewResponse>("/api/b4/lesson-prep/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetSessionId: selectedSessionId,
          ...(selectedSnapshotId ? { selectionSnapshotId: selectedSnapshotId } : {}),
          minutes,
          walkMinutes,
          lessonMode,
        }),
      });
      setResult(data);
      setResultKey(inputKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成备课预览失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-label="智能备课纵向预览" className="space-y-3 rounded border border-[var(--color-border)] p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">智能备课纵切预览（只读）</h3>
          <p className="text-xs opacity-75">
            复用 plan_lesson(preview)、版本锁定与先备门禁；保存或导出须经教师确认，不自动写入教案。
          </p>
        </div>
        <button
          type="button"
          disabled={!selectedSessionId || loading}
          onClick={() => void runPreview()}
          className="rounded border border-[var(--color-border)] px-3 py-1.5 text-sm font-medium"
        >
          {loading ? "预览计算中…" : "预览备课方案（只读）"}
        </button>
      </header>

      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-5">
        <label className="space-y-1">
          <span>目标课次</span>
          <select
            aria-label="备课目标课次"
            value={selectedSessionId}
            onChange={(e) => setSessionId(e.target.value)}
            className="w-full rounded border border-[var(--color-border)] px-2 py-1"
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.displayLabel || s.code} ({s.date})
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span>选区快照 (sel_)</span>
          <select
            aria-label="备课来源选区"
            value={selectedSnapshotId}
            onChange={(e) => setSnapshotId(e.target.value)}
            className="w-full rounded border border-[var(--color-border)] px-2 py-1"
          >
            <option value="">不绑定选区</option>
            {selectionSnapshots.map((snap) => (
              <option key={snap.id} value={snap.id}>
                {snap.id.slice(0, 14)} ({snap.questionCount}题/{snap.studentCount}生)
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span>课堂模式</span>
          <select
            aria-label="备课模式"
            value={lessonMode}
            onChange={(e) => setLessonMode(e.target.value === "preview" ? "preview" : "sync")}
            className="w-full rounded border border-[var(--color-border)] px-2 py-1"
          >
            <option value="sync">同步授课 (sync)</option>
            <option value="preview">先备搭桥 (preview)</option>
          </select>
        </label>

        <label className="space-y-1">
          <span>总时长（分钟）</span>
          <input
            aria-label="备课总时长"
            type="number"
            min={5}
            max={240}
            value={minutes}
            onChange={(e) => setMinutes(Math.max(5, Math.min(240, Number(e.target.value) || 120)))}
            className="w-full rounded border border-[var(--color-border)] px-2 py-1"
          />
        </label>

        <label className="space-y-1">
          <span>巡堂时间（分钟）</span>
          <input
            aria-label="巡堂时间"
            type="number"
            min={0}
            max={240}
            value={walkMinutes}
            onChange={(e) => setWalkMinutes(Math.max(0, Math.min(240, Number(e.target.value) || 0)))}
            className="w-full rounded border border-[var(--color-border)] px-2 py-1"
          />
        </label>
      </div>

      {error && (
        <div role="alert" className="rounded border border-amber-400 p-2 text-xs">
          {error}
        </div>
      )}

      {result && resultKey === inputKey && (
        <div data-testid="b4-lesson-prep-result" className="space-y-2 rounded border border-[var(--color-border)] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>
              {result.preview.lesson.title} · 讲练 {result.preview.exerciseMinutes} 分钟 + 巡堂 {result.preview.lesson.walkMinutes} 分钟
              （合计 {result.preview.totalMinutes} 分钟）
            </strong>
            <span>
              交付门禁：{result.preview.lesson.activities.length === 0 ? "无可用题目，暂不可交付" : result.preview.deliverable ? "可进入教师审核保存" : "先备范围未确认，暂不可正式交付"}
            </span>
          </div>

          {result.selectionSummary && <p>选区来源：{result.selectionSummary.selectedQuestionCount} 题 / {result.selectionSummary.selectedStudentCount} 生{result.selectionSummary.restrictedByAuthorization ? " · 授权范围已缩窄" : ""}{result.selectionSummary.dataChangedSinceSnapshot ? " · 数据已变化，请核对" : ""}</p>}

          {result.preview.unconfirmedPrerequisites.length > 0 && (
            <p className="rounded border border-amber-300 p-2">
              未确认先备知识：{result.preview.unconfirmedPrerequisites.join("、")}
            </p>
          )}

          {result.preview.lesson.activities.length === 0 ? (
            <p className="opacity-75">当前条件未命中符合核验与排除约束的可用题目（缺口 {result.preview.shortfall} 题）。</p>
          ) : (
            <ul className="space-y-1">
              {result.preview.lesson.activities.map((a) => (
                <li key={`${a.number}-${a.questionId}`} className="flex flex-wrap justify-between gap-2 border-t pt-1">
                  <span>
                    #{a.number} [{a.role}] 题 {a.questionId} · 版本 {a.versionId}
                  </span>
                  <span>
                    {a.minutes} 分钟 · 锁定={a.lock}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <p className="opacity-75">
            备选池：{result.preview.lesson.backupCandidates.length} 题 · 版本过期槽位：{result.preview.lesson.staleSlots.length} 个 · 仅预览，保存与导出须教师确认
          </p>
        </div>
      )}
    </section>
  );
}
