"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState, PageHeader, Select } from "@/components/ui";
import {
  B4LessonPrepSlice,
  type LessonPrepSessionOption,
  type SelectionSnapshotOption,
} from "@/features/b4-ui/B4LessonPrepSlice";
import { workspacePanel } from "./workspace-links";
import { useCommand } from "@/features/dashboard/CommandContext";
import { B5LedgerAndApprovalPanels } from "@/features/b4-ui/B5LedgerAndApprovalPanels";
import { HomeFavoriteGrid } from "@/features/b4-ui/HomeFavoriteGrid";
import { StudentPopOverview, type StudentPopOverviewProps } from "@/features/b4-ui/StudentPopOverview";

import { requestJson } from "@/lib/api-client";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import { type HomeTab } from "@/lib/b4-ui/home-grid";

type SemesterRow = { id: string; name: string; startDate: string; endDate: string };
type ClassRow = { id: string; code: string; name: string };
type StudentRow = { id: string; name: string; classId: string | null };

type LiveMeta = { dataFingerprint: string; asOf: number; ruleVersion: string };
type MetricsQueryResponse = { queryId: "b4.metrics.overview"; definition: ReportDefinition; liveMeta: LiveMeta };
type PopQueryResponse = {
  queryId: "b4.pop.student_live";
  popProps: StudentPopOverviewProps;
  definition: ReportDefinition;
  liveMeta: LiveMeta;
};
type PrepSourcesResponse = {
  sessions: LessonPrepSessionOption[];
  selectionSnapshots: SelectionSnapshotOption[];
};
export function B4ReadOnlyWorkspace() {
  const [panel, setPanel] = useState("all");
  useEffect(() => {
    const sync = () => {
      const value = workspacePanel(window.location.hash) ?? new URLSearchParams(window.location.search).get("panel");
      setPanel(value && ["teaching","students","classes","business","approvals"].includes(value) ? value : "all");
    };
    // Next can navigate between fragments without remounting the workspace.
    // Keep the active forms mounted when only the visible panel changes.
    function navigate(event:MouseEvent){
      if(event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.defaultPrevented)return;
      const link=event.target instanceof Element?event.target.closest("a"):null;
      if(!link||link.target||link.origin!==location.origin||link.pathname!==location.pathname)return;
      const next=new URL(link.href);
      const current=new URL(location.href);
      if(!next.hash&&!next.searchParams.has("panel"))return;
      for(const key of ["semesterId","classId","studentId"]){
        const requested=next.searchParams.get(key);
        if(requested&&requested!==current.searchParams.get(key))return;
      }
      event.preventDefault();
      current.hash=next.hash;
      const panel=next.searchParams.get("panel");
      if(panel)current.searchParams.set("panel",panel);
      else current.searchParams.delete("panel");
      if (current.href !== location.href) window.history.pushState(null,"",current.href);
      sync();
      window.dispatchEvent(new Event("st-scope-change"));
      requestAnimationFrame(()=>{
        const target=document.getElementById(current.hash.slice(1));
        if(target instanceof HTMLDetailsElement) target.open = true;
        if(target)target.scrollIntoView({block:"start"});
        else document.getElementById("main-content")?.scrollTo(0,0);
      });
    }
    sync();
    document.addEventListener("click",navigate,true);
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange",sync);
    window.addEventListener("st-workspace-nav",sync);
    return () => {document.removeEventListener("click",navigate,true);window.removeEventListener("hashchange",sync);window.removeEventListener("popstate", sync);window.removeEventListener("st-workspace-nav",sync)};
  }, []);
  function selectPanel(value: string) {
    const url = new URL(window.location.href);
    if (value === "all") url.searchParams.delete("panel"); else url.searchParams.set("panel", value);
    url.hash = "";
    window.history.pushState(null, "", url);
    setPanel(value);
    window.dispatchEvent(new Event("st-scope-change"));
  }
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semesterId, setSemesterId] = useState("");
  const [semestersReady, setSemestersReady] = useState(false);
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [loadedSemesterId,setLoadedSemesterId]=useState("");
  const [classId, setClassId] = useState("");
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [studentId, setStudentId] = useState("");
  const { workspaceState, reload, alerts, clock } = useCommand();
  const [pinStatus, setPinStatus] = useState("");

  const [size,setSize]=useState("2x1");
  const [targetTab, setTargetTab] = useState(0);
  const [activeTab, setActiveTab] = useState("tab-metrics");
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [favorites, setFavorites] = useState<Record<string, {definition: ReportDefinition; liveMeta: LiveMeta}>>({});


  useEffect(() => {
    function changed() { setRefresh(value => value + 1); }
    window.addEventListener("b5-data-changed", changed);
    return () => window.removeEventListener("b5-data-changed", changed);
  }, []);

  const tiles = workspaceState?.tiles;
  useEffect(() => {
    const controller = new AbortController();
    const selected = tiles?.filter(tile => activeTab === `saved-${tile.tabIndex}`) ?? [];
    Promise.all(selected.map(async tile => {
      try {
        const result = await requestJson<{ definition: ReportDefinition; liveMeta: LiveMeta }>("/api/b4/reports/query", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ queryId: tile.queryId, params: tile.scopeParams }),
        });
        return [tile.id, result] as const;
      } catch {
        return null;
      }
    })).then(rows => {
      if (!controller.signal.aborted) setFavorites(Object.fromEntries(rows.filter(row => row !== null)));
    });
    return () => controller.abort();
  }, [tiles, activeTab]);

  async function updateWorkspace(body: Record<string, unknown>, success: string) {
    if (saving) return;
    setSaving(true);
    try {
      await requestJson("/api/b4/workspace/state", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (body.action === "pin_tile") setActiveTab(`saved-${targetTab}`);
      setPinStatus(success); reload();
      setRefresh(value => value + 1);
    } catch (err) {
      setPinStatus(err instanceof Error ? err.message : "工作台保存失败");
    } finally {
      setSaving(false);
    }
  }

  const [failedReports, setFailedReports] = useState<string[]>([]);
  const [metricsResult, setMetricsResult] = useState<MetricsQueryResponse | null>(null);
  const [popResult, setPopResult] = useState<PopQueryResponse | null>(null);
  const [prepSources, setPrepSources] = useState<PrepSourcesResponse>({ sessions: [], selectionSnapshots: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const paramSem = sp.get("semesterId") ?? "";
    const paramCls = sp.get("classId") ?? "";
    const paramStu = sp.get("studentId") ?? "";
    let cancelled = false;

    requestJson<SemesterRow[]>("/api/semesters")
      .then((list) => {
        if (cancelled) return;
        setSemesters(list);
        const picked = list.find((s) => s.id === paramSem)?.id ?? list[0]?.id ?? "";
        setSemesterId(picked);
        if (paramCls) setClassId(paramCls);
        if (paramStu) setStudentId(paramStu);
        setSemestersReady(true);
        if (!picked) setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "读取学期失败");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!semesterId) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    setMetricsResult(null);
    setPopResult(null);

    Promise.all([
      requestJson<{ classes: ClassRow[] }>(`/api/semesters/${encodeURIComponent(semesterId)}`),
      requestJson<StudentRow[]>(`/api/students?semesterId=${encodeURIComponent(semesterId)}`),
    ])
      .then(([semDetail, stuList]) => {
        if (cancelled) return;
        const clsList = semDetail.classes ?? [];
        setClasses(clsList);
        setLoadedSemesterId(semesterId);
        setStudents(stuList);
        // Preserve an explicit empty class. Without a class, prefer the student's
        // membership, then the first populated class in the semester.
        const memberClass = stuList.find(s => s.id === studentId)?.classId;
        const populated = new Set(stuList.map(s => s.classId));
        const resolvedClassId = clsList.find(c => c.id === classId)?.id
          ?? clsList.find(c => c.id === memberClass)?.id
          ?? clsList.find(c => populated.has(c.id))?.id
          ?? clsList[0]?.id ?? "";
        setClassId(resolvedClassId);
        const matchingStu =
          stuList.find((s) => s.id === studentId && (!resolvedClassId || s.classId === resolvedClassId)) ??
          stuList.find((s) => s.classId === resolvedClassId);
        setStudentId(matchingStu?.id ?? "");
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "读取班级与学生失败");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [semesterId]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeSemester = useMemo(
    () => semesters.find((s) => s.id === semesterId) ?? null,
    [semesters, semesterId],
  );

  useEffect(() => {
    if (!semestersReady || !semesterId || loadedSemesterId!==semesterId || !activeSemester) return;
    if (!classes.length) {
      setMetricsResult(null);
      setPopResult(null);
      setPrepSources({ sessions: [], selectionSnapshots: [] });
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");

    const metricsReq = requestJson<MetricsQueryResponse>("/api/b4/reports/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queryId: "b4.metrics.overview",
        params: { semesterId, classIds: classes.map((c) => c.id) },
      }),
    });

    const popReq =
      classId && studentId
        ? requestJson<PopQueryResponse>("/api/b4/reports/query", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              queryId: "b4.pop.student_live",
              params: {
                semesterId,
                classId,
                studentId,
                from: activeSemester.startDate,
                through: activeSemester.endDate,
              },
            }),
          })
        : Promise.resolve(null);

    const prepSourcesReq = requestJson<PrepSourcesResponse>(
      `/api/b4/lesson-prep/preview?semesterId=${encodeURIComponent(semesterId)}${classId ? `&classId=${encodeURIComponent(classId)}` : ""}`,
    );

    Promise.allSettled([metricsReq, popReq, prepSourcesReq])
      .then(([metrics, pop, sources]) => {
        if (cancelled) return;
        setMetricsResult(metrics.status === "fulfilled" ? metrics.value : null);
        setPopResult(pop.status === "fulfilled" ? pop.value : null);
        setPrepSources(sources.status === "fulfilled" ? sources.value : { sessions: [], selectionSnapshots: [] });
        setFailedReports([
          ...(metrics.status === "rejected" ? ["实时概览"] : []),
          ...(pop.status === "rejected" ? ["学生概览"] : []),
          ...(sources.status === "rejected" ? ["备课材料"] : []),
        ]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [semestersReady, semesterId, loadedSemesterId, classes, classId, studentId, activeSemester, refresh]);

  const { tabs, reportsById, liveMetaByReportId } = useMemo(() => {
    const builtTabs: HomeTab[] = [];
    const rMap: Record<string, ReportDefinition> = {};
    const mMap: Record<string, LiveMeta> = {};

    if (metricsResult?.definition) {
      const def = metricsResult.definition;
      rMap[def.id] = def;
      mMap[def.id] = metricsResult.liveMeta;
      builtTabs.push({
        tabId: "tab-metrics",
        title: "实时概览",
        placements: [
          { placementId: "pl-metrics", reportId: def.id, mode: "live", layoutSize: def.layoutSize, title: def.title },
        ],
      });
    }
    if (popResult?.definition) {
      const def = popResult.definition;
      rMap[def.id] = def;
      mMap[def.id] = popResult.liveMeta;
      builtTabs.push({
        tabId: "tab-pop",
        title: "学生 POP",
        placements: [
          { placementId: "pl-pop", reportId: def.id, mode: "live", layoutSize: def.layoutSize, title: def.title },
        ],
      });
    }
    for (const tile of tiles ?? []) {
      const tabId = `saved-${tile.tabIndex}`;
      let tab = builtTabs.find(t => t.tabId === tabId);
      if (!tab) {
        tab = { tabId, title: `收藏 ${tile.tabIndex + 1}`, placements: [] };
        builtTabs.push(tab);
      }
      // Different scopes may legitimately return the same report definition id.
      const reportId = `tile-${tile.id}`;
      const layoutSize = `${tile.width}x${tile.height}` as const;
      tab.placements.push({ placementId: tile.id, reportId, title: tile.title, layoutSize,
        mode: "live", slotIndex: tile.slotIndex });
      const result = favorites[tile.id];
      if (result?.definition.mode === "live") {
        rMap[reportId] = { ...result.definition, id: reportId, title: tile.title, layoutSize };
        mMap[reportId] = result.liveMeta;
      }
    }
    return { tabs: builtTabs, reportsById: rMap, liveMetaByReportId: mMap };
  }, [metricsResult, popResult, tiles, favorites]);

  const filteredStudents = useMemo(
    () => (classId ? students.filter((s) => s.classId === classId) : students),
    [students, classId],
  );

  const resources=workspaceState?.resources;

  const presentation=workspaceState?.presentation;
  const flags=[
    ...(alerts?.studentRisks??[]).map(r=>({key:JSON.stringify([semesterId,r.studentId,r.level,r.lastActivityAt,r.signals.map(s=>s.type)]),title:r.studentName+" · "+r.signals.map(s=>s.label).join(" / "),evidence:r.signals.map(s=>s.evidence).join("；"),href:"/students/"+encodeURIComponent(r.studentId)})),
    ...(workspaceState?.outlinerFeed.commitments??[]).filter(c=>c.dueAt!==null&&c.dueAt<clock).map(c=>({key:"due:"+c.id+":"+c.dueAt,title:"承诺到期 · "+c.title,evidence:c.meta,href:"/students/"+encodeURIComponent(c.studentId)})),
  ];
  const scopedTaskText = JSON.stringify({operation:"rc_report",semesterId,classId,...(studentId?{studentId}:{})});

  function copyScopedTask() {
    void navigator.clipboard?.writeText(scopedTaskText).catch(() => setPinStatus("复制失败"));
  }

  useEffect(() => {
    if (loading || !semesterId || loadedSemesterId !== semesterId || error) return;
    const url = new URL(window.location.href);
    url.searchParams.set("semesterId",semesterId);
    for (const [key,value] of Object.entries({classId,studentId})) {
      if(value) url.searchParams.set(key,value);
      else url.searchParams.delete(key);
    }
    if(url.href !== window.location.href) window.history.replaceState(null,"",url.href);
    window.dispatchEvent(new Event("st-scope-change"));
    if(!url.hash) return;
    const scroll = () => {
      const el = document.getElementById(url.hash.slice(1));
      if(el instanceof HTMLDetailsElement) el.open = true;
      if(el) el.scrollIntoView({block:"start"});
      return !!el;
    };
    if(scroll()) return;
    const observer = new MutationObserver(()=>{ if(scroll()) observer.disconnect(); });
    observer.observe(document.getElementById("main-content")!, {subtree:true,childList:true});
    const timer=window.setTimeout(()=>observer.disconnect(),5000);
    return ()=>{observer.disconnect();clearTimeout(timer);};
  }, [loading,semesterId,classId,studentId,loadedSemesterId,error,panel]);

  return (
    <div className="mx-auto max-w-7xl space-y-4 command-workspace" data-panel={panel}>
      {resources&&<details className="rounded border px-3 py-2 text-xs">
        <summary>全库 · 题目 {resources.total}　待核反馈 {resources.feedback}　待办 {resources.pending}　已完成 {resources.completed}　当前关注 {flags.length}</summary>
        <p className="py-2">截至 {new Date(resources.asOf).toLocaleString()} · 当前有版本的题目 · 有效语义标注 {resources.annotated}/{resources.total||"不适用"} · 教师来源标注 {resources.teacher}/{resources.total||"不适用"}（独立核实结果见题库）</p>
        <div className="flex flex-wrap gap-3"><Link href="/questions/library">查看题库证据</Link><Link href="/feedback">打开反馈计划</Link><Link href="#rc-operations">操作轨迹</Link></div>
        <p className="py-2">以下是学期关注信号与简表中的到期承诺。处理标记不修改原始事实，不改变评价。</p>
        {flags.map(f=>{const previous=presentation?.alerts.find(a=>a.key===f.key);const deferred=previous?.state==="deferred"&&previous.at+86400000>clock;
          return <details key={f.key} className="border-t py-1"><summary>{f.title} · {deferred?"暂缓一天":previous?.state==="handled"?"已处理":previous?.state==="false_positive"?"已标误报":previous?.state==="seen"?"已看":"待看"}</summary>
            <p>{f.evidence}</p><Link className="underline" href={f.href}>核对学生记录</Link>
            {Object.entries({seen:"已看",deferred:"暂缓一天",false_positive:"误报",handled:"已处理"}).map(([state,label])=><button className="ml-2 rounded border px-2 py-1" key={state} disabled={saving} onClick={()=>updateWorkspace({action:"presentation",patch:{alert:{key:f.key,state}}},"已更新处理标记")}>{label}</button>)}
          </details>;})}
      </details>}
      <PageHeader
        title="教学与学生工作台"
        description="实时看板与教学简表。正式写入需教师确认，外部消息由教师手动发送。"
        context={
          <div className="flex flex-wrap gap-2">
            <label className="text-xs font-medium">
              学期
              <Select
                aria-label="选择学期"
                value={semesterId}
                onChange={(e) => {setLoading(true);setLoadedSemesterId("");setClasses([]);setStudents([]);setClassId("");setStudentId("");setMetricsResult(null);setPopResult(null);setSemesterId(e.target.value);}}
                className="mt-1"
              >
                {semesters.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="text-xs font-medium">
              班级
              <Select
                aria-label="选择班级"
                value={classId}
                onChange={(e) => {
                  const nextClass = e.target.value;
                  setLoading(true);setPopResult(null);setClassId(nextClass);
                  const first = students.find((s) => s.classId === nextClass);
                  setStudentId(first?.id ?? "");
                }}
                className="mt-1"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.code}
                  </option>
                ))}
              </Select>
            </label>
            <label className="text-xs font-medium">
              学生
              <Select
                aria-label="选择学生"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="mt-1"
              >
                {filteredStudents.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        }
      />

      <nav aria-label="工作台分区" className="flex flex-wrap gap-2">
        {[["all", "全部"], ["teaching", "教学"], ["students", "学生"], ["classes","班级"],["business", "客户与续班"],["approvals","审批与清算"]].map(([value, label]) => (
          <button key={value} type="button" aria-current={panel === value ? "page" : undefined} onClick={() => selectPanel(value)} className="rounded border px-3 py-1 text-sm aria-[current=page]:font-bold">{label}</button>
        ))}
      </nav>
      {loading ? (
        <LoadingState label="正在加载教学指标与学生概览…" />
      ) : error ? (
        <ErrorState message={error} />
      ) : (
        <div className="space-y-6">
            {failedReports.length > 0 && (
              <p role="alert" className="text-sm">
                {failedReports.join("、")}读取失败。<button type="button" className="underline" onClick={() => setRefresh(v => v + 1)}>重新读取报表</button>
              </p>
            )}
            <div style={{display: panel !== "all" && panel !== "teaching" ? "none" : undefined}} className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="opacity-75">
                已持久化实时收藏卡片：{workspaceState?.tiles.length ?? 0} 张（实时刷新，不固化班级学生名单）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {pinStatus && <span role="status">{pinStatus}</span>}
                <button type="button" onClick={() => { reload(); setRefresh(v => v + 1); }}>刷新简表与收藏</button>
                <select aria-label="报表密度" disabled={saving} value={presentation?.density??"dashboard"} onChange={e=>updateWorkspace({action:"presentation",patch:{density:e.target.value}},"已保存密度")}>
                  <option value="chat">对话 · 宽松</option><option value="dashboard">看板 · 紧凑</option><option value="outliner">简表 · 极紧凑</option>
                </select>
                <select aria-label="生成偏好" disabled={saving} value={presentation?.preference??"auto"} onChange={e=>updateWorkspace({action:"presentation",patch:{preference:e.target.value}},"已保存展示偏好")}>
                  <option value="minimal">最小</option><option value="auto">自动</option><option value="rich">丰富</option>
                </select>
                <select aria-label="收藏尺寸" value={size} onChange={e=>setSize(e.target.value)}>
                  {["1x1","2x1","1x2","2x2"].map(v=><option key={v}>{v}</option>)}
                </select>
                <select aria-label="收藏目标页" value={targetTab} onChange={e => setTargetTab(Number(e.target.value))}>
                  {Array.from({ length: 13 }, (_, i) => <option key={i} value={i}>收藏 {i + 1}</option>)}
                </select>
                <button
                  type="button"
                  disabled={saving || !semesterId || !classId}
                  onClick={() => updateWorkspace({
                    action: "pin_tile", tile: {
                      title: `${classes.find(c => c.id === classId)?.name || "班级"} 实时指标`,
                      queryId: "b4.metrics.overview", tabIndex: targetTab,
                      scopeParams: { semesterId, classIds: [classId] }, width:Number(size[0]), height:Number(size[2]),
                    },
                  }, "已收藏到服务端实时网格")}
                  className="rounded border border-[var(--color-border)] px-2 py-1 disabled:opacity-50"
                >
                  收藏实时看板
                </button>
              </div>
            </div>
            <nav style={{display: panel !== "all" ? "none" : undefined}} aria-label="六大业务入口" className="flex flex-wrap gap-3 rounded border px-3 py-2 text-xs">
              <a className="underline" href="#b5-student-work">学生与 POP</a>
              <a className="underline" href="#b5-class-overview">班级与课堂</a>
              <a className="underline" href="#b5-teaching-tools">教学工作台</a>
              <Link className="underline" href="/questions">题库与作答矩阵</Link>
              <a className="underline" href="#b5-renewal">客户与续班</a>
              <Link className="underline" href="/system/configuration">偏好与设置</Link>
            </nav>
            <div hidden={panel !== "all" && panel !== "teaching"}>
            {!!tiles?.length&&<details className="text-xs"><summary>排列收藏页与卡片</summary>
              {tiles.map(t=><div key={t.id} className="flex flex-wrap gap-2 border-b py-2"><span>第 {t.tabIndex+1} 页 · {t.title} · {t.width}×{t.height}</span>
                {["前移","后移","整页前移","整页后移"].map((label,i)=><button type="button" className="underline" disabled={saving} key={label} onClick={()=>updateWorkspace({action:"move",id:t.id,direction:i%2?1:-1,wholeTab:i>1},"排列已保存")}>{label}</button>)}
              </div>)}
            </details>}
            <HomeFavoriteGrid presentation={presentation} tabs={tabs} reportsById={reportsById} liveMetaByReportId={liveMetaByReportId}
              activeTabId={activeTab} onSelectTab={setActiveTab}
              onRemovePlacement={activeTab.startsWith("saved-") && tabs.some(t => t.tabId === activeTab)
                ? (_, id) => updateWorkspace({ action: "remove_tile", id }, "已移除收藏")
                : undefined} /></div>
            <section hidden={panel !== "all" && panel !== "teaching"} id="b5-teaching-tools" className="rounded border p-3 space-y-2 text-xs">
              <h3 className="font-medium">教学工具</h3>
              <div className="flex flex-wrap gap-3"><Link className="underline" href="/questions">试卷分析与作答</Link><Link className="underline" href="/feedback">反馈与落实</Link><Link className="underline" href="/step-inbox">课堂证据</Link><Link className="underline" href="/report">确定性报表</Link><button type="button" className="underline" onClick={copyScopedTask}>复制教学范围给 Agent</button></div>
              <details><summary>教学方法与可信 Skill</summary>
                <p>选择教学方法，复制讨论任务。教师可以在班级政策中记录适用条件、具体步骤和复查日期。</p>
                {["VPS","断点四判据","停钉探递退","ChemReview"].map(method=><button key={method} className="mr-2 rounded border p-1" onClick={()=>navigator.clipboard.writeText(JSON.stringify({method,semesterId,classId,task:"请基于已确认教学方法与本班政策提出教学安排，列出证据、时间预算与待核实事项。缺少方法说明时不要猜测。仅讨论，不写入。"})).then(()=>setPinStatus("已复制教学安排任务"),()=>setPinStatus("无法访问剪贴板"))}>{method}</button>)}
                <h4>student-track-after-class · 版本 1 · 本地 Agent</h4>
                <p>输入为学期、班级、课次与教师选定材料。仅可在已授权班级使用 st-agent catalog 和 call。先核对名单与课次，整理材料，生成待审计划，交给教师核实。外部模型处理前说明数据去向并取得许可。产物为计划与草稿，审批、实际交付和发送另行确认。</p>
                <button className="underline" onClick={()=>navigator.clipboard.writeText(JSON.stringify({skill:"student-track-after-class",semesterId,classId,task:"仅列出本班待处理课次与阻塞，等待教师选择"})).then(()=>setPinStatus("已复制 Skill 输入"),()=>setPinStatus("无法访问剪贴板"))}>复制 Skill 输入</button>
              </details>
            </section>
            <div id="rc-prep" className="scroll-mt-24"/>
            <div hidden={panel !== "all" && panel !== "teaching"} id="lesson-prep"><B4LessonPrepSlice
              semesterId={semesterId}
              sessions={prepSources.sessions}
              selectionSnapshots={prepSources.selectionSnapshots}
            /></div>
            <div id="b5-pop" hidden={panel !== "all" && panel !== "students"}>{popResult?.popProps ? (
              <StudentPopOverview {...popResult.popProps} />
            ) : failedReports.includes("学生概览") ? null : (
              <p className="rounded border border-[var(--color-border)] p-4 text-sm opacity-75">
                当前班级暂无可选学生。
              </p>
            )}
            </div>
            <div hidden={panel === "teaching"}><B5LedgerAndApprovalPanels key={semesterId+":"+studentId} semesterId={semesterId} studentId={studentId} classId={classId} /></div>
          </div>
      )}
    </div>
  );
}
