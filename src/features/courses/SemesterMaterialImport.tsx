"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, downloadFile, requestJson } from "@/lib/api-client";
import { Button, Dialog, EmptyState, LoadingState, StatusBanner } from "@/components/ui";
import type {
  FeedbackScriptConflictAction,
  FeedbackScriptLibraryAppendPreview,
  FeedbackScriptLibraryResponse,
} from "@/lib/feedback-script-library";

export interface SemesterMaterialImportProps {
  semesterId: string;
  /** Pass the page's already loaded response to avoid a second GET. */
  initialLibrary?: FeedbackScriptLibraryResponse;
  compact?: boolean;
  onLibraryChange?: (response: FeedbackScriptLibraryResponse) => void;
}

type PreviewResponse = { mode: "append_preview"; preview: FeedbackScriptLibraryAppendPreview };

function summarize(value: string) {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > 90 ? `${text.slice(0, 90)}…` : text || "（空白）";
}

function conflictDetails(reason: unknown): FeedbackScriptLibraryAppendPreview | null {
  if (!(reason instanceof ApiError) || !reason.details || typeof reason.details !== "object") return null;
  const details = reason.details as { preview?: unknown };
  return details.preview && typeof details.preview === "object" ? details.preview as FeedbackScriptLibraryAppendPreview : null;
}

export function SemesterMaterialImport({ semesterId, initialLibrary, compact = false, onLibraryChange }: SemesterMaterialImportProps) {
  const [response, setResponse] = useState<FeedbackScriptLibraryResponse | null>(initialLibrary ?? null);
  const [loading, setLoading] = useState(!initialLibrary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<FeedbackScriptLibraryAppendPreview | null>(null);
  const [decisions, setDecisions] = useState<Record<number, FeedbackScriptConflictAction | "">>({});
  const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const onLibraryChangeRef = useRef(onLibraryChange);

  useEffect(() => {
    onLibraryChangeRef.current = onLibraryChange;
  }, [onLibraryChange]);

  useEffect(() => {
    if (initialLibrary) {
      setResponse(initialLibrary);
      setLoading(false);
      return;
    }
    if (!semesterId) return;
    let cancelled = false;
    setLoading(true);
    requestJson<FeedbackScriptLibraryResponse>(`/api/feedback/script-library?semesterId=${encodeURIComponent(semesterId)}`)
      .then((result) => {
        if (cancelled) return;
        setResponse(result);
        onLibraryChangeRef.current?.(result);
      })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "读取学期公共材料失败"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [initialLibrary, semesterId]);

  function clearTransientState() {
    setPreview(null);
    setDecisions({});
    if (inputRef.current) inputRef.current.value = "";
  }

  function acceptResponse(result: FeedbackScriptLibraryResponse, message: string) {
    setResponse(result);
    onLibraryChange?.(result);
    setNotice(message);
    clearTransientState();
  }

  async function previewFile(file: File) {
    setError("");
    setNotice("");
    if (file.name.split(".").pop()?.toLowerCase() !== "xlsx") {
      setError("仅支持 .xlsx 文件");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set("semesterId", semesterId);
      form.set("mode", "append_preview");
      form.set("file", file);
      const result = await requestJson<PreviewResponse>("/api/feedback/script-library", { method: "POST", body: form });
      setPreview(result.preview);
      setDecisions(Object.fromEntries(result.preview.conflicts.map((conflict) => [conflict.lessonNumber, ""])));
      if (result.preview.conflicts.length === 0) {
        await commitAppend(result.preview, {});
      }
    } catch (reason) {
      const conflict = conflictDetails(reason);
      if (conflict) {
        setPreview(conflict);
        setDecisions(Object.fromEntries(conflict.conflicts.map((item) => [item.lessonNumber, ""])));
      } else {
        setError(reason instanceof Error ? reason.message : "预览学期公共材料失败");
      }
    } finally {
      setBusy(false);
    }
  }

  async function commitAppend(target: FeedbackScriptLibraryAppendPreview, selected: Record<number, FeedbackScriptConflictAction | "">) {
    if (target.conflicts.some((conflict) => selected[conflict.lessonNumber] !== "skip" && selected[conflict.lessonNumber] !== "replace")) {
      setError("请先为每个重复课次选择跳过或替换。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const decisionsForApi = Object.fromEntries(Object.entries(selected).map(([lessonNumber, action]) => [lessonNumber, action]));
      const result = await requestJson<FeedbackScriptLibraryResponse>("/api/feedback/script-library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ semesterId, mode: "append", payload: target.incoming, decisions: decisionsForApi }),
      });
      acceptResponse(result, target.conflicts.length ? "学期公共材料已按选择追加。已有共同讲次和历史快照没有改变。" : "学期公共材料已导入。");
    } catch (reason) {
      const conflict = conflictDetails(reason);
      if (conflict) {
        setPreview(conflict);
        setDecisions(Object.fromEntries(conflict.conflicts.map((item) => [item.lessonNumber, selected[item.lessonNumber] ?? ""])));
      } else setError(reason instanceof Error ? reason.message : "追加学期公共材料失败");
    } finally {
      setBusy(false);
    }
  }

  async function replaceFromPreview(target: FeedbackScriptLibraryAppendPreview) {
    setBusy(true);
    setError("");
    try {
      const result = await requestJson<FeedbackScriptLibraryResponse>("/api/feedback/script-library", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ semesterId, mode: "replace", replaceExisting: true, payload: target.incoming }) });
      acceptResponse(result, "学期公共材料库已整体替换。已有共同讲次和历史快照没有改变。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "整体替换学期公共材料失败");
    } finally {
      setBusy(false);
    }
  }

  async function downloadTemplate() {
    setError("");
    try { await downloadFile("/api/feedback/script-library/template", "semester-common-material-template.xlsx"); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "下载导入模板失败"); }
  }

  const library = response?.library ?? null;
  return <section className={`semester-material-import${compact ? " semester-material-import--compact" : ""}`}>
    <header className="semester-detail-actions">
      {!compact && <div><strong>学期公共材料</strong><small>只追加新课次；同号课次会先预览，再逐项选择跳过或替换。</small></div>}
      <Button variant="secondary" uiSize="sm" onClick={() => void downloadTemplate()} disabled={busy}>下载导入模板</Button>
      <Button uiSize="sm" onClick={() => inputRef.current?.click()} disabled={busy}>{busy ? "处理中…" : library ? "选择文件并追加" : "导入 .xlsx"}</Button>
      <input ref={inputRef} className="semester-material-file-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { const file = event.target.files?.[0]; if (file) void previewFile(file); }} />
    </header>
    {error && <StatusBanner tone="danger">{error}</StatusBanner>}
    {notice && <StatusBanner tone="success">{notice}</StatusBanner>}
    {loading ? <LoadingState label="正在读取学期公共材料…" /> : library ? <div className="semester-material-overview"><div><span>材料库名称</span><strong>{library.name}</strong></div><div><span>更新时间</span><strong>{new Date(library.updatedAt).toLocaleString("zh-CN")}</strong></div><div><span>已识别课次</span><strong>{library.entries.length}</strong></div></div> : <EmptyState title="尚未导入学期公共材料" description="请先下载模板，按课次填写后上传 .xlsx。" />}
    <Dialog open={Boolean(preview)} title="预览追加学期公共材料" onClose={() => { if (!busy) clearTransientState(); }} size="wide">
      {preview && <div className="dialog-form">
        <StatusBanner tone={preview.conflicts.length ? "warning" : "info"}>本次文件识别到 {preview.incoming.entries.length} 个课次：新增 {preview.additions.length} 个，重复 {preview.conflicts.length} 个。确认前不会改动现有材料。</StatusBanner>
        {preview.incoming.warnings.length > 0 && <StatusBanner tone="warning"><strong>导入警告</strong><ul>{preview.incoming.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></StatusBanner>}
        {preview.additions.length > 0 && <div><strong>将追加的新课次</strong><p className="dialog-form__hint">{preview.additions.map((entry) => `第 ${entry.lessonNumber} 课${entry.topic ? ` · ${entry.topic}` : ""}`).join("、")}</p></div>}
        {preview.conflicts.length > 0 && <div className="semester-material-conflicts"><strong>重复课次，请逐项处理</strong>{preview.conflicts.map((conflict) => <fieldset key={conflict.lessonNumber}><legend>第 {conflict.lessonNumber} 课{conflict.incoming.topic ? ` · ${conflict.incoming.topic}` : ""}</legend><p>现有：{summarize(conflict.existing.groupFeedback)}</p><p>新文件：{summarize(conflict.incoming.groupFeedback)}</p><label><input type="radio" name={`material-conflict-${conflict.lessonNumber}`} checked={decisions[conflict.lessonNumber] === "skip"} disabled={busy} onChange={() => setDecisions((current) => ({ ...current, [conflict.lessonNumber]: "skip" }))} /> 保留现有材料</label><label><input type="radio" name={`material-conflict-${conflict.lessonNumber}`} checked={decisions[conflict.lessonNumber] === "replace"} disabled={busy} onChange={() => setDecisions((current) => ({ ...current, [conflict.lessonNumber]: "replace" }))} /> 用新文件替换</label></fieldset>)}</div>}
        <div className="dialog-form__actions"><Button variant="secondary" onClick={() => clearTransientState()} disabled={busy}>取消</Button>{preview.conflicts.length > 0 && <Button variant="danger" onClick={() => setReplaceConfirmOpen(true)} disabled={busy}>整体替换</Button>}<Button onClick={() => void commitAppend(preview, decisions)} disabled={busy || preview.conflicts.some((conflict) => !["skip", "replace"].includes(decisions[conflict.lessonNumber] ?? ""))}>{busy ? "保存中…" : "按选择追加"}</Button></div>
      </div>}
    </Dialog>
    <Dialog open={replaceConfirmOpen} title="确认整体替换学期公共材料" onClose={() => { if (!busy) setReplaceConfirmOpen(false); }}>
      <div className="dialog-form">
        <StatusBanner tone="danger">整体替换会删除现有材料库中未出现在本次文件里的课次；已有共同讲次、确认修订、真实课次快照和反馈计划快照不会被回写。</StatusBanner>
        <p className="dialog-form__hint">如果只是补充新课次或更新部分课次，请返回预览并按课次选择“跳过”或“用新文件替换”。</p>
        <div className="dialog-form__actions"><Button variant="secondary" onClick={() => setReplaceConfirmOpen(false)} disabled={busy}>取消</Button><Button variant="danger" onClick={() => { setReplaceConfirmOpen(false); if (preview) void replaceFromPreview(preview); }} disabled={busy || !preview}>{busy ? "替换中…" : "确认整体替换"}</Button></div>
      </div>
    </Dialog>
  </section>;
}

export default SemesterMaterialImport;
