"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, EmptyState, Input, LoadingState, Select, StatusBanner } from "@/components/ui";
import { requestJson, downloadFile } from "@/lib/api-client";
import { deriveAssessmentA, metricDescriptors, metricEnabled, sessionDisplayLabel, type SessionSemantics } from "@/lib/session-semantics";
import type { CheckpointAssessmentHistory, CheckpointAssessmentInput, CheckpointAssessmentResponse, SaveCheckpointAssessmentsResult } from "@/services/checkpoint-assessment-service";

type AssessmentDraft = { status: "" | CheckpointAssessmentInput["assessmentStatus"]; raw: string; max: string };

function initialDraft(row: CheckpointAssessmentResponse["roster"][number]): AssessmentDraft {
  return { status: row.assessmentStatus ?? "", raw: row.rawScore == null ? "" : String(row.rawScore), max: row.maxScore == null ? "" : String(row.maxScore) };
}
function draftKey(draft: AssessmentDraft) {
  return JSON.stringify(draft.status === "RECORDED" ? draft : { status: draft.status });
}
function previewA(draft: AssessmentDraft) {
  if (draft.status !== "RECORDED" || !draft.raw.trim() || !draft.max.trim()) return null;
  try { return deriveAssessmentA(Number(draft.raw), Number(draft.max)); } catch { return null; }
}

export function CheckpointAssessmentHistoryList({ records }: { records: CheckpointAssessmentHistory[] }) {
  return <div aria-label="成绩历史">{records.map((record) => {
    const config = record.sessionConfigSnapshot ? JSON.parse(record.sessionConfigSnapshot) as SessionSemantics : undefined;
    const status = record.assessmentStatus === "RECORDED" ? `${record.rawScore} / ${record.maxScore}`
      : record.assessmentStatus === "ABSENT" ? "缺考"
        : record.assessmentStatus === "NOT_COLLECTED" ? "未收集"
          : record.scoreA === null ? "未录入" : "仅有 A 评价";
    return <p key={record.id}>{new Date(record.archivedAt).toLocaleString("zh-CN")} · {config ? `${sessionDisplayLabel(config)} · ${metricDescriptors(config).A} · ` : ""}{status} · A {metricEnabled(config, "A") ? record.scoreA ?? "未录入" : "N/A（原值保留）"}</p>;
  })}</div>;
}

export function CheckpointAssessmentDialog({ sessionId, onClose, onSaved }: { sessionId: string; onClose: () => void; onSaved?: () => void | Promise<void> }) {
  const [data, setData] = useState<CheckpointAssessmentResponse | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AssessmentDraft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [maxPreset, setMaxPreset] = useState("");
  const [historyStudentId, setHistoryStudentId] = useState("");
  const endpoint = `/api/sessions/${encodeURIComponent(sessionId)}/assessments`;
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await requestJson<CheckpointAssessmentResponse>(endpoint, { signal });
      if (signal?.aborted) return;
      setData(result);
      setDrafts(Object.fromEntries(result.roster.map((row) => [row.id, initialDraft(row)])));
    } catch (reason) {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "读取原始成绩失败");
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [endpoint]);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);

  const changed = data?.roster.filter((row) => row.editable && drafts[row.id] && draftKey(drafts[row.id]) !== draftKey(initialDraft(row))) ?? [];
  const enabled = data && metricEnabled(data.session, "A");
  function update(id: string, patch: Partial<AssessmentDraft>) {
    setNotice("");
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  }
  function close() {
    if (saving) return;
    if (changed.length && !window.confirm("有尚未保存的成绩修改，确定放弃并关闭吗？")) return;
    onClose();
  }
  function prefill() {
    if (!Number.isFinite(Number(maxPreset)) || Number(maxPreset) <= 0) { setError("预填满分必须大于 0"); return; }
    setError("");
    setDrafts((current) => Object.fromEntries(Object.entries(current).map(([id, draft]) => [id,
      data?.roster.some((row) => row.id === id && row.editable) && !draft.max && (draft.status === "" || draft.status === "RECORDED") ? { ...draft, max: maxPreset } : draft,
    ])));
    setNotice("只预填了空白满分，未保存。每名学生仍可修改；未录入得分的学生不会被当作零分。");
  }
  async function save() {
    setError(""); setNotice("");
    const results: CheckpointAssessmentInput[] = [];
    for (const row of changed) {
      const draft = drafts[row.id];
      if (!draft.status) continue;
      if (draft.status === "RECORDED" && previewA(draft) === null) {
        setError(`${row.name}：请填写完整原始得分与满分；满分大于 0，得分在 0 与满分之间。`);
        return;
      }
      results.push({ studentId: row.id, assessmentStatus: draft.status,
        rawScore: draft.status === "RECORDED" ? Number(draft.raw) : null,
        maxScore: draft.status === "RECORDED" ? Number(draft.max) : null });
    }
    if (!results.length) return;
    setSaving(true);
    try {
      const saved = await requestJson<SaveCheckpointAssessmentsResult>(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ results }) });
      setNotice(`已保存 ${saved.updated} 名学生的成绩；修改前的记录已保留在历史中。`);
      await load();
      await onSaved?.();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存原始成绩失败，请重试"); }
    finally { setSaving(false); }
  }
  async function exportResults() {
    if (!data) return;
    setError("");
    try { await downloadFile(`${endpoint}?format=xlsx`, `checkpoint-${data.session.code}.xlsx`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "导出成绩失败"); }
  }

  return <Dialog open title="检查点原始成绩" size="wide" onClose={close}>
    <div className="dialog-form">
      {error && <StatusBanner tone="danger">{error}{!data && <Button variant="ghost" onClick={() => void load()}>重试</Button>}</StatusBanner>}
      {notice && <StatusBanner tone="success">{notice}</StatusBanner>}
      {loading ? <LoadingState label="正在读取检查点成绩…" /> : data && <>
        <p><strong>{sessionDisplayLabel(data.session)}</strong> · {data.session.date} · {data.session.class?.name ?? data.session.class?.code ?? "全校"}</p>
        <p className="dialog-form__hint">保存原始得分和每名学生的满分，A 自动折算为 0–5 分。缺考、未收集不等于零分；不同学校试卷不作难度校准或排名。</p>
        {!enabled && <StatusBanner tone="warning">本检查点的 A 已关闭。原始成绩保留，仅供查看；请先在“显示与指标”中启用 A 后再修改。</StatusBanner>}
        <fieldset disabled={saving} className="min-w-0">
          <div className="flex flex-wrap items-end gap-3 mb-4">
            <label>批量预填满分<Input aria-label="批量预填满分" disabled={!enabled} type="number" min="0" step="any" value={maxPreset} onChange={(event) => setMaxPreset(event.target.value)} placeholder="例如 120" /></label>
            <Button variant="secondary" disabled={!enabled} onClick={prefill}>仅填空白满分</Button>
          </div>
          {!data.roster.length ? <EmptyState title="当前检查点没有学生" /> : <div className="semester-session-table-wrap"><table className="semester-session-table">
            <thead><tr><th>学生</th><th>测评状态</th><th>原始得分</th><th>满分</th><th>派生 A</th><th>历史</th></tr></thead>
            <tbody>{data.roster.map((row) => {
              const draft = drafts[row.id];
              if (!draft) return null;
              return <tr key={row.id}>
                <td>{row.name}<small>{row.studentId}</small>{!row.editable && <small>历史记录 · 只读</small>}{row.assessmentStatus === null && row.scoreA !== null && <small>原有 A：{row.scoreA}，不反推原始分</small>}</td>
                <td><Select aria-label={`${row.name}测评状态`} disabled={!enabled || !row.editable} value={draft.status} onChange={(event) => {
                  const status = event.target.value as AssessmentDraft["status"];
                  update(row.id, { status, ...(status !== "RECORDED" ? { raw: "", max: "" } : {}) });
                }}><option value="" disabled={row.assessmentStatus !== null}>尚未设置</option><option value="RECORDED">已录入</option><option value="NOT_COLLECTED">未收集</option><option value="ABSENT">缺考</option></Select></td>
                <td><Input aria-label={`${row.name}原始得分`} type="number" step="any" min="0" value={draft.raw} disabled={!enabled || !row.editable || draft.status === "ABSENT" || draft.status === "NOT_COLLECTED"} onChange={(event) => update(row.id, { raw: event.target.value, status: "RECORDED" })} /></td>
                <td><Input aria-label={`${row.name}满分`} type="number" step="any" min="0" value={draft.max} disabled={!enabled || !row.editable || draft.status === "ABSENT" || draft.status === "NOT_COLLECTED"} onChange={(event) => update(row.id, { max: event.target.value, status: "RECORDED" })} /></td>
                <td>{!enabled ? "N/A" : draft.status === "" ? row.scoreA ?? "未录入" : previewA(draft) ?? "—"}</td>
                <td><Button variant="ghost" uiSize="sm" onClick={() => setHistoryStudentId(historyStudentId === row.id ? "" : row.id)}>历史 {row.history.length}</Button></td>
              </tr>;
            })}</tbody>
          </table></div>}
        </fieldset>
        {changed.some((row) => row.assessmentStatus === "RECORDED" && drafts[row.id].status !== "RECORDED") && <StatusBanner tone="warning">改为缺考或未收集会清空本次原始成绩和派生 A；旧成绩保留在历史中。</StatusBanner>}
        {historyStudentId && <CheckpointAssessmentHistoryList records={data.roster.find((row) => row.id === historyStudentId)?.history ?? []} />}
        <div className="dialog-form__actions">
          <Button variant="secondary" disabled={saving || changed.length > 0} onClick={() => void exportResults()}>导出成绩</Button>
          <Button variant="secondary" disabled={saving} onClick={close}>关闭</Button>
          <Button disabled={saving || !enabled || !changed.length} onClick={() => void save()}>{saving ? "正在保存…" : `保存成绩（${changed.length}）`}</Button>
        </div>
      </>}
    </div>
  </Dialog>;
}
