"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChartColumnIncreasing, ArrowUpRight } from "lucide-react";
import { FORMAL_DIMENSION_META, type DimensionEntry } from "@/lib/b4-ui/catalog";
import { EmptyState } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type { StudentListItem } from "@/features/students/types";
import type { DashboardData } from "./types";
import styles from "./Research.module.css";

type Scope = { classId: string; dimension: DimensionEntry["key"]; bin: number | null };

function readScope(): Scope {
  const q = new URLSearchParams(window.location.search);
  const dimension = (Object.keys(FORMAL_DIMENSION_META) as Scope["dimension"][]).find(key => key === q.get("dimension"));
  const bin = Number(q.get("bin"));
  return { classId:q.get("classId") ?? "", dimension: dimension ?? "initiative",
    bin:q.has("bin") && [0,20,40,60,80].includes(bin) ? bin : null };
}

function StudentBin({ semesterId, scope }: {semesterId:string; scope:Scope}) {
  const [list, setList] = useState<StudentListItem[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    requestJson<StudentListItem[]>("/api/students?" + new URLSearchParams({semesterId, scope:"active", dimensions:"true"}), {signal:controller.signal})
      .then(rows => { if (!controller.signal.aborted) setList(rows); })
      .catch(() => { if (!controller.signal.aborted) setList(null); });
    return () => controller.abort();
  }, [semesterId]);
  if (!list) return <p role="status">{list === null ? "未能读取学生画像，请刷新重试。" : "正在核对学生…"}</p>;
  const students = list.filter(row => row.classId === scope.classId);
  if (students.some(row => !row.profile)) return <p role="alert">部分画像读取失败，请刷新重试。</p>;
  const bin = scope.bin ?? 0;
  const rows = students.flatMap(student => {
    const dim = student.profile?.dimensions.find(d => d.key === scope.dimension);
    if (dim?.status !== "published" || dim.score === null || dim.score < bin || dim.score >= bin+20) return [];
    return [{ student, score:dim.score }];
  }).sort((a,b)=>b.score-a.score);
  return <div className={styles.members}>
    <strong>{bin} 至不足 {bin+20} 分 · {rows.length} 人</strong>
    {rows.map(({student,score}) => <Link key={student.id} href={"/students/"+encodeURIComponent(student.id)+"?"+new URLSearchParams({semesterId,dimension:scope.dimension})}>
      {student.name} <b>{score.toFixed(1)}</b><ArrowUpRight size={12}/></Link>)}
  </div>;
}

export default function ClassOverviewGrid({ data }: { data: DashboardData }) {
  const semesterId = data.semester?.id ?? "";
  const [scope, setScope] = useState<Scope>({classId:"",dimension:"initiative",bin:null});
  useEffect(() => {
    const sync = () => setScope(readScope());
    sync();
    window.addEventListener("popstate",sync);
    return () => window.removeEventListener("popstate",sync);
  }, []);
  function choose(next: Scope) {
    setScope(next);
    const url = new URL(location.href);
    url.searchParams.set("classId",next.classId);
    url.searchParams.set("dimension",next.dimension);
    if (next.bin !== null) url.searchParams.set("bin",String(next.bin));
    else url.searchParams.delete("bin");
    history.replaceState(null,"",url);
    window.dispatchEvent(new Event("st-scope-change"));
  }
  const alerts = (id:string) => data.classAlerts.filter(row => row.classId === id);
  const priority = (id:string) => alerts(id).some(a=>a.severity==="red") ? 2 : alerts(id).length ? 1 : 0;
  const groups = (data.classProfiles ?? data.classOverview).filter(row => row.classId !== "__school__")
    .toSorted((a,b) => priority(b.classId)-priority(a.classId));
  if (!groups.length) return <EmptyState title="本学期暂无班级" action={<Link href={semesterId ? "/semesters/"+encodeURIComponent(semesterId) : "/semesters"}>管理学期与班级</Link>} />;
  const active = groups.find(row=>row.classId===scope.classId) ?? groups[0];
  const selected = active.profile?.dimensions.find(row=>row.key===scope.dimension);
  const query = new URLSearchParams({semesterId,classId:active.classId});
  const bins = selected?.distribution ?? [];
  const max = Math.max(1,...bins.map(bin=>bin.count));
  const score = (value?:number|null) => value == null ? "未知" : value < 0.05 && value > 0 ? "<0.1" : value.toFixed(1);
  return <section className={styles.board}>
    <header><h2>班级状态</h2><span>{groups.length} 个班 · {groups.filter(g=>priority(g.classId)).length} 个班有课次预警</span></header>
    <p>本学期在读学生 · 当前有效均值与覆盖人数。点击维度查看分布。</p>
    <div className={styles.comparison}>
      {groups.map(group => {
        const id = group.classId;
        const profile = group.profile;
        const activity = data.classOverview.find(row=>row.classId===id);
        const warnings = alerts(id);
        return <article key={id} className={styles.row+" dashboard-class-card"} data-active={id === active.classId}>
          <div className={styles.name}>
            <h3><button onClick={()=>choose({classId:id,dimension:scope.dimension,bin:null})}>{group.name}</button></h3>
            <small>{profile ? "在读 "+(profile.dimensions[0]?.eligible ?? 0)+" 人 · " : ""}{activity ? activity.studentCount+" 人有课次评价" : "暂无课次评价"}</small>
            {!!warnings.length && <span data-danger={priority(id)===2}>{warnings.length} 项预警 · {warnings.map(a=>a.dimension).join("、")}</span>}
          </div>
          {!profile ? <span className={styles.unavailable}>六维读取失败，请刷新重试</span>
            : !profile.ruleVersion || !profile.dimensions.some(d=>d.covered) ? <span className={styles.unavailable}>
                {!profile.dimensions[0]?.eligible ? "无在读学生" : !profile.ruleVersion ? "评分规则未启用" : "暂无有效评价"}
              </span>
            : profile.dimensions.map(d=><button key={d.key} className={styles.cell+" dashboard-dimension"}
              data-group={FORMAL_DIMENSION_META[d.key].group} aria-pressed={active.classId===id && scope.dimension===d.key}
              onClick={()=>choose({classId:id,dimension:d.key,bin:null})}>
              <span>{FORMAL_DIMENSION_META[d.key].label} <small>{d.covered}/{d.eligible}</small></span>
              <b>{score(d.mean)}</b>
              <i style={{width:(d.mean ?? 0)+"%"}}/>
            </button>)}
        </article>;
      })}
    </div>
    <header><h2><ChartColumnIncreasing size={17}/>{active.name} · {FORMAL_DIMENSION_META[scope.dimension].label}</h2>
      <nav>
        <Link href={"/classes?view=overview&"+query}>班级详情 ↗</Link>
        <Link href={"/classes?view=policy&"+query}>教学政策 ↗</Link>
        <Link href={"/semesters/"+encodeURIComponent(semesterId)+"?"+query}>课次 ↗</Link>
        <Link href={"/questions?"+query}>作答矩阵 ↗</Link>
      </nav>
    </header>
    {selected?.covered && bins.length ? <>
      <div className={styles.study}>
        <div className={styles.stats}>
          <span>中位数<strong>{score(selected.median)}</strong></span>
          <span>四分位区间<b>{score(selected.q1)} – {score(selected.q3)}</b></span>
          <span>有效覆盖<b>{selected.covered} / {selected.eligible} 人</b></span>
        </div>
        <div className={styles.bins}>
          {bins.map(bin => <button key={bin.lo} disabled={!bin.count} aria-pressed={bin.lo === scope.bin}
            title={bin.lo+" 至不足 "+(bin.lo+20)+" 分，查看学生"}
            onClick={()=>choose({...scope,classId:active.classId,bin:scope.bin===bin.lo?null:bin.lo})}>
            <b>{bin.count} 人</b><i style={{height:bin.count/max*86}}/><span>{bin.lo}–{bin.lo+20}</span>
          </button>)}
        </div>
      </div>
      <p>各区间含下限、不含上限。点击柱形查看学生。规则 {active.profile?.ruleVersion}</p>
      {scope.bin !== null && <StudentBin semesterId={semesterId} scope={{...scope,classId:active.classId}}/>}
    </> : <p>暂无可展示的分布，仍可查看原始作答与课次记录。</p>}
    {data.classOverview.some(row=>row.classId==="__school__") && <p>未关联班级的课次单独记录，不计入班级画像。</p>}
  </section>;
}
