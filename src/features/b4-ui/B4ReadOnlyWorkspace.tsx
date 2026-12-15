"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState, PageHeader, Select } from "@/components/ui";
import {
  B4LessonPrepSlice,
  type LessonPrepSessionOption,
  type SelectionSnapshotOption,
} from "@/features/b4-ui/B4LessonPrepSlice";
import { B4OutlinerPanel, type B4OutlinerEntry } from "@/features/b4-ui/B4OutlinerPanel";
import { B5LedgerAndApprovalPanels } from "@/features/b4-ui/B5LedgerAndApprovalPanels";
import { HomeFavoriteGrid } from "@/features/b4-ui/HomeFavoriteGrid";
import { StudentPopOverview, type StudentPopOverviewProps } from "@/features/b4-ui/StudentPopOverview";
import type { DashboardData } from "@/features/dashboard/types";
import { requestJson } from "@/lib/api-client";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import { restoreOutlinerPrefs, type SavedOutlinerPrefs, type HomeTab, type OutlinerGroupKey } from "@/lib/b4-ui/home-grid";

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
type WorkspaceStateResponse = {
  tiles: Array<{ id: string; title: string; queryId: string; tabIndex: number; slotIndex: number;
    width: 1 | 2; height: 1 | 2; scopeParams: Record<string, unknown> }>;
  outlinerPrefs: SavedOutlinerPrefs;
  outlinerFeed: {
    approvals: Array<{ id: string; title: string; meta: string }>;
    independent_interventions: Array<{id:string;title:string;meta:string;dueAt:number|null;manualBlocked:boolean;href:string}>;
    commitments: Array<{ studentId: string; dueAt: number | null; id: string; title: string; meta: string }>;
    alerts: Array<{ dueAt: number | null; id: string; title: string; meta: string }>;
    saved_views: Array<{ id: string; title: string; meta: string }>;
    agent_tasks: Array<{ id: string; title: string; meta: string }>;
  };
};

export function B4ReadOnlyWorkspace() {
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semesterId, setSemesterId] = useState("");
  const [semestersReady, setSemestersReady] = useState(false);
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [loadedSemesterId,setLoadedSemesterId]=useState("");
  const [classId, setClassId] = useState("");
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [studentId, setStudentId] = useState("");
  const [showOutliner, setShowOutliner] = useState(true);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [workspaceState, setWorkspaceState] = useState<WorkspaceStateResponse | null>(null);
  const [pinStatus, setPinStatus] = useState("");

  const [targetTab, setTargetTab] = useState(0);
  const [activeTab, setActiveTab] = useState("tab-metrics");
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [favorites, setFavorites] = useState<Record<string, {definition: ReportDefinition; liveMeta: LiveMeta}>>({});
  const [clock, setClock] = useState(0);

  useEffect(() => {
    function changed() { setRefresh(value => value + 1); }
    window.addEventListener("b5-data-changed", changed);
    return () => window.removeEventListener("b5-data-changed", changed);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    requestJson<WorkspaceStateResponse>("/api/b4/workspace/state", { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setWorkspaceState(res);
        setClock(Date.now());
      })
      .catch(() => {
        if (!controller.signal.aborted) setPinStatus("未能刷新收藏与简表，请重试");
      });
    return () => controller.abort();
  }, [refresh]);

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
      setPinStatus(success);
      setRefresh(value => value + 1);
    } catch (err) {
      setPinStatus(err instanceof Error ? err.message : "工作台保存失败");
    } finally {
      setSaving(false);
    }
  }

  const [metricsResult, setMetricsResult] = useState<MetricsQueryResponse | null>(null);
  const [popResult, setPopResult] = useState<PopQueryResponse | null>(null);
  const [alerts, setAlerts] = useState<DashboardData | null>(null);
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
      requestJson<DashboardData>(`/api/alerts?semesterId=${encodeURIComponent(semesterId)}`).catch(() => null),
    ])
      .then(([semDetail, stuList, alertData]) => {
        if (cancelled) return;
        const clsList = semDetail.classes ?? [];
        setClasses(clsList);
        setLoadedSemesterId(semesterId);
        setStudents(stuList);
        setAlerts(alertData);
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
    ).catch(() => ({ sessions: [], selectionSnapshots: [] }));

    Promise.all([metricsReq, popReq, prepSourcesReq])
      .then(([mRes, pRes, sourcesRes]) => {
        if (cancelled) return;
        setMetricsResult(mRes);
        setPopResult(pRes);
        setPrepSources(sourcesRes);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载 Beta 4 只读报表失败");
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
        title: "学生 POP 纵切",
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

  const outlinerItems = useMemo<Record<OutlinerGroupKey, readonly B4OutlinerEntry[]>>(() => {
    const interventionEntries: B4OutlinerEntry[] = (alerts?.studentRisks ?? []).map((risk) => ({
      id: `risk-${risk.studentId}`,
      title: `${risk.studentName} · ${risk.signals[0]?.label ?? "待关注"}`,
      meta: risk.className,
      manualBlocked: false,
      overdue: risk.level === "warning",
      dueAt: null,
    }));

    const lessonEntries: B4OutlinerEntry[] = prepSources.sessions.slice(0, 8).map((s) => ({
      id: `ses-${s.id}`,
      title: s.displayLabel || s.code,
      meta: s.date,
      manualBlocked: false,
      overdue: false,
      dueAt: Date.parse(s.date) || null,
    }));

    const reportEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.saved_views ?? []).map((v) => ({
      id: `view-${v.id}`,
      title: v.title,
      meta: v.meta,
      href: "/report",
      manualBlocked: false,
      overdue: false,
      dueAt: null,
    }));

    const taskEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.alerts ?? []).map(t => ({
      ...t, id: `task-${t.id}`, href: "/feedback", manualBlocked: false,
      overdue: t.dueAt !== null && t.dueAt < clock,
    }));

    const approvalEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.approvals ?? []).map((a) => ({
      id: `apv-${a.id}`,
      title: a.title,
      meta: a.meta,
      href: "#b5-approvals",
      manualBlocked: true,
      overdue: false,
      dueAt: null,
    }));

    const commitmentEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.commitments ?? []).map((c) => ({
      id: `cmt-${c.id}`,
      title: c.title,
      meta: c.meta,
      href: students.some(s => s.id === c.studentId)
        ? `/b4-workspace?${new URLSearchParams({ semesterId, classId: students.find(s => s.id === c.studentId)?.classId ?? "", studentId: c.studentId })}#b5-commitments`
        : undefined,
      manualBlocked: false,
      overdue: c.dueAt !== null && c.dueAt < clock,
      dueAt: c.dueAt,
    }));

    const agentTaskEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.agent_tasks ?? []).map((t) => ({
      id: `agt-${t.id}`,
      title: t.title,
      meta: t.meta,
      manualBlocked: false,
      overdue: false,
      dueAt: null,
    }));

    return {
      agent_tasks: agentTaskEntries,
      teacher_interventions: [...approvalEntries, ...(workspaceState?.outlinerFeed.independent_interventions??[]).map(t=>({...t,overdue:t.dueAt!==null&&t.dueAt<clock})), ...taskEntries, ...interventionEntries],
      service_commitments: commitmentEntries,
      upcoming_lessons: lessonEntries,
      fixed_live_reports: reportEntries,
    };
  }, [alerts, prepSources.sessions, clock, students, semesterId, workspaceState]);

  const filteredStudents = useMemo(
    () => (classId ? students.filter((s) => s.classId === classId) : students),
    [students, classId],
  );

  const scopedTaskText = `ST scope: semesterId=${semesterId || "none"} classId=${classId || "none"} studentId=${studentId || "none"}`;

  function copyScopedTask() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(scopedTaskText).catch(() => undefined);
    }
    setCopiedPrompt(true);
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div
        data-region="top-resource-alert-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--color-border)] px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span>在读人数：{alerts ? alerts.totalStudents : "未知"}</span>
          <span>红色警报：{alerts ? alerts.redCount : "未知"}</span>
          <span>黄色提醒：{alerts ? alerts.yellowCount : "未知"}</span>
          <span>Agent 算力/费用：未知（本地工作台只读）</span>
        </div>
        <button type="button" onClick={() => setShowOutliner((v) => !v)} className="rounded border px-2 py-1">
          {showOutliner ? "收起右侧简表" : "展开右侧简表"}
        </button>
      </div>

      <PageHeader
        title="Beta 4 只读数据工作台"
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

      {loading ? (
        <LoadingState label="正在加载 Beta 4 只读指标与 POP 纵切…" />
      ) : error ? (
        <ErrorState message={error} />
      ) : (
        <div className={`grid grid-cols-1 gap-4 ${showOutliner ? "lg:grid-cols-4" : ""}`}>
          <div className={`space-y-6 ${showOutliner ? "lg:col-span-3" : ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="opacity-75">
                已持久化实时收藏卡片：{workspaceState?.tiles.length ?? 0} 张（实时刷新，不固化班级学生名单）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {pinStatus && <span role="status">{pinStatus}</span>}
                <button type="button" onClick={() => setRefresh(v => v + 1)}>刷新简表与收藏</button>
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
            <nav aria-label="六大业务入口" className="flex flex-wrap gap-3 rounded border px-3 py-2 text-xs">
              <a className="underline" href="#b5-student-work">学生与 POP</a>
              <a className="underline" href="#b5-class-overview">班级与课堂</a>
              <a className="underline" href="#b5-teaching-tools">教学工作台</a>
              <Link className="underline" href="/questions">题库与作答矩阵</Link>
              <a className="underline" href="#b5-renewal">客户与续班</a>
              <Link className="underline" href="/system/configuration">偏好与设置</Link>
            </nav>
            <HomeFavoriteGrid tabs={tabs} reportsById={reportsById} liveMetaByReportId={liveMetaByReportId}
              activeTabId={activeTab} onSelectTab={setActiveTab}
              onRemovePlacement={activeTab.startsWith("saved-") && tabs.some(t => t.tabId === activeTab)
                ? (_, id) => updateWorkspace({ action: "remove_tile", id }, "已移除收藏")
                : undefined} />
            <section id="b5-teaching-tools" className="rounded border p-3 space-y-2 text-xs">
              <h3 className="font-medium">教学工作台 · 复用现有工具</h3>
              <div className="flex flex-wrap gap-3"><Link className="underline" href="/questions">试卷分析与作答</Link><Link className="underline" href="/feedback">反馈与落实</Link><Link className="underline" href="/step-inbox">课堂证据</Link><Link className="underline" href="/report">确定性报表</Link><button type="button" className="underline" onClick={copyScopedTask}>复制教学范围给 Agent</button></div>
              <p>教学方法：VPS、断点四判据、停钉探递退、ChemReview。具体步骤与 Skill 由教师维护，未登记不自动执行。</p>
            </section>
            <B4LessonPrepSlice
              semesterId={semesterId}
              sessions={prepSources.sessions}
              selectionSnapshots={prepSources.selectionSnapshots}
            />
            {popResult?.popProps ? (
              <StudentPopOverview {...popResult.popProps} />
            ) : (
              <p className="rounded border border-[var(--color-border)] p-4 text-sm opacity-75">
                当前班级暂无可选学生。
              </p>
            )}
            <B5LedgerAndApprovalPanels key={semesterId+":"+studentId} semesterId={semesterId} studentId={studentId} classId={classId} />
          </div>
          {showOutliner && (
            <div className="lg:col-span-1">
              <B4OutlinerPanel itemsByGroup={outlinerItems} disabled={saving || !workspaceState}
                prefs={workspaceState && restoreOutlinerPrefs(workspaceState.outlinerPrefs) || undefined}
                onSave={prefs => updateWorkspace({
                  action: "save_outliner_prefs",
                  prefs: { groupOrder: prefs.order, collapsedGroups: prefs.collapsed, hiddenGroups: prefs.hidden },
                }, "简表偏好已保存")} />
            </div>
          )}
        </div>
      )}

      <footer
        data-region="bottom-quick-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--color-border)] px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap gap-3">
          <Link href="/questions" className="underline">
            题库与矩阵
          </Link>
          <Link href="/questions/library" className="underline">
            题库维护
          </Link>
          <Link href="/students" className="underline">
            学生档案
          </Link>
          <Link href="/feedback" className="underline">
            课后反馈工作台
          </Link>
          <Link href="/step-inbox" className="underline">
            STEP 接收台
          </Link>
          <Link href="/system/configuration" className="underline">
            系统设置
          </Link>
        </div>
        <button type="button" onClick={copyScopedTask} className="rounded border px-2 py-1">
          {copiedPrompt ? "已复制作用域任务（未发送）" : "复制当前作用域给 Agent"}
        </button>
      </footer>
    </div>
  );
}
