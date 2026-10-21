"use client";

import { useEffect, useState } from "react";
import { Button, Dialog, LoadingState, Select, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import { sessionDisplayLabel, type SessionSemantics } from "@/lib/session-semantics";
import type { FeedbackScriptLibraryResponse } from "@/lib/feedback-script-library";
import type { LessonFeedbackMaterial } from "@/lib/feedback-materials";

interface SessionMaterial {
  linkedGroupLessonId: string | null;
  selection: "unselected" | "snapshot" | "explicit_none";
  material: LessonFeedbackMaterial | null;
}

export function SessionMaterialDialog({ session, library, onClose }: {
  session: SessionSemantics & { id: string; code: string };
  library: FeedbackScriptLibraryResponse;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState<SessionMaterial | null>(null);
  const [choice, setChoice] = useState("keep");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    requestJson<SessionMaterial>(`/api/sessions/${session.id}/common-material`, { signal: controller.signal })
      .then(setCurrent)
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取材料失败"); });
    return () => controller.abort();
  }, [session.id, refresh]);

  async function save() {
    setSaving(true);
    setError("");
    try {
      const body = choice === "inherit" ? { selection: "inherit" }
        : { lessonNumber: choice === "none" ? null : Number(choice.slice("library:".length)) };
      await requestJson(`/api/sessions/${session.id}/common-material`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存材料选择失败"); }
    finally { setSaving(false); }
  }

  return <Dialog open title="本课材料" onClose={() => { if (!saving) onClose(); }}>
    <div className="dialog-form">
      <p><strong>{sessionDisplayLabel(session)}</strong> · {session.code}</p>
      {error && <StatusBanner tone="danger">{error}<Button variant="ghost" onClick={() => setRefresh((value) => value + 1)}>重新读取</Button></StatusBanner>}
      {!current && !error && <LoadingState label="正在读取本课材料…" />}
      {current && <>
        <p>当前：{current.selection === "explicit_none" ? "明确不使用材料" : current.linkedGroupLessonId ? "使用关联共同课材料" : current.material ? current.material.lessonTitle || "已保存本课材料" : "尚未选择材料"}</p>
        <label>本课材料选择<Select aria-label="本课材料选择" value={choice} onChange={(event) => setChoice(event.target.value)} disabled={saving}>
          <option value="keep">保持当前选择</option>
          <option value="none">本课明确不使用材料（清空本课选择）</option>
          {current.linkedGroupLessonId ? <option value="inherit">使用关联共同课材料</option> : (library.library?.entries ?? []).map((entry) => <option key={entry.lessonNumber} value={`library:${entry.lessonNumber}`}>学期材料第 {entry.lessonNumber} 课{entry.topic ? ` · ${entry.topic}` : ""}</option>)}
        </Select></label>
        <StatusBanner tone={choice === "none" ? "warning" : "info"}>只修改当前课次。不会清空学期材料、共同课材料或其他班级的选择，已经生成的反馈保持不变。清空后不会自动重新套用材料；需要时可重新选择。</StatusBanner>
        {current.linkedGroupLessonId && <p className="dialog-form__hint">如需修改共享内容，请到班级组的共同课材料中编辑；这里仅控制本课是否使用。</p>}
      </>}
      <div className="dialog-form__actions"><Button variant="secondary" disabled={saving} onClick={onClose}>取消</Button><Button disabled={saving || !current || choice === "keep"} onClick={() => void save()}>{saving ? "保存中…" : "保存本课材料选择"}</Button></div>
    </div>
  </Dialog>;
}
