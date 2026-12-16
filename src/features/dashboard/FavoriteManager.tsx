"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Settings2, Trash2, X } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { useCommand } from "./CommandContext";
import styles from "./FavoriteManager.module.css";

type Props = { indices: number[]; index: number; select: (value: number) => void };
const sizes = ["1×1", "2×1", "1×2", "2×2"];

export function FavoriteManager({ indices, index, select }: Props) {
  const { semesterId, semesters, classes, workspaceState, reload } = useCommand();
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState("");
  const [target, setTarget] = useState<number>();
  const [classId, setClassId] = useState("");
  const [size, setSize] = useState(sizes[0]);
  const tiles = workspaceState?.tiles ?? [];
  const firstEmpty = Array.from({ length: 13 }, (_, i) => i).find(i => !indices.includes(i));
  const page = target ?? (index >= 0 ? index : indices[0] ?? 0);
  const rows = tiles.filter(t => t.tabIndex === page);
  const selected = classes.find(c => c.id === classId) ?? classes[0];
  const term = semesters.find(s => s.id === semesterId)?.name;
  const position = indices.indexOf(page);

  async function save(body: object, next = page) {
    setBusy(true);
    setError("");
    try {
      await requestJson("/api/b4/workspace/state", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      select(next);
      reload();
      dialog?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能更新收藏，请重试");
    } finally {
      setBusy(false);
    }
  }
  function reorder(id: string, i: number, length: number, wholeTab = false) {
    return ([-1, 1] as const).map(direction => {
      const Icon = direction === -1 ? ArrowUp : ArrowDown;
      const label = (direction === -1 ? "前移" : "后移") + (wholeTab ? "整页" : "报表");
      return <button key={direction} title={label} aria-label={label}
        disabled={i + direction < 0 || i + direction >= length}
        onClick={() => save({ action: "move", id, direction, wholeTab }, wholeTab ? indices[i + direction] : page)}>
        <Icon size={15} />
      </button>;
    });
  }
  return <>
    <button onClick={() => {
      setTarget(undefined); setRemove(""); setError(""); dialog?.showModal();
    }}><Settings2 size={15} />管理收藏</button>
    <dialog className={styles.manager} ref={setDialog} aria-label="管理收藏">
      <header><h2>管理收藏</h2><button aria-label="关闭" onClick={() => dialog?.close()}><X size={18} /></button></header>
      <fieldset disabled={busy}>
        <div>
          <select aria-label="收藏页" value={page} onChange={e => { setTarget(Number(e.target.value)); setRemove(""); setError(""); }}>
            {indices.map(i => <option key={i} value={i}>收藏 {i + 1}</option>)}
            {firstEmpty !== undefined && <option value={firstEmpty}>新建收藏页 {firstEmpty + 1}</option>}
          </select>
          {rows.length > 0 && reorder(rows[0].id, position, indices.length, true)}
          <small>已占 {rows.reduce((n,t) => n + t.width*t.height, 0)} / 4 格</small>
        </div>
        {rows.map((t,i) => <div key={t.id}>
          <span>{t.title}<small>{semesters.find(v => v.id === t.scopeParams.semesterId)?.name} · {t.width}×{t.height}</small></span>
          {remove === t.id ? <>
            <button onClick={() => setRemove("")}>取消</button>
            <button className={styles.remove} onClick={() => save({ action:"remove_tile", id:t.id },
              rows.length === 1 ? indices.find(v => v !== page) ?? -2 : page)}>确认移除</button>
          </> : <>
            {reorder(t.id, i, rows.length)}
            <button aria-label={"移除" + t.title} onClick={() => setRemove(t.id)}><Trash2 size={15} /></button>
          </>}
        </div>)}
        <h3>添加实时班级概览 · {term}</h3>
        {selected ? <div>
          <select aria-label="收藏班级" value={selected.id} onChange={e => setClassId(e.target.value)}>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select aria-label="报表尺寸" value={size} onChange={e => setSize(e.target.value)}>
            {sizes.map(v => <option key={v}>{v}</option>)}
          </select>
          <button className={styles.add} onClick={() => save({ action: "pin_tile", tile: {
            tabIndex: page, width: Number(size[0]), height: Number(size[2]), title: selected.name + " · " + (term ?? "班级概览"),
            queryId: "b4.metrics.overview", scopeParams: { semesterId, classIds:[selected.id] },
          } })}><Plus size={15} />添加</button>
        </div> : <p>当前学期暂无可选班级</p>}
        {error && <p role="alert" className={styles.remove}>{error}</p>}
      </fieldset>
    </dialog>
  </>;
}
