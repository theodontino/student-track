"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { LoadingState } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type { StudentLongitudinalProfileResult, StudentTimelineItem } from "@/services/student-profile-analytics-service";
import { shortDate } from "./StudentProfileResearch";
import styles from "./StudentPop.module.css";

function responseLabel(row: StudentTimelineItem) {
  if (row.submissionStatus === "not_assigned") return "未布置";
  if (row.submissionStatus === "missing") return "明确未交";
  if (row.outcome === "ungraded") return "已交未评分";
  switch (row.classification) {
    case "independent_correct": return "独立答对";
    case "independent_wrong": return "独立答错";
    case "prompted_correct": return "提示后答对";
    case "prompted_wrong": return "提示后答错";
    default: return "独立性未知";
  }
}

function responsePath(matrixHref: string, row: StudentTimelineItem) {
  const query = new URLSearchParams(matrixHref.split("?")[1]);
  if (row.classId) query.set("classId", row.classId);
  else query.delete("classId");
  if (row.sessionId) query.set("sessionId", row.sessionId);
  query.set("questionId", row.questionId);
  query.set("responseId", row.responseId);
  return "/questions?" + query;
}

export function StudentResponseResearch({ studentId, semesterId, matrixHref }: {
  studentId: string;
  semesterId: string;
  matrixHref: string;
}) {
  const [data, setData] = useState<StudentLongitudinalProfileResult | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ semesterId, includeComparability: "false" });
    void requestJson<{ profile: StudentLongitudinalProfileResult }>(
      `/api/students/${encodeURIComponent(studentId)}/profile-analytics?${query}`, { signal: controller.signal },
    ).then(result => {
      if (!controller.signal.aborted) setData(result.profile);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取作答证据失败");
    });
    return () => controller.abort();
  }, [studentId, semesterId, attempt]);

  const summary = data?.sessionSummaries.reduce((totals, row) => ({
    assigned: totals.assigned + row.assignedCount,
    submitted: totals.submitted + row.submittedCount,
    independent: totals.independent + row.independentCorrectCount,
    prompted: totals.prompted + row.promptedCorrectCount,
  }), { assigned: 0, submitted: 0, independent: 0, prompted: 0 });
  const recent = data?.timeline.toSorted((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 5) ?? [];
  const buckets = data?.errorDistribution.toSorted((a, b) => b.count - a.count).slice(0, 4) ?? [];

  return <section className={styles.panel}>
    <header className={styles.panelHead}><div><h2><BookOpen size={16} /> 作答证据</h2><p>本学期有记录的作答尝试</p></div>
      <Link className={styles.textLink} href={matrixHref}>打开作答矩阵 <ArrowUpRight size={14} /></Link>
    </header>
    {error && <p className={styles.message} role="alert">{error}{" "}<button className={styles.textLink} onClick={() => { setError(""); setAttempt(count => count + 1); }}>重试</button></p>}
    {!data && !error && <LoadingState label="正在加载作答证据…" />}
    {data && !data.timeline.length && <p className={styles.message}>本学期暂无该学生的作答记录。</p>}
    {data && summary && data.timeline.length > 0 && <>
      <div className={styles.dimensionStats}>
        <div><span>已布置记录</span><strong>{summary.assigned}</strong></div>
        <div><span>已提交记录</span><strong>{summary.submitted}</strong></div>
        <div><span>独立答对</span><strong>{summary.independent}</strong></div>
        <div><span>提示后答对</span><strong>{summary.prompted}</strong></div>
      </div>
      <div className={styles.history}>
        <h3>近期作答</h3>
        {recent.map(row => <Link key={row.responseId} className={styles.historyRow} href={responsePath(matrixHref, row)}>
          <div><strong>{row.stemPreview || row.materialTitle || "查看题面与作答"}</strong>
            <small>{shortDate(row.occurredAt)} · {row.questionNo ? `题号 ${row.questionNo} · ` : ""}题面 v{row.questionVersionNumber}{row.originalLayer.prompts.length > 0 ? ` · 提示 ${row.originalLayer.prompts.length} 次` : ""}</small>
          </div><span className={styles.responseLabel}>{responseLabel(row)} <ArrowUpRight size={12} /></span>
        </Link>)}
      </div>
      {buckets.length > 0 && <div className={styles.history}>
        <h3>常见失分与提示主题</h3>
        {buckets.map(row => <div className={styles.historyRow} key={`${row.dimension}:${row.tag}:${row.classification}`}>
          <div><strong>{row.tag}</strong><small>{row.classification === "missing" ? "明确未交" : row.classification === "prompted_correct" ? "提示后答对" : row.classification === "prompted_wrong" ? "提示后答错" : "独立答错"}</small></div><span>{row.count} 条</span>
        </div>)}
      </div>}
    </>}
  </section>;
}

const knowledge = new Set(["knowledge_point","knowledge","知识点"]);
const ability = new Set(["capability","ability","能力","学科能力","核心素养"]);
function tags(row: StudentTimelineItem, dimensions:Set<string>) {
  return [...new Set(row.activeTags.filter(a=>dimensions.has(a.dimension.toLowerCase())).map(a=>a.tag.trim()).filter(Boolean))];
}

export function LearningPortrait({studentId,semesterId,matrixHref}:{
  studentId:string;semesterId:string;matrixHref:string;
}) {
  const [rows,setRows] = useState<StudentTimelineItem[]>();
  const [retry,reload] = useState(0);
  const [failed,fail] = useState(false);
  const [topic,chooseTopic] = useState("");
  const [skill,chooseSkill] = useState("");
  useEffect(()=>{
    const c = new AbortController();
    const query = new URLSearchParams({semesterId,includeComparability:"false"});
    requestJson<{profile:StudentLongitudinalProfileResult}>(
      "/api/students/"+encodeURIComponent(studentId)+"/profile-analytics?"+query,{signal:c.signal}
    ).then(result=>{
      if(!c.signal.aborted) setRows(result.profile.timeline.toSorted((a,b)=>b.occurredAt.localeCompare(a.occurredAt)));
    }).catch(()=>{if(!c.signal.aborted)fail(true)});
    return ()=>c.abort();
  },[studentId,semesterId,retry]);

  const submitted = rows?.filter(row=>row.submissionStatus==="submitted") ?? [];
  const withinTopic = submitted.filter(row=>!topic||tags(row,knowledge).includes(topic));
  const evidence = withinTopic.filter(row=>!skill||tags(row,ability).includes(skill));
  function group(data: StudentTimelineItem[], dimensions:Set<string>, active:string, select:(key:string)=>void) {
    const map = new Map<string,StudentTimelineItem[]>();
    for(const item of data) for(const tag of tags(item,dimensions)) {
      if(!map.has(tag))map.set(tag,[]);
      map.get(tag)!.push(item);
    }
    return <div className={styles.tagColumn}>
      <h3>{dimensions===knowledge?"知识点":"能力"} <small>{map.size}</small></h3>
      {!map.size&&<p className={styles.quiet}>暂无对应标注</p>}
      <div>{[...map].sort((a,b)=>b[1].length-a[1].length).map(([tag,list])=>{
        const correct=list.filter(row=>row.classification==="independent_correct").length;
        const prompted=list.filter(row=>row.classification==="prompted_correct").length;
        return <button key={tag} aria-pressed={active===tag} title={tag+" · 独立答对 "+correct+" · 提示答对 "+prompted+" · 已交 "+list.length}
          onClick={()=>select(tag===active?"":tag)}>
          <span>{tag.split(/\s*\/\s*/).at(-1)}</span><b>{correct}/{list.length}</b>
          <i><em style={{width:100*correct/list.length+"%"}}/><em style={{width:100*prompted/list.length+"%"}}/></i>
        </button>;
      })}</div>
    </div>;
  }
  return <section className={styles.panel} aria-label="知识与能力画像">
    <header className={styles.panelHead}>
      <div><h2><BookOpen size={16}/> 知识与能力</h2><p>本学期 · 独立答对 / 已交次数</p></div>
      <Link className={styles.textLink} href={matrixHref}>矩阵 <ArrowUpRight size={13}/></Link>
    </header>
    {failed?<p className={styles.message}>读取失败 <button className={styles.textLink} onClick={()=>{fail(false);reload(n=>n+1)}}>重试</button></p>:
    !rows?<LoadingState label="正在读取作答…"/>:!submitted.length?<p className={styles.message}>暂无已交作答，无法分析知识与能力。</p>:<>
      <div className={styles.learnGrid}>
        {group(submitted,knowledge,topic,t=>{chooseTopic(t);chooseSkill("")})}
        {group(withinTopic,ability,skill,chooseSkill)}
      </div>
      <div className={styles.scopeHint}>
        <span>独立答对</span><span>提示答对</span>点选标签看作答
      </div>
      {(topic||skill)&&<div className={styles.scopeEvidence}>
        <button className={styles.textLink} onClick={()=>{chooseTopic("");chooseSkill("")}}>清除筛选</button>
        <h3>{[topic,skill].filter(Boolean).join(" × ")} · {evidence.length} 次</h3>
        <div>{evidence.map(row=><Link key={row.responseId} href={responsePath(matrixHref,row)}>
          <span>{row.stemPreview||row.materialTitle||"查看题面"}</span>
          <small>{shortDate(row.occurredAt)} · {responseLabel(row)} ↗</small>
        </Link>)}</div>
      </div>}
    </>}
  </section>;
}
