"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState, PageHeader, Select } from "@/components/ui";
import {
  B4LessonPrepSlice,
  type LessonPrepSessionOption,
  type SelectionSnapshotOption,
} from "@/features/b4-ui/B4LessonPrepSlice";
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
      const destinations:Record<string,string>={"#b5-pop":"students","#b5-student-work":"students","#b5-class-overview":"classes","#b5-renewal":"business","#b5-commitments":"business","#b5-approvals":"approvals","#b5-teaching-tools":"teaching","#lesson-prep":"teaching"};
      const value = destinations[window.location.hash]??new URLSearchParams(window.location.search).get("panel");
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
      window.history.pushState(null,"",current);
      sync();
      window.dispatchEvent(new Event("st-scope-change"));
      requestAnimationFrame(()=>{
        const target=document.getElementById(current.hash.slice(1));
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
  const { workspaceState, reload } = useCommand();
  const [pinStatus, setPinStatus] = useState("");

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
        const resolvedClassId = clsList.find((c) => c.id === classId)?.id ?? clsList[0]?.id ?? "";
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

  useEffect(() => {
    if (loading || !semesterId || loadedSemesterId !== semesterId || error) return;
    const url = new URL(window.location.href);
    url.searchParams.set("semesterId",semesterId);
    for (const [key,value] of Object.entries({classId,studentId})) {
      if(value) url.searchParams.set(key,value);
      else url.searchParams.delete(key);
    }
    if(url.href !== window.location.href) window.history.replaceState(window.history.state,"",url);
    window.dispatchEvent(new Event("st-scope-change"));
    if(!url.hash) return;
    const scroll = () => {
      const el = document.getElementById(url.hash.slice(1));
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
                      scopeParams: { semesterId, classIds: [classId] }, width: 2, height: 1,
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
            <div hidden={panel !== "all" && panel !== "teaching"}><HomeFavoriteGrid tabs={tabs} reportsById={reportsById} liveMetaByReportId={liveMetaByReportId}
              activeTabId={activeTab} onSelectTab={setActiveTab}
              onRemovePlacement={activeTab.startsWith("saved-") && tabs.some(t => t.tabId === activeTab)
                ? (_, id) => updateWorkspace({ action: "remove_tile", id }, "已移除收藏")
                : undefined} /></div>
            <section hidden={panel !== "all" && panel !== "teaching"} id="b5-teaching-tools" className="rounded border p-3 space-y-2 text-xs">
              <h3 className="font-medium">教学工作台 · 复用现有工具</h3>
              <div className="flex flex-wrap gap-3"><Link className="underline" href="/questions">试卷分析与作答</Link><Link className="underline" href="/feedback">反馈与落实</Link><Link className="underline" href="/step-inbox">课堂证据</Link><Link className="underline" href="/report">确定性报表</Link></div>
              <p>教学方法：VPS、断点四判据、停钉探递退、ChemReview。具体步骤与 Skill 由教师维护，未登记不自动执行。</p>
            </section>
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
