"use client";

import { WorkContext } from "@/features/feedback/WorkContext";

import { useState } from "react";
import { Button, ConfirmDialog, EmptyState, StatusBanner } from "@/components/ui";
import { CheckpointAssessmentDialog } from "@/features/courses/CheckpointAssessmentDialog";
import { ScoreDimensionLegend } from "@/components/ScoreDimensionLegend";
import BulkScoreToolbar from "./BulkScoreToolbar";
import { QuickScoreContextPanel } from "./QuickScoreContextPanel";
import SaveBar from "./SaveBar";
import StudentScoreGrid from "./StudentScoreGrid";
import { useQuickScorePage } from "./useQuickScorePage";
import { LegacyScoreDraft } from "./LegacyScoreDraft";

export default function QuickScoreWorkspace() {
  const workspace = useQuickScorePage();
  const [assessmentOpen, setAssessmentOpen] = useState(false);
  return (
    <main className="quick-score-workspace st-workspace-tool">
    <WorkContext mode="score"/>
      <QuickScoreContextPanel workspace={workspace} />
      {workspace.selectedSession?.type === "CHECKPOINT" && <StatusBanner tone="info"><span>这是教学检查点，不要求考勤，也不进入课堂均分。考试可直接保存原始得分与满分。</span><Button onClick={() => setAssessmentOpen(true)} disabled={workspace.editingDisabled || workspace.changedCount > 0}>录入原始成绩</Button>{workspace.changedCount > 0 && <small>请先保存当前评分修改。</small>}</StatusBanner>}
      {assessmentOpen && workspace.selectedSession?.id && <CheckpointAssessmentDialog key={workspace.selectedSession.id} sessionId={workspace.selectedSession.id} onClose={() => setAssessmentOpen(false)} onSaved={async () => { await workspace.retryLoad(); }} />}
      <ScoreDimensionLegend showAssessmentRule />
      {workspace.notice && <StatusBanner tone={workspace.notice.tone}>{workspace.notice.message}</StatusBanner>}
      {workspace.selectedClass && !workspace.cardsReady && (
        workspace.loadError
          ? <button type="button" onClick={() => void workspace.retryLoad()}>重新加载评分</button>
          : <p role="status">正在加载当前课次评分…</p>
      )}

      {workspace.selectedClass && workspace.cards.length > 0 && (
        <fieldset disabled={workspace.editingDisabled} aria-label="当前课次评分" aria-busy={!workspace.cardsReady || workspace.submitting} className="min-w-0">
          <LegacyScoreDraft cards={workspace.legacyCards} currentCards={workspace.cards} session={workspace.selectedSession} onRestore={workspace.restoreLegacyField} onDismiss={workspace.dismissLegacyDraft} />
          <BulkScoreToolbar
            cards={workspace.cards}
            changedCount={workspace.changedCount}
            absentCount={workspace.absentCount}
            session={workspace.selectedSession}
            onSet={workspace.bulkSet}
          />
          <StudentScoreGrid
            cards={workspace.cards}
            originals={workspace.originalScores}
            genders={workspace.genders}
            session={workspace.selectedSession}
            onScore={workspace.setScore}
            onPresent={workspace.togglePresent}
            onNote={workspace.setNote}
          />
          <SaveBar
            total={workspace.cards.length}
            changed={workspace.changedCount}
            submitting={workspace.submitting}
            result={workspace.result}
            onSave={() => void workspace.handleSubmit()}
          />
        </fieldset>
      )}

      {workspace.selectedClass && workspace.cardsReady && workspace.cards.length === 0 && (
        <EmptyState title="该班级暂无学生" description="请先在学生档案中添加学生，或切换到其他班级。" />
      )}
      {!workspace.selectedClass && (
        <EmptyState title="请选择学期和班级" description="选择后会自动载入最近课次与学生名单。" />
      )}
      <ConfirmDialog
        open={workspace.deleteConfirmationOpen}
        title="删除当前课次"
        description={`确定删除课次 ${workspace.selectedSessionCode}？这将同时删除相关考勤记录并重算分数。`}
        confirmLabel="删除课次"
        danger
        busy={workspace.deletingSession}
        onConfirm={() => void workspace.handleDeleteSession()}
        onClose={() => workspace.setDeleteConfirmationOpen(false)}
      />
    </main>
  );
}
