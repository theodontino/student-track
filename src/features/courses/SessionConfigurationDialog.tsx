"use client";

import { useState } from "react";
import { Button, Dialog, Input, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import { disabledDimensions, metricDescriptors, METRIC_DIMENSIONS, sessionDisplayLabel, type MetricDimension, type SessionSemantics } from "@/lib/session-semantics";

export function SessionConfigurationDialog({ session, onClose, onSaved }: {
  session: SessionSemantics & { id: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState(session.displayLabel ?? "");
  const [disabled, setDisabled] = useState<MetricDimension[]>(disabledDimensions(session));
  const [descriptors, setDescriptors] = useState(metricDescriptors(session));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setSaving(true);
    setError("");
    try {
      await requestJson(`/api/sessions/${encodeURIComponent(session.id)}/configuration`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayLabel: label.trim() || null, disabledMetrics: disabled, metricDescriptors: descriptors }),
      });
      onSaved();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败，请重试"); }
    finally { setSaving(false); }
  }
  return <Dialog open title="课次显示与指标" onClose={() => { if (!saving) onClose(); }}>
    <div className="dialog-form">
      <p>{session.type === "CHECKPOINT" ? "检查点 · 不占授课编号" : `稳定授课编号：${session.lessonNumber ?? "—"}`}</p>
      <label>显示名称<Input aria-label="课次显示名称" value={label} maxLength={120} placeholder={sessionDisplayLabel({ ...session, displayLabel: null })} onChange={(event) => setLabel(event.target.value)} /></label>
      <p className="dialog-form__hint">改名不会改变绑定。关闭指标后按 N/A 处理，保留原值；重新启用即可恢复使用。</p>
      {METRIC_DIMENSIONS.map((dimension) => <div key={dimension}>
        <label><input type="checkbox" checked={!disabled.includes(dimension)} disabled={saving || (session.type === "CHECKPOINT" && dimension === "D")} onChange={(event) => setDisabled((current) => event.target.checked ? current.filter((item) => item !== dimension) : [...current, dimension])} /> 启用 {dimension}</label>
        <Input aria-label={`${dimension} 本次含义`} maxLength={80} value={descriptors[dimension]} onChange={(event) => setDescriptors((current) => ({ ...current, [dimension]: event.target.value }))} />
      </div>)}
      <p className="dialog-form__hint">指标说明只解释本次含义，不改变 ABCD 分类。实时统计按新配置计算；已经生成的反馈保持原快照。</p>
      {error && <StatusBanner tone="danger">{error}</StatusBanner>}
      <div className="dialog-form__actions"><Button variant="secondary" disabled={saving} onClick={onClose}>取消</Button><Button disabled={saving} onClick={() => void save()}>{saving ? "正在保存…" : "保存配置"}</Button></div>
    </div>
  </Dialog>;
}
