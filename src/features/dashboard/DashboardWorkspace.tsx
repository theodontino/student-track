"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import styles from "./Research.module.css";
import { ClassDashboardOverview, StudentDashboardOverview } from "./DashboardOverview";
import type { DashboardData } from "./types";
import { ErrorState, LoadingState, Select } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import { useTeachingContext } from "@/features/teaching-context/use-teaching-context";
import type { SemesterSummary } from "@/features/teaching-context/types";

export type DashboardView = "student" | "class";

export default function DashboardWorkspace({ view = "student" }: { view?: DashboardView }) {
  const [semesters, setSemesters] = useState<SemesterSummary[]>([]);
  const { context, hydrated, setContext, setSemesterId } = useTeachingContext();
  const requestSequence = useRef(0);
  const selectedSemesterId = context.semesterId;
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");


  const fetchData = useCallback(async (semesterId: string) => {
    const requestId = ++requestSequence.current;
    setLoading(true); setError("");
    try {
      const query = new URLSearchParams();
      if (semesterId) query.set("semesterId", semesterId);
      if (view === "class") query.set("dimensions", "true");
      const dashboard = await requestJson<DashboardData>(query.size ? `/api/alerts?${query}` : "/api/alerts");
      if (requestId !== requestSequence.current) return;
      setData(dashboard);
      if (!semesterId && dashboard.semester) {
        const defaultSemesterId = dashboard.semester.id;
        setContext((current) => current.semesterId
          ? current
          : { semesterId: defaultSemesterId, className: "", classId: "", sessionCode: "" });
      }
    } catch (reason) {
      if (requestId === requestSequence.current) setError(reason instanceof Error ? reason.message : "读取仪表盘失败");
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, [setContext, view]);

  useEffect(() => {
    requestJson<SemesterSummary[]>("/api/semesters").then(setSemesters).catch(() => setSemesters([]));
  }, []);
  useEffect(() => { if (hydrated) void fetchData(selectedSemesterId); }, [fetchData, hydrated, selectedSemesterId]);

  function selectSemester(semesterId: string) {
    requestSequence.current += 1;
    setSemesterId(semesterId);
  }

  const title = view === "student" ? "学生仪表" : "班级仪表";
  const query = selectedSemesterId ? "?" + new URLSearchParams({semesterId:selectedSemesterId}) : "";
  return <div className={styles.research}>
    <header className={styles.heading}>
      <div><h1>{title}</h1>{view === "student" && data?.semester && !loading && <p className={styles.caption}>{data.semester.name} · 学生警告、教师待办与学习状态</p>}</div>
      <Link href={view === "student" ? "/students"+query : selectedSemesterId ? "/semesters/"+encodeURIComponent(selectedSemesterId) : "/semesters"}>
        {view === "student" ? "浏览名册" : "课次管理"} ↗
      </Link>
      <label>查看学期 <Select value={selectedSemesterId} onChange={event => selectSemester(event.target.value)}>
        <option value="">当前学期</option>
        {semesters.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </Select></label>
    </header>
    {loading ? <LoadingState label={`正在加载${title}…`} /> : error ? <ErrorState message={error} action={<button onClick={()=>void fetchData(selectedSemesterId)}>重试</button>} /> : data ? view === "student" ? <StudentDashboardOverview data={data} semesterId={selectedSemesterId || data.semester?.id} /> : <ClassDashboardOverview data={data} /> : null}
  </div>;
}
