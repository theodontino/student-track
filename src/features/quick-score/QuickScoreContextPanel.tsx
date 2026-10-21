"use client";

import { Button } from "@/components/ui";
import { SemesterDialog, SessionDialog } from "@/features/courses";
import ContextHeader from "./ContextHeader";
import type { QuickScoreSemester } from "./types";
import type { useQuickScorePage } from "./useQuickScorePage";

type Workspace = ReturnType<typeof useQuickScorePage>;

export function QuickScoreContextPanel({ workspace }: { workspace: Workspace }) {
  const controlsReady = workspace.contextHydrated && workspace.workspaceHydrated && !workspace.submitting && !workspace.deletingSession;
  return (
    <>
      <ContextHeader
        semesterName={workspace.selectedSemester?.name}
        sessionCount={workspace.selectedSemester?.sessionCount}
        history={undefined}
      >
        <div className="flex items-center gap-3 mb-2 flex-wrap">
          <select
            aria-label="学期"
            value={workspace.selectedSemesterId}
            disabled={!controlsReady}
            onChange={(event) => workspace.setSelectedSemesterId(event.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none"
          >
            {workspace.semesters.map((semester) => (
              <option key={semester.id} value={semester.id}>{semester.name}</option>
            ))}
          </select>
          <button
            type="button"
            aria-label="新建学期"
            disabled={!controlsReady}
            onClick={() => workspace.setShowSemesterModal(true)}
            className="border border-gray-300 text-gray-500 px-2 py-2 rounded-lg text-sm hover:bg-gray-50"
            title="新建学期"
          >+</button>

          <select
            aria-label="班级"
            value={workspace.selectedClassId}
            disabled={!controlsReady}
            onChange={(event) => workspace.setSelectedClassId(event.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none"
          >
            <option value="">选择班级</option>
            {workspace.classes.map((klass) => (
              <option key={klass.id} value={klass.id}>{klass.name ?? klass.code}</option>
            ))}
          </select>

          {workspace.selectedClassId && workspace.sessions.length > 0 && (
            <>
              <span className="text-xs text-gray-400">课次</span>
              <select
                aria-label="课次"
                disabled={!controlsReady}
                value={workspace.selectedSessionCode}
                onChange={(event) => void workspace.handleSessionChange(event.target.value)}
                className="border border-blue-300 rounded-lg px-3 py-2 text-sm font-mono outline-none bg-blue-50"
              >
                {workspace.sessions.map((session) => (
                  <option key={session.code} value={session.code}>
                    {session.code} — {session.displayLabel?.trim() || `第${session.lessonNumber ?? session.semesterNumber}次课`}{session.type === "CHECKPOINT" ? " · 检查点" : ""}
                  </option>
                ))}
              </select>
            </>
          )}

          {workspace.selectedSessionCode && (
            <button
              type="button"
              onClick={workspace.requestDeleteSession}
              disabled={workspace.editingDisabled}
              className="border border-red-200 text-red-600 px-3 py-2 rounded-lg text-sm hover:bg-red-50 disabled:opacity-50"
              title="删除当前课次"
            >{workspace.deletingSession ? "删除中…" : "删除课次"}</button>
          )}
          <Button
            onClick={() => workspace.setSessionDialogOpen(true)}
            disabled={!controlsReady || !workspace.selectedSemesterId || !workspace.selectedClassId}
          >开始上课</Button>
        </div>

        {workspace.selectedSession && (
          <div className="flex items-center gap-3 mb-4 text-xs text-gray-500">
            <span>日期</span>
            <input
              aria-label="日期"
              disabled={workspace.editingDisabled}
              type="date"
              value={workspace.date}
              onChange={(event) => {
                workspace.setDate(event.target.value);
              }}
              className="border border-gray-300 rounded px-2 py-1 text-xs outline-none"
            />
            <span className="text-gray-400">
              {workspace.selectedSession.displayLabel?.trim() || (workspace.selectedSession.type === "CHECKPOINT" ? "检查点" : `授课 #${workspace.selectedSession.lessonNumber ?? workspace.selectedSession.semesterNumber}`)}
              {workspace.selectedSession.type === "CHECKPOINT" && <span className="ml-1">· 检查点证据</span>}
              {workspace.selectedSession.class && <span className="ml-1">· {workspace.selectedSession.class}</span>}
              <span className="ml-1">· 考勤 {workspace.selectedSession.attendanceCount} 人</span>
            </span>
            {workspace.hasExistingScores && (
              <span className="text-amber-600 text-xs font-medium">已有评分记录，未修改的维度会保留</span>
            )}
          </div>
        )}
      </ContextHeader>

      <SemesterDialog
        open={workspace.showSemesterModal}
        onClose={() => workspace.setShowSemesterModal(false)}
        onSaved={(semester) => {
          workspace.setSemesters((current) => [semester as QuickScoreSemester, ...current]);
          workspace.setSelectedSemesterId(semester.id);
        }}
      />
      <SessionDialog
        open={workspace.sessionDialogOpen}
        semesterId={workspace.selectedSemesterId}
        classId={workspace.selectedClassId}
        className={workspace.selectedClass}
        onClose={() => workspace.setSessionDialogOpen(false)}
        onSaved={workspace.handleSessionCreated}
      />
    </>
  );
}
