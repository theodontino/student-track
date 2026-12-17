"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { Button, Select, StatusBanner, Textarea } from "@/components/ui";
import {
  TRANSCRIPT_MAX_CHARS,
  transcriptEventLabels,
  transcriptFactLabels,
  type TranscriptAnalysis,
  type TranscriptDraftDetail,
  type TranscriptEdits,
  type TranscriptFactsSnapshot,
  type TranscriptStudent,
  type TranscriptWorkspace,
} from "@/lib/classroom-transcript";
import { RecordingIntake } from "./RecordingIntake";
import styles from "./transcript-analysis-panel.module.css";

export const TRANSCRIPT_TEXT_FILE_MAX_BYTES = 1_048_576;

type Props = { sessionId: string; onConfirmed?: () => void | Promise<void> };
type PendingAction = "workspace" | "history" | "file" | "analysis" | "save" | "review" | null;
type Operation = { id: number; controller: AbortController };

export function transcriptTextFileError(file: Pick<File, "name" | "size">): string | null {
  if (!file.name.toLowerCase().endsWith(".txt")) return "只支持单个 .txt 文件。";
  if (file.size > TRANSCRIPT_TEXT_FILE_MAX_BYTES) return "TXT 文件超过 1 MiB 上限，请缩短内容后再选择。";
  return null;
}

function copyEdits(analysis: TranscriptAnalysis, students: TranscriptStudent[]): TranscriptEdits {
  const currentStudentIds = new Set(students.map((student) => student.id));
  return {
    lessonFacts: analysis.lessonFacts.map((fact) => ({ ...fact, quote: { ...fact.quote } })),
    studentEvents: analysis.studentEvents.map((event) => {
      const belongsToCurrentRoster = event.studentId !== null && currentStudentIds.has(event.studentId);
      return {
        ...event,
        quote: { ...event.quote },
        studentId: belongsToCurrentRoster ? event.studentId : null,
        selected: belongsToCurrentRoster ? event.selected : false,
      };
    }),
  };
}

function draftSummary(draft: TranscriptDraftDetail): TranscriptWorkspace["drafts"][number] {
  return { id: draft.id, status: draft.status, state: draft.analysis.state, createdAt: draft.createdAt };
}

function statusLabel(status: string, state: TranscriptAnalysis["state"]): string {
  if (status === "confirmed") return "已确认";
  if (status === "rejected") return "已拒绝";
  if (state === "analyzing") return "分析中";
  if (state === "failed") return "分析未完成";
  return "待教师复核";
}

function draftOptionLabel(draft: TranscriptWorkspace["drafts"][number]): string {
  const date = new Date(draft.createdAt);
  const time = Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString();
  return `${time} · ${statusLabel(draft.status, draft.state)}`;
}

function selectedItems(edits: TranscriptEdits): Array<{ key: string; label: string }> {
  return [
    ...edits.lessonFacts.filter((fact) => fact.selected).map((fact) => ({ key: `fact:${fact.kind}:${fact.text}`, label: `${transcriptFactLabels[fact.kind]}：${fact.text}` })),
    ...edits.studentEvents.filter((event) => event.selected).map((event) => ({ key: `event:${event.kind}:${event.studentId ?? event.studentName}:${event.text}`, label: `${transcriptEventLabels[event.kind]}${event.studentName ? `（${event.studentName}）` : ""}：${event.text}` })),
  ];
}

export function compareTranscriptCandidates(current: TranscriptFactsSnapshot | null, edits: TranscriptEdits) {
  if (!current) return { added: [] as string[], removed: [] as string[] };
  const before = selectedItems({ lessonFacts: current.lessonFacts, studentEvents: current.studentEvents });
  const after = selectedItems(edits);
  const beforeKeys = new Set(before.map((item) => item.key));
  const afterKeys = new Set(after.map((item) => item.key));
  return {
    added: after.filter((item) => !beforeKeys.has(item.key)).map((item) => item.label),
    removed: before.filter((item) => !afterKeys.has(item.key)).map((item) => item.label),
  };
}

class TranscriptApiError extends Error {}

function isCanceled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function apiPath(sessionId: string) {
  return `/api/sessions/${encodeURIComponent(sessionId)}/transcript`;
}

function TranscriptAnalysisPanelForSession({ sessionId, onConfirmed }: Props) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [workspace, setWorkspace] = useState<TranscriptWorkspace | null>(null);
  const [draft, setDraft] = useState<TranscriptDraftDetail | null>(null);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [rawText, setRawText] = useState("");
  const [fileName, setFileName] = useState("");
  const [edits, setEdits] = useState<TranscriptEdits | null>(null);
  const [savedEdits, setSavedEdits] = useState<TranscriptEdits | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rejectPrompt, setRejectPrompt] = useState(false);
  const activeOperationRef = useRef<Operation | null>(null);
  const operationSequenceRef = useRef(0);
  const mountedRef = useRef(false);
  const fileReadSequenceRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileReadSequenceRef.current += 1;
      operationSequenceRef.current += 1;
      activeOperationRef.current?.controller.abort();
      activeOperationRef.current = null;
    };
  }, []);

  const operationIsCurrent = (operation: Operation) => mountedRef.current && activeOperationRef.current?.id === operation.id;

  function startOperation(action: Exclude<PendingAction, null>): Operation {
    activeOperationRef.current?.controller.abort();
    const operation = { id: ++operationSequenceRef.current, controller: new AbortController() };
    activeOperationRef.current = operation;
    setPending(action);
    setError("");
    setNotice("");
    return operation;
  }

  function finishOperation(operation: Operation) {
    if (!operationIsCurrent(operation)) return;
    activeOperationRef.current = null;
    setPending(null);
  }

  async function requestJson<T>(operation: Operation, url: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, cache: "no-store", signal: operation.controller.signal });
    } catch (cause) {
      if (isCanceled(cause) || !operationIsCurrent(operation)) throw new DOMException("Request canceled", "AbortError");
      throw new TranscriptApiError("暂时无法连接逐字稿服务，请稍后重试。");
    }
    let body: unknown;
    try { body = await response.json(); } catch { body = null; }
    if (!operationIsCurrent(operation)) throw new DOMException("Request canceled", "AbortError");
    if (!response.ok) {
      const message = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "逐字稿操作失败，请稍后重试。";
      throw new TranscriptApiError(message);
    }
    if (body === null) throw new TranscriptApiError("服务返回了无法读取的结果，请稍后重试。");
    return body as T;
  }

  function showRequestError(cause: unknown, fallback: string) {
    if (isCanceled(cause) || !mountedRef.current) return;
    setError(cause instanceof TranscriptApiError ? cause.message : fallback);
  }

  function installDraft(nextDraft: TranscriptDraftDetail, students: TranscriptStudent[]) {
    const nextEdits = copyEdits(nextDraft.analysis, students);
    setDraft(nextDraft);
    setSelectedDraftId(nextDraft.id);
    setEdits(nextEdits);
    setSavedEdits(nextEdits);
    setRejectPrompt(false);
  }

  function installWorkspace(nextWorkspace: TranscriptWorkspace, prefillRawText: boolean) {
    setWorkspace(nextWorkspace);
    if (nextWorkspace.draft) installDraft(nextWorkspace.draft, nextWorkspace.students);
    else {
      setDraft(null);
      setSelectedDraftId("");
      setEdits(null);
      setSavedEdits(null);
      setRejectPrompt(false);
    }
    if (prefillRawText && nextWorkspace.draft) {
      setRawText(nextWorkspace.draft.rawText);
      setFileName("");
    }
  }

  async function loadWorkspace() {
    const operation = startOperation("workspace");
    try {
      const result = await requestJson<TranscriptWorkspace>(operation, apiPath(sessionId));
      installWorkspace(result, true);
    } catch (cause) {
      showRequestError(cause, "读取本课逐字稿失败，请重试。");
    } finally {
      finishOperation(operation);
    }
  }

  function toggleExpanded() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (!workspace && pending === null) void loadWorkspace();
  }

  async function selectDraft(event: ChangeEvent<HTMLSelectElement>) {
    return openDraft(event.target.value);
  }
  async function openDraft(draftId:string){
    setSelectedDraftId(draftId);
    setRejectPrompt(false);
    if (!draftId) {
      setDraft(null);
      setEdits(null);
      setSavedEdits(null);
      return;
    }
    const operation = startOperation("history");
    setDraft(null);
    setEdits(null);
    setSavedEdits(null);
    try {
      const result = await requestJson<TranscriptWorkspace>(operation, `${apiPath(sessionId)}?draftId=${encodeURIComponent(draftId)}`);
      if (!result.draft) throw new TranscriptApiError("没有找到这份逐字稿，请刷新历史列表。");
      setWorkspace(result);
      installDraft(result.draft, result.students);
    } catch (cause) {
      showRequestError(cause, "读取这份逐字稿失败，请重试。");
    } finally {
      finishOperation(operation);
    }
  }

  async function readTextFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = "";
    setError("");
    setNotice("");
    if (files.length !== 1) {
      setError("一次只能选择一个 .txt 文件。");
      return;
    }
    const file = files[0];
    const fileError = transcriptTextFileError(file);
    if (fileError) {
      setError(fileError);
      setFileName("");
      return;
    }
    const readId = ++fileReadSequenceRef.current;
    setPending("file");
    try {
      const text = await file.text();
      if (readId !== fileReadSequenceRef.current || !mountedRef.current) return;
      if (text.length > TRANSCRIPT_MAX_CHARS) {
        setError(`TXT 内容超过 ${TRANSCRIPT_MAX_CHARS.toLocaleString()} 个字符上限，请缩短后再使用。`);
        setFileName("");
        return;
      }
      setRawText(text);
      setFileName(file.name);
      setError("");
    } catch {
      if (readId === fileReadSequenceRef.current && mountedRef.current) setError("无法读取此 TXT 文件，请重新选择。");
    } finally {
      if (readId === fileReadSequenceRef.current && mountedRef.current) setPending(null);
    }
  }

  async function analyzeTranscript() {
    if (!rawText.trim()) {
      setError("请先粘贴或选择逐字稿原文。");
      return;
    }
    if (rawText.length > TRANSCRIPT_MAX_CHARS) {
      setError(`逐字稿超过 ${TRANSCRIPT_MAX_CHARS.toLocaleString()} 个字符上限，请缩短内容后再分析。`);
      return;
    }
    const operation = startOperation("analysis");
    try {
      const result = await requestJson<TranscriptDraftDetail>(operation, apiPath(sessionId), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rawText }),
      });
      if (!operationIsCurrent(operation)) return;
      installDraft(result, workspace?.students ?? []);
      setWorkspace((current) => current ? {
        ...current,
        draft: result,
        drafts: [draftSummary(result), ...current.drafts.filter((item) => item.id !== result.id)],
      } : current);
      if (result.analysis.state === "failed") setNotice("原文已保存为失败草案，可以检查模型配置后重新分析；本课既有课堂记录没有改变。");
      else if (result.analysis.state === "ready" && result.analysis.lessonFacts.length === 0 && result.analysis.studentEvents.length === 0) setNotice("没有从这份原文中提取到可确认事实；本课不会因此新增课堂记录。");
    } catch (cause) {
      showRequestError(cause, "分析没有完成，原文仍保留在输入框中，可以重试。");
    } finally {
      finishOperation(operation);
    }
  }

  async function saveEdits() {
    if (!draft || !edits) return;
    const operation = startOperation("save");
    try {
      const result = await requestJson<TranscriptDraftDetail>(operation, apiPath(sessionId), {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draftId: draft.id, edits }),
      });
      if (!operationIsCurrent(operation)) return;
      installDraft(result, workspace?.students ?? []);
      setWorkspace((current) => current ? {
        ...current,
        draft: result,
        drafts: current.drafts.map((item) => item.id === result.id ? draftSummary(result) : item),
      } : current);
      setNotice("本稿修改已保存。确认前可以继续调整。");
    } catch (cause) {
      showRequestError(cause, "保存修改失败，请重试。");
    } finally {
      finishOperation(operation);
    }
  }

  async function reloadWorkspace(operation: Operation): Promise<boolean> {
    try {
      const result = await requestJson<TranscriptWorkspace>(operation, apiPath(sessionId));
      installWorkspace(result, false);
      return true;
    } catch (cause) {
      if (isCanceled(cause)) throw cause;
      setNotice(cause instanceof TranscriptApiError ? cause.message : "本课操作已完成，但逐字稿视图暂未刷新。重新打开面板可查看最新状态。");
      return false;
    }
  }

  async function reviewDraft(action: "confirm" | "reject") {
    if (!draft || !edits) return;
    const operation = startOperation("review");
    setRejectPrompt(false);
    let reviewSucceeded = false;
    try {
      await requestJson<unknown>(operation, "/api/review", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftId: draft.id, action, edits }),
      });
      reviewSucceeded = true;
      await reloadWorkspace(operation);
      if (action === "confirm" && operationIsCurrent(operation)) {
        try {
          await onConfirmed?.();
        } catch {
          if (operationIsCurrent(operation)) setNotice("逐字稿已确认，但课次上下文没有刷新成功。可重新打开本课工作台查看。");
        }
      } else if (action === "reject" && operationIsCurrent(operation)) {
        setNotice("这份草案已标记为不采用；本课当前已确认结果没有改变。");
      }
    } catch (cause) {
      if (reviewSucceeded && isCanceled(cause)) return;
      showRequestError(cause, action === "confirm" ? "确认失败，请检查本稿状态后重试。" : "未能标记为不采用，请重试。");
    } finally {
      finishOperation(operation);
    }
  }

  function updateFact(index: number, patch: Partial<TranscriptEdits["lessonFacts"][number]>) {
    setEdits((current) => current ? ({ ...current, lessonFacts: current.lessonFacts.map((fact, itemIndex) => itemIndex === index ? { ...fact, ...patch } : fact) }) : current);
  }

  function updateEvent(index: number, patch: Partial<TranscriptEdits["studentEvents"][number]>) {
    setEdits((current) => current ? ({ ...current, studentEvents: current.studentEvents.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) }) : current);
  }

  const isCurrentDraft = Boolean(draft && workspace?.current?.draftId === draft.id);
  const currentDraftId = workspace?.current?.draftId ?? null;
  const hasStaleBase = Boolean(draft && draft.status === "pending" && draft.analysis.state === "ready" && (draft.analysis.baseDraftId ?? null) !== currentDraftId);
  const editable = Boolean(draft && edits && draft.status === "pending" && draft.analysis.state === "ready" && !isCurrentDraft && !hasStaleBase);
  const isDirty = Boolean(edits && savedEdits && JSON.stringify(edits) !== JSON.stringify(savedEdits));
  const selectedCount = edits ? edits.lessonFacts.filter((fact) => fact.selected).length + edits.studentEvents.filter((item) => item.selected).length : 0;
  const selectedUnassignedEvent = Boolean(edits?.studentEvents.some((item) => item.selected && !item.studentId));
  const canConfirm = editable && !isDirty && !isCurrentDraft && selectedCount > 0 && !selectedUnassignedEvent && pending === null;
  const canReject = Boolean(draft && draft.status === "pending" && !isDirty && pending === null);
  const overLimit = rawText.length > TRANSCRIPT_MAX_CHARS;

  return <section className={styles.panel} data-testid="transcript-analysis-panel">
    <button className={styles.toggle} type="button" aria-label="课堂逐字稿（当前班）" aria-expanded={expanded} aria-controls={panelId} onClick={toggleExpanded}>
      <span><strong>课堂逐字稿（当前班）</strong><small>仅绑定当前正常课次与班级名单</small></span>
      <span className={styles.toggleMark} aria-hidden="true">{expanded ? "收起 −" : "展开 +"}</span>
    </button>
    {expanded && <div className={styles.body} id={panelId}>
      {pending === "workspace" && <p className={styles.inlineStatus} role="status">正在读取本课逐字稿…</p>}
      {error && <StatusBanner tone="danger">{error}</StatusBanner>}
      {notice && <StatusBanner tone="info">{notice}</StatusBanner>}
      {workspace && <p className={styles.scope}>当前范围：{workspace.session.className || "当前班"} · 课次 {workspace.session.code}</p>}

      <RecordingIntake sessionId={sessionId} disabled={!!pending} open={id=>{if(!edits||JSON.stringify(edits)===JSON.stringify(savedEdits)||confirm("切换草稿会放弃未保存修改，继续？"))void openDraft(id)}}/>
      <div className={styles.privacyNote}>
        分析时，逐字稿原文和必要的学生姓名会交给当前系统默认 LLM；数据可能离开本机。只提交用于本课整理且你有权处理的内容。
      </div>

      <section className={styles.inputCard} aria-label="逐字稿原文输入">
        <div className={styles.sectionHeading}><div><h3>准备原文</h3><p>支持粘贴或选择单个 TXT。原文会保存在本机草案中，不进入页面恢复数据。</p></div><span>{rawText.length.toLocaleString()} / {TRANSCRIPT_MAX_CHARS.toLocaleString()} 字符</span></div>
        <label className={styles.fieldLabel} htmlFor={`${panelId}-source`}>粘贴课堂逐字稿</label>
        <Textarea id={`${panelId}-source`} aria-label="粘贴课堂逐字稿" rows={7} value={rawText} disabled={pending !== null} onChange={(event) => { setRawText(event.target.value); setFileName(""); setError(""); }} placeholder="粘贴本课课堂逐字稿…" />
        {fileName && <small className={styles.fileStatus}>已读取本地文件：{fileName}（文件名不会上传）</small>}
        <div className={styles.inputActions}>
          <label className={styles.filePicker}>选择单个 .txt 文件<input aria-label="选择单个 .txt 文件" type="file" accept=".txt,text/plain" disabled={pending !== null} onChange={(event) => void readTextFile(event)} /></label>
          <span>文件上限 1 MiB；原文上限 {TRANSCRIPT_MAX_CHARS.toLocaleString()} 字符。</span>
        </div>
        {overLimit && <p className={styles.fieldError} role="alert">逐字稿超过字符上限，请缩短后再分析。</p>}
        <div className={styles.analysisAction}>
          <Button onClick={() => void analyzeTranscript()} disabled={pending !== null || !rawText.trim() || overLimit}>
            {pending === "analysis" ? "分析中…" : "分析逐字稿"}
          </Button>
          {draft?.analysis.state === "failed" && <small>重新分析会建立一份新草案；失败原文仍保留在历史中。</small>}
        </div>
      </section>

      {workspace?.current && <CurrentTranscript snapshot={workspace.current} />}

      {workspace && workspace.drafts.length > 0 && <div className={styles.history}>
        <label htmlFor={`${panelId}-history`}>逐字稿历史</label>
        <Select id={`${panelId}-history`} aria-label="逐字稿历史" value={selectedDraftId} disabled={pending !== null} onChange={(event) => void selectDraft(event)}>
          <option value="">选择一份历史草案</option>
          {workspace.drafts.map((item) => <option key={item.id} value={item.id}>{draftOptionLabel(item)}</option>)}
        </Select>
      </div>}

      {pending === "history" && <p className={styles.inlineStatus} role="status">正在打开这份历史逐字稿…</p>}

      {draft && <section className={styles.analysisCard} aria-label="逐字稿分析结果">
        <header className={styles.resultHeader}>
          <div><h3>候选事实与学生事件</h3><p>{draft.sessionCode} · {new Date(draft.createdAt).toLocaleString()} · {statusLabel(draft.status, draft.analysis.state)}</p></div>
          <span className={draft.analysis.state === "failed" ? styles.statusFailed : draft.status === "confirmed" ? styles.statusConfirmed : styles.statusPending}>{statusLabel(draft.status, draft.analysis.state)}</span>
        </header>

        {draft.analysis.state === "analyzing" && <p className={styles.inlineStatus} role="status">这份草案尚无完整分析。如果上次分析中断，可以用原文重新分析或标记为不采用。</p>}
        {draft.analysis.state === "failed" && <StatusBanner tone="warning">{draft.analysis.error || "分析未完成。原文仍在本机草案中，可以放入上方输入框后重新分析。"}</StatusBanner>}
        {draft.analysis.state === "ready" && edits && <>
          {draft.status === "confirmed" || isCurrentDraft ? <StatusBanner tone="info">这份逐字稿结果已确认，只能查看。再次确认不会重复写入。</StatusBanner> : null}
          {draft.status === "rejected" && <StatusBanner tone="info">这份草案已标记为不采用，不能修改或再次确认。</StatusBanner>}
          {hasStaleBase && <StatusBanner tone="warning">本课已有更新的逐字稿结果。这份草案基于旧版本，不能确认；可将原文填入输入框后重新分析。</StatusBanner>}
          {isDirty && <StatusBanner tone="warning">有未保存修改。请先保存，再确认或标记为不采用。</StatusBanner>}
          {selectedUnassignedEvent && <StatusBanner tone="warning">有已勾选的学生事件尚未绑定当前班学生。请指定学生，或取消采用该项。</StatusBanner>}
          {selectedCount === 0 && <StatusBanner tone="warning">当前没有勾选候选；至少采用一条事实或学生事件后才能确认。</StatusBanner>}
          {draft.analysis.lessonFacts.length === 0 && draft.analysis.studentEvents.length === 0 && <div className={styles.emptyCandidates}>没有从这份原文提取到可确认事实；不会因此新增评分、考勤、任务或课堂记录。</div>}

          {edits.lessonFacts.length > 0 && <section className={styles.candidateSection} aria-label="课堂事实候选列表">
            <h4>本课内容</h4>
            {edits.lessonFacts.map((fact, index) => <fieldset className={styles.candidate} key={fact.id} disabled={!editable || pending !== null}>
              <legend>候选课堂事实 {index + 1}</legend>
              <label className={styles.adoptChoice}><input type="checkbox" checked={fact.selected} onChange={(event) => updateFact(index, { selected: event.target.checked })} />采用此项</label>
              <span className={styles.kind}>{transcriptFactLabels[fact.kind]}</span>
              <label className={styles.fieldLabel}>内容<Textarea aria-label="内容" rows={2} maxLength={2000} value={fact.text} onChange={(event) => updateFact(index, { text: event.target.value })} /></label>
              <Quote quote={fact.quote} />
            </fieldset>)}
          </section>}

          {edits.studentEvents.length > 0 && <section className={styles.candidateSection} aria-label="学生事件候选列表">
            <h4>明确提到的学生事件</h4>
            {edits.studentEvents.map((item, index) => {
              const selectedStudent = workspace?.students.find((student) => student.id === item.studentId);
              return <fieldset className={styles.candidate} key={item.id} disabled={!editable || pending !== null}>
                <legend>学生事件候选 {index + 1}</legend>
                <label className={styles.adoptChoice}><input type="checkbox" checked={item.selected} onChange={(event) => updateEvent(index, { selected: event.target.checked })} />采用此项</label>
                <span className={styles.kind}>{transcriptEventLabels[item.kind]}</span>
                <label className={styles.fieldLabel}>绑定当前班学生<Select aria-label="绑定当前班学生" value={item.studentId ?? ""} onChange={(event) => {
                  const student = workspace?.students.find((entry) => entry.id === event.target.value);
                  updateEvent(index, { studentId: student?.id ?? null, studentName: student?.name ?? "" });
                }}>
                  <option value="">待指定学生</option>
                  {(workspace?.students ?? []).map((student) => <option key={student.id} value={student.id}>{student.name} · {student.studentId}</option>)}
                </Select></label>
                {selectedStudent ? <small className={styles.studentHint}>已绑定本班名单中的 {selectedStudent.name}（{selectedStudent.studentId}）</small> : item.studentName ? <small className={styles.studentHint}>原文提及：{item.studentName} · 尚未绑定当前班名单</small> : null}
                <label className={styles.fieldLabel}>内容<Textarea aria-label="内容" rows={2} maxLength={2000} value={item.text} onChange={(event) => updateEvent(index, { text: event.target.value })} /></label>
                <Quote quote={item.quote} />
              </fieldset>;
            })}
          </section>}

          {workspace?.current && draft.status === "pending" && !isCurrentDraft && <TranscriptDiff current={workspace.current} edits={edits} />}
        </>}

          {draft.status === "pending" && !isCurrentDraft && <div className={styles.reviewActions}>
            <div><strong>{selectedCount} 项已勾选</strong><small>{hasStaleBase ? "这份草案已过期，可以标记为不采用；重新分析后才能确认。" : isDirty ? "保存修改后才能确认。" : "确认只替换本课以前由逐字稿确认的结果，其他课堂记录来源保持原样。"}</small></div>
            <div className={styles.buttons}>
              <Button variant="secondary" onClick={() => void saveEdits()} disabled={pending !== null || !editable || !isDirty}>{pending === "save" ? "保存中…" : "保存本稿修改"}</Button>
              <Button onClick={() => void reviewDraft("confirm")} disabled={!canConfirm}>确认采用并替换本课逐字稿结果</Button>
              {!rejectPrompt ? <Button variant="ghost" onClick={() => setRejectPrompt(true)} disabled={!canReject}>不采用这份逐字稿</Button> : <div className={styles.rejectPrompt}>
                <p>只会标记这份草案为不采用，不会修改本课当前已确认结果。</p>
                <Button variant="danger" onClick={() => void reviewDraft("reject")} disabled={!canReject}>确认不采用此稿</Button>
                <Button variant="ghost" onClick={() => setRejectPrompt(false)} disabled={pending !== null}>取消</Button>
              </div>}
            </div>
          </div>}
        <details className={styles.rawPreview}>
          <summary>查看这份草案原文</summary>
          <pre>{draft.rawText}</pre>
          <p>“用此原文重新分析”只会填入上方输入框，不会自动开始分析。</p>
          <Button variant="secondary" uiSize="sm" onClick={() => { setRawText(draft.rawText); setFileName(""); setNotice("原文已填入输入框。点击“分析逐字稿”后才会创建新草案。"); }}>用此原文重新分析</Button>
        </details>
      </section>}
    </div>}
  </section>;
}

function Quote({ quote }: { quote: TranscriptAnalysis["lessonFacts"][number]["quote"] }) {
  return <div className={styles.quoteBlock}>
    <small>原文引用 · 第 {quote.start + 1}–{quote.end} 个字符</small>
    <blockquote>{quote.text}</blockquote>
  </div>;
}

function CurrentTranscript({ snapshot }: { snapshot: TranscriptFactsSnapshot }) {
  const facts = snapshot.lessonFacts.filter((fact) => fact.selected);
  const events = snapshot.studentEvents.filter((item) => item.selected);
  return <details className={styles.currentResult}>
    <summary>本课当前已确认的逐字稿结果 <span>{facts.length + events.length} 项</span></summary>
    {facts.length + events.length === 0 ? <p>当前没有逐字稿确认结果。</p> : <ul>
      {facts.map((fact) => <li key={fact.id}>{transcriptFactLabels[fact.kind]}：{fact.text}</li>)}
      {events.map((item) => <li key={item.id}>{transcriptEventLabels[item.kind]}{item.studentName ? `（${item.studentName}）` : ""}：{item.text}</li>)}
    </ul>}
  </details>;
}

function TranscriptDiff({ current, edits }: { current: TranscriptFactsSnapshot; edits: TranscriptEdits }) {
  const diff = compareTranscriptCandidates(current, edits);
  if (!diff.added.length && !diff.removed.length) return <p className={styles.noDiff}>与本课当前确认结果相同。</p>;
  return <details className={styles.diff}>
    <summary>与本课当前确认结果相比：新增 {diff.added.length} 项，移除 {diff.removed.length} 项</summary>
    <ul>
      {diff.added.map((item, index) => <li key={`added-${index}`}><strong>新增：</strong>{item}</li>)}
      {diff.removed.map((item, index) => <li key={`removed-${index}`}><strong>移除：</strong>{item}</li>)}
    </ul>
    <small>按类型、学生和内容比较；修改一项文字会显示为移除旧项并新增一项。</small>
  </details>;
}

export function TranscriptAnalysisPanel(props: Props) {
  return <TranscriptAnalysisPanelForSession key={props.sessionId} {...props} />;
}

export default TranscriptAnalysisPanel;
