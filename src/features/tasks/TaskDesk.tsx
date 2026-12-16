"use client";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import {useEffect,useState} from "react";
import {Bot,RefreshCw,ArrowUpRight,Copy,ChevronRight} from "lucide-react";
import {requestJson} from "@/lib/api-client";
import {useCommand} from "@/features/dashboard/CommandContext";
import {DynamicReportRenderer} from "@/features/b4-ui/DynamicReportRenderer";
import type {checkpointIndex,readTask} from "@/services/b4-ui/task-surface";
import FeedbackTaskWorkspace from "@/features/feedback/FeedbackTaskWorkspace";
import "./TaskDesk.css";

type Job=NonNullable<Awaited<ReturnType<typeof readTask>>>;
type Feed={jobs:Awaited<ReturnType<typeof checkpointIndex>>;task:Job|null};
const date=(v:number)=>new Date(v).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
const states={completed:"已记录完成",pending:"待处理",failed:"失败",verify_receipt:"核对回执"};
const kinds={feedback_item:"反馈",recording:"录音",response:"作答",reward:"奖励",commitment:"承诺",external:"外部结果"};
const link=(id:string,rev?:number)=>"/tasks?"+new URLSearchParams({jobId:id,...(rev?{revision:String(rev)}:{})});

function CopyTask({text,label}:{text:string;label:string}){
  const [note,set]=useState("");
  return <><button className="task-primary" onClick={async()=>{
    try{await navigator.clipboard.writeText(text);set("已复制，请在外部 Agent 中提交")}catch{set("复制失败，请检查剪贴板权限")}
  }}><Copy size={14}/>{label}</button><small role="status">{note}</small></>
}

function Evidence({session}:{session:Job["sessions"][number]}){
  const [report,set]=useState<{definition:unknown}|null>();
  const {workspaceState}=useCommand();
  const params=new URLSearchParams({semesterId:session.semesterId,sessionId:session.id,sessionCode:session.code,...(session.classId?{classId:session.classId}:{})});
  return <section className="task-evidence">
    <div className="task-row"><b>{session.class?.name} · {session.displayLabel||session.date}</b><small>{session.date}</small></div>
    <p className="task-source">ST 已记录　录音 {session._count.recordings}　·　STEP 传入 {session._count.stepBridgeTransfers}　·　材料处理批次 {session._count.feedbackIntakeRuns}</p>
    {(!session._count.recordings||!session._count.stepBridgeTransfers||!session._count.feedbackIntakeRuns)&&
      <p className="task-missing">未见{[!session._count.recordings&&"录音",!session._count.stepBridgeTransfers&&"STEP 传入",!session._count.feedbackIntakeRuns&&"材料处理批次"].filter(Boolean).join("、")}记录。是否需要补充，请按本次课堂实际情况核对。</p>}
    <div className="task-row">
      <Link href={"/semesters/"+session.semesterId+"?"+params}>课堂事件 {session._count.events} ↗</Link>
      <Link href={"/questions?"+params}>作答记录 {session._count.questionResponses} ↗</Link>
      <Link href={"/teaching?view=prep&"+params}>备课 ↗</Link>
      {session.classId&&<button onClick={async()=>{
        if(report){set(undefined);return}
        try{set(await requestJson<{definition:unknown}>("/api/b4/reports/query",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({queryId:"b4.metrics.overview",params:{semesterId:session.semesterId,classIds:[session.classId]}})}))}catch{set(null)}
      }}>{report?"收起":report===null?"读取失败，重试":"查看班级实时指标"}</button>}
    </div>
    {report&&<DynamicReportRenderer density="chat" definition={{...report.definition as object,generationPreference:workspaceState?.presentation.preference??"auto"}}/>}
  </section>
}

function Task({job}:{job:Job}){
  const [guide,write]=useState("");
  const [filter,setFilter]=useState("all");
  const [plan,edit]=useState("");
  const [opened,remember]=useState<string[]>([]);
  const {workspaceState}=useCommand();
  const {snapshot:s}=job;
  const historical=job.revision!==job.latest;
  const done=s.results.filter(i=>i.status==="completed").length;
  const verify=s.results.some(i=>i.status==="verify_receipt");
  const products=new Map(job.feedback.map(item=>[item.id,item]));
  const blocks={
    guidance:(s.questions.length||verify)?<section className="task-attention">
      <h3>助教提问 · 待核对</h3>
      {verify&&<p>外部结果尚未核实。请核对回执，避免重复执行。</p>}
      {s.questions.map((q,i)=><p key={i}>{q}</p>)}
    </section>:null,
    products:<section><div className="task-row"><h3>助教记录的阶段产物</h3>
      <select aria-label="筛选产物" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="all">全部状态</option>{Object.entries(states).map(([key,title])=><option key={key} value={key}>{title}</option>)}
      </select></div>
      {!s.results.length&&<p>未记录阶段产物</p>}
      {s.results.filter(r=>filter==="all"||r.status===filter).map((r,i)=><div className="task-result" key={i}>
        <span data-state={r.status}>{states[r.status]}</span><b>{kinds[r.kind??"external"]}</b>{r.kind==="feedback_item"&&products.has(r.ref)?<span title={r.ref}>{products.get(r.ref)?.student?.name??"班级反馈"} · 交接 r{r.version} · 当前 r{products.get(r.ref)?.itemRevision} · {products.get(r.ref)?.approvedAt?"已审批":"未审批"}</span>:<small>{r.ref} · {r.version}</small>}
      </div>)}</section>,
    observations:s.sessionIds.length?<section><h3>关联课堂 · 当前事实</h3>{job.sessions.map(v=><Evidence key={v.id} session={v}/>)}
      {job.sessions.length<s.sessionIds.length&&<p>部分课次已不可用</p>}</section>:null,
    feedback:s.planIds.length?<section><h3>反馈与审核 · 当前版本</h3>
      {job.plans.map(p=><div className="task-row" key={p.id}><span>{p.displayName||"反馈计划"}</span>
        {!historical&&<button onClick={()=>{remember(old=>old.includes(p.id)?old:[...old,p.id]);edit(plan===p.id?"":p.id)}}>{plan===p.id?"收起":"核对与编辑"}</button>}
        <Link href={"/feedback?"+new URLSearchParams({semesterId:p.semesterId,planId:p.id,...(p.classId?{classId:p.classId}:{})})}>打开计划 ↗</Link>
      </div>)}
      {job.plans.length<s.planIds.length&&<p>部分计划已归档或不可用</p>}
      {job.plans.filter(p=>opened.includes(p.id)).map(p=><div hidden={plan!==p.id} key={p.id}><FeedbackTaskWorkspace embedded initialPlanId={p.id}/></div>)}
    </section>:null,
    next:s.next.length?<section><h3>建议下一步</h3>{s.next.map((n,i)=><p key={i}>{n}</p>)}</section>:null,
  };
  const order=Array.from(new Set(["guidance" as const,...(s.panels??[]),...Object.keys(blocks) as (keyof typeof blocks)[]]));
  return <article>
    <div className="task-row"><small>检查点 r{job.revision} · {date(job.at)} · 非实时运行状态</small>
      {job.revision>1&&<a href={link(job.id,job.revision-1)}>上一版</a>}
      {historical&&<a href={link(job.id)}>返回最新</a>}
    </div>
    <h2>{s.goal}</h2>
    <div className="task-row"><span>{s.sessionIds.length} 课次 · {s.studentIds.length?s.studentIds.length+" 名指定学生":"未单列学生"} · {s.planIds.length} 计划</span>
      {s.results.length>0&&<><progress value={done} max={s.results.length}/><small>交接记录 {done}/{s.results.length} 项完成</small></>}
    </div>
    {order.map(k=><div key={k}>{blocks[k]}</div>)}
    {!historical&&<section><h3>交回外部 Agent</h3>
      <textarea aria-label="补充指导" placeholder="补充指导，或留空按当前记录继续" value={guide} onChange={e=>write(e.target.value)}/>
      <div className="task-row"><CopyTask label="复制继续任务" text={JSON.stringify({operation:"get_checkpoint",jobId:job.id,revision:job.revision,instruction:"先核对最新版本和回执，保留教师修改，仅恢复未完成项。不得代批、发送或重复执行。",guidance:guide})}/>
      <Link href="/approvals">审批中心 <ArrowUpRight size={14}/></Link></div>
    </section>}
  </article>
}

export default function TaskDesk(){
 const params=useSearchParams();
 const {semesterId,workspaceState,reload}=useCommand();
 const [data,set]=useState<{url:string;feed:Feed}>();
 const [error,fail]=useState(false);
 const [refresh,update]=useState(0);
 const [delegating,toggle]=useState(params.has("delegate"));
 const [goal,change]=useState("处理本次课后工作，整理课堂证据和作答，生成反馈草稿，列出待确认事项与下次练习建议。");
 const url="/api/tasks?"+params;
 useEffect(()=>{
   const c=new AbortController();
   const read=()=>requestJson<Feed>(url,{signal:c.signal}).then(feed=>{if(!c.signal.aborted){set(old=>old?.url===url && old.feed.task && feed.task && old.feed.task.id!==feed.task.id ? old : {url,feed});fail(false)}}).catch(()=>{if(!c.signal.aborted)fail(true)});
   void read();
   const tick=setInterval(()=>{
     if(document.hidden)return;
     requestJson<Feed>(url,{signal:c.signal}).then(next=>{
       if(!c.signal.aborted)set(old=>old?.url===url && old.feed.task ? {url,feed:{...next,task:old.feed.task}}:old);
     }).catch(()=>{if(!c.signal.aborted)fail(true)});
   },15000);
   return ()=>{clearInterval(tick);c.abort()};
 },[url,refresh]);
 const feed=data?.url===url?data.feed:null;
 const task=feed?.task;
 const scope=Object.fromEntries(["classId","studentId","sessionId","sessionCode"].flatMap(k=>params.get(k)?[[k,params.get(k)]]:[]));
 return <div className="task-desk">
   <header><Bot/><h1>Agent 任务</h1><button onClick={()=>{reload();update(v=>v+1)}}><RefreshCw size={14}/>刷新</button><button className="task-primary" onClick={()=>toggle(!delegating)}>委派任务</button></header>
   {error&&<p role="alert">检查点读取失败，请刷新。已显示的记录可能过期。</p>}
   {task && !params.has("revision") && feed?.jobs.some(j=>j.id===task.id&&j.revision>task.revision)&&
     <p role="status">有新交接，请保存当前编辑后刷新。</p>}
   <div className="task-columns"><aside><h3>最近交接 · 全部学期</h3>
    {feed?.jobs.map(j=><Link key={j.id} href={link(j.id)} aria-current={task?.id===j.id?"page":undefined} onClick={()=>toggle(false)}>
      <b>{j.title}</b><small>{date(j.at)}　{j.meta} <ChevronRight size={13}/></small></Link>)}
    {feed&&!feed.jobs.length&&<p>暂无交接记录</p>}
   </aside>
   {delegating||(!task&&feed&&!params.has("jobId"))?<article><h2>委派给外部助教</h2>
     <p>使用 student-track-after-class · {params.has("sessionId")?"当前课次":params.has("classId")?"当前班级":"请在任务中注明班级和日期"}</p>
     <textarea aria-label="任务目标" value={goal} onChange={e=>change(e.target.value)}/>
     <div className="task-row"><CopyTask label="复制委派内容" text={goal+"\n"+JSON.stringify({skill:"student-track-after-class",semesterId,...scope,preference:workspaceState?.presentation.preference??"auto",instruction:"使用面向教师的简洁中文，内部编号和技术字段只放在引用中。按阶段 save_checkpoint，遇到不确定项记录 questions，保留已完成项。等待教师审批，不对外发送。"})}/></div></article>
   :task?<Task key={task.id+":"+params.get("revision")} job={task}/>:<p>{feed?"该检查点不可用":error?"暂时无法读取":"读取交接记录…"}</p>}
   </div>
 </div>
}
