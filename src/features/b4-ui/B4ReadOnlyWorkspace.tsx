"use client";

import { useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState, PageHeader, Select } from "@/components/ui";
import { HomeFavoriteGrid } from "@/features/b4-ui/HomeFavoriteGrid";
import { StudentPopOverview, type StudentPopOverviewProps } from "@/features/b4-ui/StudentPopOverview";
import { requestJson } from "@/lib/api-client";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import type { HomeTab } from "@/lib/b4-ui/home-grid";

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

export function B4ReadOnlyWorkspace() {
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semesterId, setSemesterId] = useState("");
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [loadedSemesterId, setLoadedSemesterId] = useState("");
  const [classId, setClassId] = useState("");
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [studentId, setStudentId] = useState("");

  const [metricsResult, setMetricsResult] = useState<MetricsQueryResponse | null>(null);
  const [popResult, setPopResult] = useState<PopQueryResponse | null>(null);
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

    Promise.all([
      requestJson<{ classes: ClassRow[] }>(`/api/semesters/${encodeURIComponent(semesterId)}`),
      requestJson<StudentRow[]>(`/api/students?semesterId=${encodeURIComponent(semesterId)}`),
    ])
      .then(([semDetail, stuList]) => {
        if (cancelled) return;
        const clsList = semDetail.classes ?? [];
        setClasses(clsList);
        setStudents(stuList);
        const resolvedClassId = clsList.find((c) => c.id === classId)?.id ?? clsList[0]?.id ?? "";
        setClassId(resolvedClassId);
        const matchingStu =
          stuList.find((s) => s.id === studentId && (!resolvedClassId || s.classId === resolvedClassId)) ??
          stuList.find((s) => s.classId === resolvedClassId);
        setStudentId(matchingStu?.id ?? "");
        setLoadedSemesterId(semesterId);
        if (!clsList.length) { setMetricsResult(null); setPopResult(null); setLoading(false); }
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
    if (!semesterId || loadedSemesterId !== semesterId || !classes.length || !activeSemester) return;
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

    Promise.all([metricsReq, popReq])
      .then(([mRes, pRes]) => {
        if (cancelled) return;
        setMetricsResult(mRes);
        setPopResult(pRes);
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
  }, [semesterId, loadedSemesterId, classes, classId, studentId, activeSemester]);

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
    return { tabs: builtTabs, reportsById: rMap, liveMetaByReportId: mMap };
  }, [metricsResult, popResult]);

  const filteredStudents = useMemo(
    () => (classId ? students.filter((s) => s.classId === classId) : students),
    [students, classId],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="Beta 4 只读数据工作台"
        description="基于真实数据库与受控目录的实时指标、2×2 固定收藏网格与 POP 纵切（只读，未启用正式写入与清算）"
        context={
          <div className="flex flex-wrap gap-2">
            <label className="text-xs font-medium">
              学期
              <Select
                aria-label="选择学期"
                value={semesterId}
                onChange={(e) => {
                  setLoading(true);
                  setError("");
                  setMetricsResult(null);
                  setPopResult(null);
                  setClasses([]);
                  setStudents([]);
                  setClassId("");
                  setStudentId("");
                  setLoadedSemesterId("");
                  setSemesterId(e.target.value);
                }}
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
                  setClassId(nextClass);
                  const first = students.find((s) => s.classId === nextClass);
                  setLoading(true);
                  setPopResult(null);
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
                onChange={(e) => { setLoading(true); setPopResult(null); setStudentId(e.target.value); }}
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
      ) : !classes.length ? (
        <p className="text-sm">当前学期暂无可用班级。</p>
      ) : (
        <div className="space-y-6">
          <HomeFavoriteGrid
            tabs={tabs}
            reportsById={reportsById}
            liveMetaByReportId={liveMetaByReportId}
          />
          {popResult?.popProps ? <StudentPopOverview {...popResult.popProps} /> : <p className="text-sm">当前班级暂无可选学生。</p>}
        </div>
      )}
    </div>
  );
}
