"use client";
import { useEffect, useMemo, useState } from "react";
import { useCommand } from "@/features/dashboard/CommandContext";
import { HomeFavoriteGrid } from "./HomeFavoriteGrid";
import { StudentPopOverview,type StudentPopOverviewProps } from "./StudentPopOverview";
import { requestJson } from "@/lib/api-client";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import type { HomeTab } from "@/lib/b4-ui/home-grid";
type SemesterRow = { id: string; name: string; startDate: string; endDate: string };
type ClassRow = { id: string; code: string; name: string };


type LiveMeta = { dataFingerprint: string; asOf: number; ruleVersion: string };
type MetricsQueryResponse = { queryId: "b4.metrics.overview"; definition: ReportDefinition; liveMeta: LiveMeta };
type PopQueryResponse = {
  queryId: "b4.pop.student_live";
  popProps: StudentPopOverviewProps;
  definition: ReportDefinition;
  liveMeta: LiveMeta;

};
export function ClassResearch({semesterId, classId, studentId, classes, activeSemester}: {
  semesterId:string;classId:string;studentId:string;classes:ClassRow[];activeSemester:SemesterRow;
}) {
  const { workspaceState, reload } = useCommand();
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

  const [loading,setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    const metricsReq = requestJson<MetricsQueryResponse>("/api/b4/reports/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        queryId: "b4.metrics.overview",
        params: { semesterId, classIds: [classId] },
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

    Promise.allSettled([metricsReq,popReq]).then(([metrics,pop])=>{
      if (cancelled) return;
      setMetricsResult(metrics.status==="fulfilled" ? metrics.value : null);
      setPopResult(pop.status==="fulfilled" ? pop.value : null);
      setFailedReports([...(metrics.status==="rejected"?["实时概览"]:[]),...(pop.status==="rejected"?["学生概览"]:[])]);
      setLoading(false);
    });
    return () => {cancelled=true};
  }, [semesterId,classId,studentId,activeSemester,refresh]);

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
  },[metricsResult,popResult,tiles,favorites]);
  const presentation=workspaceState?.presentation;

  return <section>
    {loading&&<p role="status">正在读取班级指标…</p>}
    {!studentId&&<p>当前班级暂无可选学生。</p>}
    {!!failedReports.length && <p role="alert">{failedReports.join("、")}读取失败 <button onClick={()=>setRefresh(v=>v+1)}>重新读取报表</button></p>}
    <div className="domain-actions">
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
            {activeTab==="tab-pop"&&popResult?.popProps&&<StudentPopOverview {...popResult.popProps}/>}
            <HomeFavoriteGrid presentation={presentation} tabs={tabs} reportsById={reportsById} liveMetaByReportId={liveMetaByReportId}
              activeTabId={activeTab} onSelectTab={setActiveTab}
              onRemovePlacement={activeTab.startsWith("saved-") && tabs.some(t => t.tabId === activeTab)
                ? (_, id) => updateWorkspace({ action: "remove_tile", id }, "已移除收藏")
                : undefined} />

  </section>;
}
