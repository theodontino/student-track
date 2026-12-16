"use client";
import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { DashboardReports } from "@/services/b4-ui/dashboard-reports";
import type { DashboardData } from "./types";
import { requestJson } from "@/lib/api-client";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import type { SemesterSummary } from "@/features/teaching-context/types";
import { hasTeachingContext, readStoredTeachingContext } from "@/features/teaching-context/url-context";
import type { LessonPrepSessionOption } from "@/features/b4-ui/B4LessonPrepSlice";
import type { SavedOutlinerPrefs, OutlinerGroupKey } from "@/lib/b4-ui/home-grid";
import type { B4OutlinerEntry } from "@/features/b4-ui/B4OutlinerPanel";
type WorkspaceStateResponse = {
  presentation:{density:"chat"|"dashboard"|"outliner";preference:"minimal"|"auto"|"rich";alerts:{key:string;state:string;at:number}[]};
  resources:{total:number;annotated:number;teacher:number;pending:number;completed:number;feedback:number;asOf:number};
  tiles: Array<{
    id: string;
    title: string;
    queryId: string;
    tabIndex: number;
    slotIndex: number;
    width: 1 | 2;
    height: 1 | 2;
    scopeParams: Record<string, unknown>;
  }>;
  outlinerPrefs: SavedOutlinerPrefs;
  outlinerFeed: {
    approvals: Array<{ id: string; title: string; meta: string }>;
    independent_interventions: Array<{
      id: string;
      title: string;
      meta: string;
      dueAt: number | null;
      manualBlocked: boolean;
      href: string;
    }>;
    commitments: Array<{ studentId: string; dueAt: number | null; id: string; title: string; meta: string }>;
    alerts: Array<{ dueAt: number | null; id: string; title: string; meta: string }>;
    saved_views: Array<{ id: string; title: string; meta: string }>;
    agent_tasks: Array<{ blocked?: boolean; id: string; title: string; meta: string }>;
  };
};

type Scope = {
  view?: string;
  panel: string;
  sessionId: string;
  semesterId: string;
  classId: string;
  studentId: string;
  sessionCode: string;
  className: string;
};
function ScopeReader({ onChange }: { onChange: (scope: Scope) => void }) {
  const routeParams = useSearchParams();
  const pathname = usePathname();
  useEffect(() => {
    function sync() {
      const params = new URLSearchParams(window.location.search);
      const stored =
        hasTeachingContext(window.location.search) || params.has("studentId")
          ? null
          : readStoredTeachingContext(window.sessionStorage);
      onChange({
        view: params.get("view") || "",
        panel: params.get("panel") || "",
        semesterId: params.get("semesterId") || stored?.semesterId || "",
        classId: params.get("classId") || stored?.classId || "",
        studentId: pathname.startsWith("/students/") ? pathname.split("/")[2] : params.get("studentId") || "",
        sessionId: params.get("sessionId") || "",
        sessionCode: params.get("sessionCode") || stored?.sessionCode || "",
        className: params.get("class") || stored?.className || "",
      });
    }
    sync();
    window.dispatchEvent(new Event("st-workspace-nav"));
    window.addEventListener("st-scope-change", sync);
    return () => window.removeEventListener("st-scope-change", sync);
  }, [routeParams, pathname, onChange]);
  return null;
}

function useCommandData() {
  const [profileScope, setProfileScope] = useState<{semesterId:string; classId:string; studentId:string} | null>(null);
  const [scope, setScope] = useState<Scope | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((v) => v + 1), []);
  const [workspaceState, setWorkspace] = useState<WorkspaceStateResponse | null>(null);
  const [semesters, setSemesters] = useState<SemesterSummary[]>([]);
  const [alerts, setAlerts] = useState<DashboardData | null>(null);
  const [roster, setRoster] = useState<{ semesterId:string; classes:{ id:string; name:string }[] }>();
  const [metrics, setMetrics] = useState<ReportDefinition | null>(null);
  const [sessions, setSessions] = useState<LessonPrepSessionOption[]>([]);
  const [students, setStudents] = useState<{ id: string; classId: string | null }[]>([]);
  const [clock, setClock] = useState(0);
  const [failure, setFailure] = useState("");
  const [feedError, setFeedError] = useState(false);
  useEffect(() => {
    window.addEventListener("b5-data-changed", reload);

    return () => {
      window.removeEventListener("b5-data-changed", reload);
    };
  }, [reload]);
  useEffect(() => {
    const c = new AbortController();
    const { signal } = c;
    setClock(Date.now());
    requestJson<WorkspaceStateResponse>("/api/b4/workspace/state", { signal })
      .then((v) => {
        if (!signal.aborted) {
          setWorkspace(v);
          setFeedError(false);
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setWorkspace(null);
          setFeedError(true);
        }
      });
    requestJson<SemesterSummary[]>("/api/semesters", { signal })
      .then((v) => {
        if (!signal.aborted) setSemesters(v);
      })
      .catch(() => {
        if (!signal.aborted) setSemesters([]);
      });
    return () => c.abort();
  }, [revision]);
  const requested = scope?.semesterId;
  useEffect(() => {
    if (requested === undefined) return;
    const c = new AbortController();
    const { signal } = c;
    setFailure("");
    requestJson<DashboardData>("/api/alerts" + (requested ? "?semesterId=" + encodeURIComponent(requested) : ""), {
      signal,
    })
      .then((v) => {
        if (!signal.aborted) setAlerts(v);
      })
      .catch(() => {
        if (!signal.aborted) {
          setAlerts(null);
          setFailure("学期概览读取失败");
        }
      });
    return () => c.abort();
  }, [requested, revision]);
  const semesterId = requested || alerts?.semester?.id || "";
  const [board, setBoard] = useState<DashboardReports | null>(null);
  const [boardError, setBoardError] = useState(false);
  useEffect(() => {
    setBoardError(false);
    if (!semesterId) return;
    const c = new AbortController();
    requestJson<DashboardReports>("/api/b4/dashboard?semesterId=" + encodeURIComponent(semesterId), {
      signal: c.signal,
    })
      .then((v) => {
        if (!c.signal.aborted) setBoard(v);
      })
      .catch(() => {
        if (!c.signal.aborted) { setBoard(null); setBoardError(true); }
      });
    return () => c.abort();
  }, [semesterId, revision]);
  const hasCommitments = !!workspaceState?.outlinerFeed.commitments.length;
  useEffect(() => {
    setStudents([]);
    if (!semesterId || !hasCommitments) return;
    const c = new AbortController();
    requestJson<{ id: string; classId: string | null }[]>(
      "/api/students?semesterId=" + encodeURIComponent(semesterId),
      { signal: c.signal },
    )
      .then((v) => {
        if (!c.signal.aborted) setStudents(v);
      })
      .catch(() => {});
    return () => c.abort();
  }, [semesterId, hasCommitments, revision]);
  useEffect(() => {
    if (!semesterId) return;
    const c = new AbortController();
    const { signal } = c;
    const key = encodeURIComponent(semesterId);
    requestJson<{ sessions: LessonPrepSessionOption[] }>("/api/b4/lesson-prep/preview?semesterId=" + key, { signal })
      .then((v) => {
        if (!signal.aborted) setSessions(v.sessions);
      })
      .catch(() => {
        if (!signal.aborted) setSessions([]);
      });
    async function readMetrics() {
      const detail = await requestJson<{ classes: { id: string; name: string }[] }>("/api/semesters/" + key, { signal });
      if (!signal.aborted) setRoster({semesterId, classes:detail.classes});
      const classIds = detail.classes.map((v) => v.id);
      if (!classIds.length) return null;
      const result = await requestJson<{ definition: ReportDefinition }>("/api/b4/reports/query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({ queryId: "b4.metrics.overview", params: { semesterId, classIds } }),
      });
      return result.definition;
    }
    readMetrics()
      .then((v) => {
        if (!signal.aborted) setMetrics(v);
      })
      .catch(() => {
        if (!signal.aborted) setMetrics(null);
      });
    return () => c.abort();
  }, [semesterId, revision]);
  useEffect(() => {
    setSessions([]);
    setBoard(null);
    setMetrics(null);
    setAlerts((a) => (a?.semester?.id === semesterId ? a : null));
  }, [semesterId]);
  const today = new Date(clock).toLocaleDateString("sv-SE");
  const outlinerItems = useMemo<Record<OutlinerGroupKey, readonly B4OutlinerEntry[]>>(() => {
    const interventionEntries: B4OutlinerEntry[] = (alerts?.studentRisks ?? []).map((risk) => ({
      id: `risk-${risk.studentId}`,
      title: `${risk.studentName} · ${risk.signals[0]?.label ?? "待关注"}`,
      meta: risk.className + (risk.level === "warning" ? " · 警告" : " · 关注"),
      href: "/students/" + encodeURIComponent(risk.studentId) + "?semesterId=" + encodeURIComponent(semesterId),
      manualBlocked: false,
      overdue: false,
      dueAt: null,
    }));

    const lessonEntries: B4OutlinerEntry[] = sessions
      .filter((s) => s.date.slice(0, 10) >= today)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 8)
      .map((s) => ({
        id: `ses-${s.id}`,
        title: s.displayLabel || s.code,
        meta: s.date,
        href: "/semesters/" + encodeURIComponent(semesterId) + "?sessionId=" + encodeURIComponent(s.id),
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

    for (const metric of metrics?.components ?? []) {
      if (
        metric.kind !== "metric_card" ||
        !["mc-observation_coverage", "mc-independent_correct_rate"].includes(metric.id)
      )
        continue;
      reportEntries.push({
        id: metric.id,
        title: metric.label,
        meta: String(metric.value ?? "未知"),
        href: "/classes?view=research&semesterId=" + encodeURIComponent(semesterId),
        manualBlocked: false,
        overdue: false,
        dueAt: null,
      });
    }
    const cycle = board?.renewal[0];
    if (cycle)
      reportEntries.push({
        id: "renewal-" + cycle.id,
        title: cycle.name + " · 续班",
        meta: cycle.eligible ? cycle.paid + "/" + cycle.eligible : "未知",
        progress: cycle.eligible ? { value: cycle.paid, total: cycle.eligible } : undefined,
        href: "/clients?view=renewal&" + new URLSearchParams({ semesterId, classId: cycle.classId }) + "#b5-renewal",
        manualBlocked: false,
        overdue: false,
        dueAt: null,
      });
    if (board && board.completed + board.pending > 0)
      reportEntries.push({
        id: "task-progress",
        title: "教师任务完成",
        meta: board.completed + "/" + (board.completed + board.pending),
        progress: { value: board.completed, total: board.completed + board.pending },
        href: "/dashboard/students?semesterId=" + encodeURIComponent(semesterId),
        manualBlocked: false,
        overdue: false,
        dueAt: null,
      });
    const taskEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.alerts ?? []).map((t) => ({
      ...t,
      id: `task-${t.id}`,
      href: "/feedback",
      manualBlocked: false,
      overdue: t.dueAt !== null && t.dueAt < clock,
    }));

    const approvalEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.approvals ?? []).map((a) => ({
      id: `apv-${a.id}`,
      title: a.title,
      meta: a.meta,
      href: "/approvals",
      manualBlocked: true,
      overdue: false,
      dueAt: null,
    }));

    const commitmentEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.commitments ?? []).map((c) => ({
      id: `cmt-${c.id}`,
      title: c.title,
      meta: c.meta,
      href: students.some((s) => s.id === c.studentId && s.classId)
        ? `/clients?view=service&${new URLSearchParams({ semesterId, classId: students.find((s) => s.id === c.studentId)?.classId ?? "", studentId: c.studentId })}#b5-commitments`
        : undefined,
      manualBlocked: false,
      overdue: c.dueAt !== null && c.dueAt < clock,
      dueAt: c.dueAt,
    }));

    const agentTaskEntries: B4OutlinerEntry[] = (workspaceState?.outlinerFeed.agent_tasks ?? []).map((t) => ({
      id: `agt-${t.id}`,
      href: "/tasks?" + new URLSearchParams({jobId:t.id}),
      title: t.title,
      meta: t.meta,
      manualBlocked: !!t.blocked,
      overdue: false,
      dueAt: null,
    }));

    return {
      agent_tasks: agentTaskEntries,
      teacher_interventions: [
        ...approvalEntries,
        ...(workspaceState?.outlinerFeed.independent_interventions ?? []).map((t) => ({
          ...t,
          overdue: t.dueAt !== null && t.dueAt < clock,
        })),
        ...taskEntries,
        ...interventionEntries,
      ],
      service_commitments: commitmentEntries,
      upcoming_lessons: lessonEntries,
      fixed_live_reports: reportEntries,
    };
  }, [alerts, board, metrics, sessions, today, clock, students, semesterId, workspaceState]);

  return {
    updatePrefs: (outlinerPrefs: SavedOutlinerPrefs) =>
      setWorkspace((prev) => (prev ? { ...prev, outlinerPrefs } : prev)),
    board,
    clock,
    boardError,
    workspaceState,
    scope: scope && profileScope && profileScope.semesterId === semesterId
      ? { ...scope, ...profileScope, className:"", sessionCode:"", sessionId:"" } : scope,
    setProfileScope,
    setScope,
    semesterId,
    semesters,
    classes: roster?.semesterId === semesterId ? roster.classes : [],
    alerts,
    metrics,
    outlinerItems,
    reload,
    failure,
    feedError,
    revision,
  };
}
const Context = createContext<ReturnType<typeof useCommandData> | null>(null);
export function CommandProvider({ children }: { children: ReactNode }) {
  const value = useCommandData();
  return (
    <Context.Provider value={value}>
      <Suspense fallback={null}>
        <ScopeReader onChange={value.setScope} />
      </Suspense>
      {children}
    </Context.Provider>
  );
}
export function useCommand() {
  const value = useContext(Context);
  if (!value) throw new Error("Missing command provider");
  return value;
}
