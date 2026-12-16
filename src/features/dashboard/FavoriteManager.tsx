"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Settings2, Trash2, X } from "lucide-react";
import type { StudentListItem } from "@/features/students/types";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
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
  const [roster, setRoster] = useState<StudentListItem[]>();
  const [personId, setPersonId] = useState("");
  const [size, setSize] = useState(sizes[0]);
  const tiles = workspaceState?.tiles ?? [];
  const firstEmpty = Array.from({ length: 13 }, (_, i) => i).find(i => !indices.includes(i));
  const page = target ?? (index >= 0 ? index : indices[0] ?? 0);
  const rows = tiles.filter(t => t.tabIndex === page);
  const selected = classes.find(c => c.id === classId) ?? classes[0];
  const period = semesters.find(s => s.id === semesterId);
  const term = period?.name;
  const members = roster?.filter(person => person.classId === selected?.id) ?? [];
  const person = members.find(row => row.id === personId);
  async function readStudents() {
    setError("");
    setBusy(true);
    try {
      setRoster(await requestJson<StudentListItem[]>("/api/students?"+new URLSearchParams({semesterId,scope:"active"})));
    } catch {
      setError("未能读取在读学生，请重试");
    } finally {
      setBusy(false);
    }
  }
  function add() {
    if (!selected) return;
    const title = (person ? person.name+" · " : "") + selected.name + " · " + (term ?? "班级概览");
    const query = person ? {
      queryId:"b4.pop.student_live",scopeParams:{semesterId,classId:selected.id,studentId:person.id,
        from:period?.startDate?.slice(0,10),through:period?.endDate?.slice(0,10)}
    } : {queryId:"b4.metrics.overview",scopeParams:{semesterId,classIds:[selected.id]}};
    void save({ action:"pin_tile", tile:{tabIndex:page,width:Number(size[0]),height:Number(size[2]),title,...query} });
  }
  const position = indices.indexOf(page);

  async function save(body: { action:string; tile?:{queryId:string;scopeParams:object;tabIndex:number;width:number;height:number;title:string}; [key:string]:unknown }, next = page) {
    setBusy(true);
    setError("");
    try {
      if (body.tile) {
        const { definition } = await requestJson<{definition:ReportDefinition}>("/api/b4/reports/query", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({queryId:body.tile.queryId,params:body.tile.scopeParams}),
        });
        if (definition.mode !== "live") throw new Error("仅能收藏可实时刷新的报表");
      }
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
      setTarget(undefined); setRemove(""); setError(""); setPersonId(""); setRoster(undefined); dialog?.showModal();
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
        <h3>添加实时报告 · {term}</h3>
        {selected ? <div>
          <select aria-label="收藏班级" value={selected.id} onChange={e => {setClassId(e.target.value); setPersonId("");}}>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select aria-label="报表尺寸" value={size} onChange={e => setSize(e.target.value)}>
            {sizes.map(v => <option key={v}>{v}</option>)}
          </select>
          <button className={styles.add} onClick={add}><Plus size={15} />添加</button>
        </div> : <p>当前学期暂无可选班级</p>}
        {selected && <div>
          {roster ?
            <select aria-label="收藏对象" value={personId} onChange={e=>setPersonId(e.target.value)}>
              <option value="">全班 · 实时指标</option>
              {members.map(item=><option value={item.id} key={item.id}>{item.name} · {item.studentId}</option>)}
            </select> :
            <><span>全班 · 实时指标</span><button onClick={readStudents}>选择学生画像</button></>}
          {roster && !members.length && <small>本班暂无在读学生</small>}
        </div>}
        {error && <p role="alert" className={styles.remove}>{error}</p>}
      </fieldset>
    </dialog>
  </>;
}
