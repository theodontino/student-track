"use client";

import { useState } from "react";
import { SkillLibrary } from "@/features/teaching/SkillLibrary";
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
    revision: number;
    previewHash: string;
    deliverable: boolean;
    unconfirmedPrerequisites: string[];
    exerciseMinutes: number;
    totalMinutes: number;
    shortfall: number;
    lesson: {
      teachingPolicy?:{goal:string;method:string;constraint:string;revision:number}|null;
      title: string;
      walkMinutes: number;
      activities: Array<{
        number: number;
        questionId: string;
        versionId: string;
        role: string;
        instruction: string;
        minutes: number;
        lock: "none" | "question" | "module";
      }>;
      backupCandidates: Array<{ questionId: string; versionId: string; triggerCondition: string }>;
      staleSlots: Array<{ number: number; questionId: string; reason: string }>;
    };
  };
};

export function B4LessonPrepSlice({
  semesterId, classId,
  sessions,
  selectionSnapshots, initialSession, initialSelection,
}: {
  classId?:string;
  initialSession?:string|null; initialSelection?:string|null;
  semesterId?: string;
  sessions: readonly LessonPrepSessionOption[];
  selectionSnapshots: readonly SelectionSnapshotOption[];
}) {
  const [sessionId, setSessionId] = useState(sessions.find(s=>s.id===initialSession)?.id ?? sessions[0]?.id ?? "");
  const [snapshotId, setSnapshotId] = useState(selectionSnapshots.find(s=>s.id===initialSelection)?.id ?? "");
  const [minutes, setMinutes] = useState(120);
  const [walkMinutes, setWalkMinutes] = useState(20);
  const [lessonMode, setLessonMode] = useState<"sync" | "preview">("sync");
  const [loading, setLoading] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [savedRevision, setSavedRevision] = useState<number>(0);
  const [lockDraft, setLockDraft] = useState<{scope:string; edits:Record<number,{lock?:"none"|"module"|"question";replacement?:{questionId:string;versionId:string};minutes?:number}>}>({scope:"",edits:{}});
  const [result, setResult] = useState<PreviewResponse | null>(null);

  const selectedSessionId = sessions.some((s) => s.id === sessionId) ? sessionId : (sessions[0]?.id ?? "");
  const selectedSnapshotId = selectionSnapshots.some((s) => s.id === snapshotId) ? snapshotId : "";
  const scopeKey = JSON.stringify([selectedSessionId, selectedSnapshotId, minutes, walkMinutes, lessonMode]);
  const edits = lockDraft.scope === scopeKey ? Object.entries(lockDraft.edits).map(([n,change]) => ({number:Number(n),...change})) : [];
  const inputKey = JSON.stringify([scopeKey, edits]);
  const [resultKey, setResultKey] = useState("");
  const [previewScope,setPreviewScope]=useState("");
  const changes=lockDraft.scope===scopeKey?lockDraft.edits:{};
  function changeSlot(number:number,edit:typeof changes[number]) {
    setConfirmation("");
    setLockDraft({scope:scopeKey,edits:{...changes,[number]:{...changes[number],...edit}}});
  }
  const allocated=result?.preview.lesson.activities.reduce((total,a)=>total+(changes[a.number]?.minutes??a.minutes),0)??0;


  async function runPreview() {
    if (!selectedSessionId) return;
    setLoading(true);
    setError("");
    setConfirmation("");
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
          ...(edits.length ? { edits } : {}),
        }),
      });
      setResult(data);
      setSavedRevision(data.preview.revision);
      setResultKey(inputKey);
      setPreviewScope(scopeKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "生成备课预览失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-label="智能备课" className="space-y-3 rounded border border-[var(--color-border)] p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">课程设计</h3>
          <p className="text-xs opacity-75">
            调整时间与选题，核对先备条件，再确认保存或导出。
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
      {classId&&semesterId&&<details>
        <summary>调用教学方法与 Skill · 沿用当前课次</summary>
        <SkillLibrary semesterId={semesterId} classId={classId} sessions={sessions}
          initialSession={selectedSessionId} fixedSession
          selectionId={selectedSnapshotId} budget={{minutes,walkMinutes}}/>
      </details>}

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

      {(!result || previewScope !== scopeKey) && <section className="prep-budget">
        <div className="domain-row"><strong>课堂时间预算</strong><span>{minutes} 分钟</span>
          {[45,60,90,120].map(value=><button key={value} disabled={loading} aria-pressed={minutes===value}
            onClick={()=>{setConfirmation("");setMinutes(value);setWalkMinutes(Math.min(walkMinutes,value));}}>{value} 分</button>)}
        </div>
        {minutes>0 && walkMinutes>=0 && walkMinutes<=minutes ? <>
          <div className="prep-strip"><i style={{flex:minutes-walkMinutes}}/><i style={{flex:walkMinutes}}/></div>
          <div className="domain-row"><b>讲练 {minutes-walkMinutes} 分钟</b><span>巡堂 {walkMinutes} 分钟</span></div>
        </> : <p role="alert">请检查总时长与巡堂时间。</p>}
        <div className="domain-row"><h3>候选来源</h3>
          <a href={"/questions?"+new URLSearchParams({semesterId:semesterId??"",sessionId:selectedSessionId})}>选择作答证据 ↗</a>
          <a href={"/questions/library?"+new URLSearchParams({semesterId:semesterId??"",sessionId:selectedSessionId})}>浏览题库 ↗</a>
        </div>
        {selectionSnapshots.length ? <div className="prep-sources">{selectionSnapshots.slice(0,6).map((snapshot,i)=>
          <button key={snapshot.id} disabled={loading} aria-pressed={snapshot.id===selectedSnapshotId}
            onClick={()=>{setConfirmation("");setSnapshotId(snapshot.id===selectedSnapshotId?"":snapshot.id);}}>
            选区 {i+1} · {snapshot.studentCount} 人 × {snapshot.questionCount} 题
          </button>)}</div> : <p>尚无可选快照，可以直接预览，或先在作答矩阵圈选证据。</p>}
      </section>}
      {result && resultKey !== inputKey && <p role="status">草稿已变更，请重新预览后保存。<button onClick={()=>setLockDraft({scope:scopeKey,edits:{}})}>清除调整</button></p>}
      {result && previewScope === scopeKey && (
        <div data-testid="b4-lesson-prep-result" className="space-y-2 rounded border border-[var(--color-border)] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>
              {result.preview.lesson.title} · 讲练 {result.preview.exerciseMinutes} 分钟 + 巡堂 {result.preview.lesson.walkMinutes} 分钟
              （合计 {result.preview.totalMinutes} 分钟）
            </strong>
            <span>
              当前预览 · {result.preview.lesson.activities.length === 0 ? "无可用题目，暂不可交付" : result.preview.deliverable ? "可进入教师审核保存" : "先备范围未确认，暂不可正式交付"}
            </span>
          </div>

          {result.selectionSummary && <p>选区来源：{result.selectionSummary.selectedQuestionCount} 题 / {result.selectionSummary.selectedStudentCount} 生{result.selectionSummary.restrictedByAuthorization ? " · 授权范围已缩窄" : ""}{result.selectionSummary.dataChangedSinceSnapshot ? " · 数据已变化，请核对" : ""}</p>}

          <div aria-label="教学时间预算" className="flex h-6 overflow-hidden rounded bg-gray-100 text-white">
            <span className="bg-teal-700 text-center" style={{width:100*result.preview.exerciseMinutes/Math.max(minutes,1)+"%"}}>讲练 {result.preview.exerciseMinutes}</span>
            <span className="bg-indigo-700 text-center" style={{width:100*result.preview.lesson.walkMinutes/Math.max(minutes,1)+"%"}}>巡堂 {result.preview.lesson.walkMinutes}</span>
          </div>
          {result.preview.unconfirmedPrerequisites.length > 0 && (
            <p className="rounded border border-amber-300 p-2">
              未确认先备知识：{result.preview.unconfirmedPrerequisites.join("、")}
            </p>
          )}

          {result.preview.lesson.teachingPolicy&&<p>教学政策 r{result.preview.lesson.teachingPolicy.revision} · {result.preview.lesson.teachingPolicy.goal} · {result.preview.lesson.teachingPolicy.method} · {result.preview.lesson.teachingPolicy.constraint}</p>}
          {result.preview.lesson.activities.length === 0 ? (
            <p className="opacity-75">当前条件未命中符合核验与排除约束的可用题目（缺口 {result.preview.shortfall} 题）。</p>
          ) : (
            <ul className="space-y-1">
              <li className="domain-row"><strong>讲练安排 · {allocated} 分钟</strong>
                <span>与预览差 {allocated-result.preview.lesson.activities.reduce((sum,a)=>sum+a.minutes,0)} 分钟 · 重新预览后按未锁定模块调配</span></li>
              {result.preview.lesson.activities.map((a) => {
                const isLocked = a.lock !== "none";
                return (
                  <li key={`${a.number}-${a.questionId}`} className="flex flex-wrap items-center justify-between gap-2 border-t pt-1">
                    <div className="domain-activity">
                      <strong>{a.number}　{a.role}</strong>
                      <p>{a.instruction}</p>
                      <details><summary>题目与版本</summary><p>{a.questionId} · {a.versionId}</p>
                        <a href={"/questions?"+new URLSearchParams({semesterId:semesterId??"",questionId:a.questionId})}>查看作答与版本 ↗</a></details>
                    </div>
                    <span className="flex flex-wrap items-center gap-2">
                      {!isLocked&&<>
                        <button type="button" onClick={()=>changeSlot(a.number,{lock:"question"})}>锁定题目</button>
                        <select aria-label={"替换第"+a.number+"题"} className="max-w-36" value={result.preview.lesson.backupCandidates.findIndex(c=>c.versionId===changes[a.number]?.replacement?.versionId)} onChange={e=>{
                          const c=result.preview.lesson.backupCandidates[Number(e.target.value)];
                          changeSlot(a.number,{replacement:c?{questionId:c.questionId,versionId:c.versionId}:undefined});
                        }}><option value="-1">备选替换</option>{result.preview.lesson.backupCandidates.map((c,i)=><option key={c.versionId} value={i}>备选 {i+1} · {c.triggerCondition}</option>)}</select>
                      </>}
                      <label><input aria-label={"模块 "+a.number+" 时长"} style={{width:70}} type="number" min={1} max={240} disabled={a.lock==="module"}
                        value={changes[a.number]?.minutes??a.minutes} onChange={e=>changeSlot(a.number,{minutes:e.target.valueAsNumber||undefined})}/> 分钟</label>
                      <button type="button" aria-pressed={(changes[a.number]?.lock??a.lock)!=="none"}
                        onClick={()=>changeSlot(a.number,{lock:(changes[a.number]?.lock??a.lock)==="none"?"module":"none"})}>
                        {(changes[a.number]?.lock??a.lock)==="none"?"锁定模块":"取消锁定"}
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {resultKey===inputKey&&<>
          <label className="block text-xs">教师确认凭据（保存/导出时使用）
            <input type="password" autoComplete="off" value={confirmation}
              onChange={e => setConfirmation(e.target.value)} className="block rounded border px-2 py-1" />
          </label>
          <div className="flex flex-wrap items-center gap-2 border-t pt-2">
            <button
              type="button"
              disabled={!semesterId || loading || !confirmation || savedRevision !== result.preview.revision || !result.preview.deliverable || !result.preview.lesson.activities.length}
              onClick={async () => {
                if (!semesterId || !selectedSessionId) return;
                setLoading(true);
                setError("");
                setStatusMessage("");
                const secret = confirmation;
                setConfirmation("");
                try {
                  const res = await requestJson<{ saved: { revision: number } }>("/api/b4/lesson-prep/actions", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-ST-Teacher-Confirmation": secret },
                    body: JSON.stringify({
                      action: "save",
                      semesterId,
                      payload: {
                        targetSessionId: selectedSessionId,
                        ...(selectedSnapshotId ? { selectionSnapshotId: selectedSnapshotId } : {}),
                        minutes,
                        walkMinutes,
                        lessonMode,
                        expectedRevision: result.preview.revision,
                        previewHash: result.preview.previewHash,
                        requestKey: `ui-save-${selectedSessionId}-${result.preview.revision}-${Date.now()}`,
                        ...(edits.length ? { edits } : {}),
                      },
                    }),
                  });
                  setSavedRevision(res.saved.revision);
                  setStatusMessage(`已保存为正式教案修订 r${res.saved.revision}`);
                } catch (err) {
                  setError(err instanceof Error ? err.message : "保存教案失败");
                } finally {
                  setLoading(false);
                }
              }}
              className="rounded border border-[var(--color-border)] px-2 py-1 text-xs font-medium disabled:opacity-50"
            >
              保存教案修订
            </button>
            <button
              type="button"
              disabled={!semesterId || savedRevision === 0 || loading}
              onClick={async () => {
                if (!semesterId || !selectedSessionId) return;
                setLoading(true);
                setError("");
                try {
                  const v = await requestJson<{ revision: number; deliverable: boolean; slotConflicts: unknown[] }>(
                    "/api/b4/lesson-prep/actions",
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        action: "verify",
                        semesterId,
                        targetSessionId: selectedSessionId,
                        revision: savedRevision,
                      }),
                    },
                  );
                  setStatusMessage(
                    v.deliverable
                      ? `版本 r${v.revision} 核验通过（0 槽位冲突），可导出交付`
                      : `版本 r${v.revision} 存在 ${v.slotConflicts.length} 处槽位冲突，暂不可导出`,
                  );
                } catch (err) {
                  setError(err instanceof Error ? err.message : "核验教案版本失败");
                } finally {
                  setLoading(false);
                }
              }}
              className="rounded border border-[var(--color-border)] px-2 py-1 text-xs disabled:opacity-50"
            >
              核验已保存版本
            </button>
            {(["student", "teacher"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={!semesterId || savedRevision === 0 || loading || !confirmation}
                onClick={async () => {
                  if (!semesterId || !selectedSessionId) return;
                  setLoading(true);
                  setError("");
                  const secret = confirmation;
                  setConfirmation("");
                  try {
                    const resp = await fetch("/api/b4/lesson-prep/actions", {
                      method: "POST",
                      headers: { "Content-Type": "application/json", "X-ST-Teacher-Confirmation": secret },
                      body: JSON.stringify({
                        action: "export",
                        semesterId,
                        targetSessionId: selectedSessionId,
                        mode,
                        revision: savedRevision,
                      }),
                    });
                    if (!resp.ok) {
                      const errData = await resp.json().catch(() => ({}));
                      throw new Error(errData.error || "导出讲义失败");
                    }
                    const blob = await resp.blob();
                    const url = URL.createObjectURL(blob);
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = `lesson-${selectedSessionId}-${mode}-r${savedRevision}.docx`;
                    link.click();
                    URL.revokeObjectURL(url);
                    setStatusMessage(`已导出${mode === "student" ? "学生版（无答案）" : "教师版（含解析）"} Word 讲义`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "导出失败");
                  } finally {
                    setLoading(false);
                  }
                }}
                className="rounded border border-[var(--color-border)] px-2 py-1 text-xs disabled:opacity-50"
              >
                {mode === "student" ? "导出学生版 .docx" : "导出教师版 .docx"}
              </button>
            ))}
          </div>

          {statusMessage && <p className="rounded bg-emerald-500/10 p-2 text-emerald-700">{statusMessage}</p>}

          </>}
          <p className="opacity-75">
            备选池：{result.preview.lesson.backupCandidates.length} 题 · 版本过期槽位：{result.preview.lesson.staleSlots.length} 个 · 当前已保存修订：{savedRevision > 0 ? `r${savedRevision}` : "未保存"}
          </p>
        </div>
      )}
    </section>
  );
}
