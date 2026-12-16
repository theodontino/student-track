"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, CalendarRange, Search } from "lucide-react";
import styles from "./Academic.module.css";
import { Button, Dialog, EmptyState, ErrorState, LoadingState, PageHeader, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import { SemesterDialog } from "./SemesterDialog";

interface Semester { id: string; name: string; startDate: string; endDate: string; sessionCount: number; }
interface RecycleItem { kind: "semester" | "class"; id: string; name: string; deletedAt: string; purgeAt: string; daysRemaining: number; restorable?: boolean; semester?: { id: string; name: string; deletedAt: string | null }; }
interface RecycleBin { retentionDays: number; semesters: RecycleItem[]; classes: RecycleItem[]; }

export default function SemestersWorkspace() {
  const [search, setSearch] = useState("");
  const [semesters, setSemesters] = useState<Semester[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [recycleBin, setRecycleBin] = useState<RecycleBin | null>(null);
  const [recycleMessage, setRecycleMessage] = useState("");
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      void requestJson("/api/recycle-bin/purge-expired", { method: "POST" }).catch(() => undefined);
      setSemesters(await requestJson<Semester[]>("/api/semesters"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "加载学期失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRecycleBin = useCallback(async () => {
    setRecycleMessage("");
    try { setRecycleBin(await requestJson<RecycleBin>("/api/recycle-bin")); }
    catch (reason) { setRecycleMessage(reason instanceof Error ? reason.message : "读取回收站失败"); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function openRecycleBin() {
    setRecycleOpen(true);
    await loadRecycleBin();
  }

  async function restore(item: RecycleItem) {
    setRestoringId(item.id);
    setRecycleMessage("");
    try {
      await requestJson(`/api/${item.kind === "semester" ? "semesters" : "classes"}/${encodeURIComponent(item.id)}/restore`, { method: "POST" });
      await Promise.all([loadRecycleBin(), load()]);
    } catch (reason) {
      setRecycleMessage(reason instanceof Error ? reason.message : "恢复失败");
    } finally {
      setRestoringId(null);
    }
  }

  if (loading) return <LoadingState label="正在加载学期…" />;
  if (error) return <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />;
  const recycleItems = recycleBin ? [...recycleBin.semesters, ...recycleBin.classes] : [];
  const query = search.trim().toLowerCase();
  const rows = semesters.filter(item => [item.name,item.startDate,item.endDate].join(" ").toLowerCase().includes(query));
  return <div className={styles.workspace}>
    <PageHeader title="学期 / 课次" actions={<div className={styles.actions}><Button variant="secondary" onClick={() => void openRecycleBin()}>回收站</Button><Button onClick={() => setDialogOpen(true)}>新建学期</Button></div>} />
    <div className={styles.toolbar}>
      <label><Search size={15}/><input type="search" aria-label="搜索学期" value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索学期或日期"/></label>
      <span>共 {rows.length} 个学期</span>
    </div>
    {semesters.length === 0
      ? <EmptyState title="暂无学期" description="新建学期后即可开始管理课次。" action={<Button onClick={() => setDialogOpen(true)}>新建第一个学期</Button>} />
      : !rows.length ? <EmptyState title="未找到匹配学期" /> :
      <div className={styles.list}>
        <div className={styles.listHeader}><span>学期</span><span>教学周期</span><span>授课次数</span><span>研究</span></div>
        {rows.map(item=><div key={item.id} className={styles.term}>
          <Link href={"/semesters/"+encodeURIComponent(item.id)}><CalendarRange size={16}/>{item.name}</Link>
          <span>{item.startDate} — {item.endDate}</span><b>{item.sessionCount} 课次</b>
          <Link href={"/dashboard/classes?"+new URLSearchParams({semesterId:item.id})}>班级<ArrowUpRight size={13}/></Link>
        </div>)}
      </div>}
    <SemesterDialog open={dialogOpen} onClose={() => setDialogOpen(false)} onSaved={(semester) => setSemesters((current) => [semester as Semester, ...current])} />
    <Dialog open={recycleOpen} title="回收站" onClose={() => setRecycleOpen(false)}>
      <div className="dialog-form">
        <p className="dialog-form__hint">班级和学期可在 30 天内恢复。到期项目会先备份数据库，再永久清除。</p>
        {recycleMessage && <StatusBanner tone="danger">{recycleMessage}</StatusBanner>}
        {!recycleBin ? <LoadingState label="正在读取回收站…" /> : recycleItems.length === 0 ? <EmptyState title="回收站为空" /> : <div className="recycle-bin-list">
          {recycleItems.map((item) => <div className="recycle-bin-item" key={`${item.kind}:${item.id}`}>
            <div><strong>{item.name}</strong><small>{item.kind === "semester" ? "学期" : `班级 · ${item.semester?.name ?? ""}`} · 剩余 {item.daysRemaining} 天</small></div>
            <Button uiSize="sm" variant="secondary" disabled={restoringId !== null || item.restorable === false} onClick={() => void restore(item)}>{item.restorable === false ? "先恢复学期" : restoringId === item.id ? "恢复中…" : "恢复"}</Button>
          </div>)}
        </div>}
        <div className="dialog-form__actions"><Button variant="secondary" onClick={() => setRecycleOpen(false)}>关闭</Button></div>
      </div>
    </Dialog>
  </div>;
}
