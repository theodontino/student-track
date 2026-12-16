"use client";
import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import Link from "next/link";
import { BookOpenCheck, CalendarClock, GraduationCap, ListChecks, MessagesSquare, SlidersHorizontal, Copy } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { B5LedgerAndApprovalPanels } from "./B5LedgerAndApprovalPanels";
import { B4LessonPrepSlice, type LessonPrepSessionOption, type SelectionSnapshotOption } from "./B4LessonPrepSlice";
import { ClassResearch } from "./ClassResearch";
import "./DomainWorkspace.css";

const sections = {
  classes: {title:"班级与课堂",icon:GraduationCap,views:{overview:"班级发展",policy:"教学政策",research:"指标研究"}},
  teaching:{title:"教学",icon:CalendarClock,views:{schedule:"教学安排",prep:"智能备课",interventions:"干预与落实",methods:"方法与工具"}},
  clients:{title:"客户",icon:MessagesSquare,views:{service:"服务与承诺",relationships:"客户关系",renewal:"续班经营"}},
  approvals:{title:"审批中心",icon:ListChecks,views:{queue:"审批批次",operations:"运行与授权"}},
  rules:{title:"规则与清算",icon:SlidersHorizontal,views:{lab:"规则实验室",evidence:"评价依据",reset:"元素分清算"}},
};
type Term={id:string;name:string;startDate:string;endDate:string};
type Group={id:string;name:string;code:string};
type Student={id:string;name:string;classId:string|null};
type Sources={sessions:LessonPrepSessionOption[];selectionSnapshots:SelectionSnapshotOption[]};

function useResource<T>(url:string){
  const [retry,setRetry]=useState(0);
  const [result,setResult]=useState<{url:string;data?:T;error?:string}>();
  useEffect(()=>{
    if (!url) return;
    const controller=new AbortController();
    requestJson<T>(url,{signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted)setResult({url,data});
    }).catch(err=>{
      if(!controller.signal.aborted)setResult({url,error:err instanceof Error?err.message:"读取失败"});
    });
    return ()=>controller.abort();
  },[url,retry]);
  const current=result?.url===url?result:null;
  return {data:current?.data,status:current?.error?<p role="alert">{current.error} <button onClick={()=>setRetry(v=>v+1)}>重试</button></p>:url&&!current?<p role="status">加载中…</p>:null};
}

export function DomainWorkspace({domain}:{domain:keyof typeof sections}){
  const search=useSearchParams();
  const pathname=usePathname();
  const {title,icon:Icon,views}=sections[domain];
  const entries=Object.entries(views);
  const view=entries.find(([key])=>key===search.get("view"))?.[0]??entries[0][0];
  const global=domain==="approvals";
  const terms=useResource<Term[]>(global?"":"/api/semesters");
  const term=terms.data?.find(t=>t.id===search.get("semesterId"))??terms.data?.[0];
  const semesterId=term?.id??"";
  const classes=useResource<{classes:Group[]}>(semesterId?"/api/semesters/"+encodeURIComponent(semesterId):"");
  const students=useResource<Student[]>(semesterId?"/api/students?semesterId="+encodeURIComponent(semesterId):"");
  const groups=classes.data?.classes??[];
  const all=students.data??[];
  const requested=all.find(s=>s.id===search.get("studentId"));
  const group=groups.find(g=>g.id===search.get("classId"))??groups.find(g=>g.id===requested?.classId)
      ??groups.find(g=>all.some(s=>s.classId===g.id))??groups[0];
  const classId=group?.id??"";
  const roster=all.filter(s=>s.classId===classId);
  const studentId=(roster.find(s=>s.id===requested?.id)??roster[0])?.id??"";
  const person=["interventions","service","relationships","lab","evidence","research"].includes(view);
  const scope={semesterId,classId,studentId};
  const invalid=!global&&(
    (search.get("semesterId")&&search.get("semesterId")!==semesterId)||
    (search.get("classId")&&search.get("classId")!==classId)||
    (person&&search.get("studentId")&&search.get("studentId")!==studentId)
  );
  const waiting=terms.status??classes.status??students.status??(invalid?<p role="alert">原学期、班级或学生已不可用，请重新选择。 <Link href={pathname+"?view="+view}>使用默认范围</Link></p>:null);
  const query=new URLSearchParams(search);
  if (!global && !waiting) {
    for (const [k,v] of Object.entries(scope)) {
      if(v&&(k!=="studentId"||person||requested?.id===studentId))query.set(k,v);
      else query.delete(k);
    }
  }
  function update(key:string,value:string){
    const next=new URLSearchParams(query);
    if(key==="semesterId")next.delete("classId");
    for(const k of ["studentId","sessionId","sessionCode","selectionId","class"])next.delete(k);
    next.set(key,value);
    window.history.pushState(null,"",pathname+"?"+next);
    window.dispatchEvent(new Event("st-scope-change"));
  }
  const normalized=query.toString();
  const blocked=!!waiting;
  useEffect(()=>{
    if(global||blocked||!semesterId)return;
    const url=new URL(location.href);
    if (url.pathname!==pathname || url.searchParams.toString()!==search.toString() || url.search.slice(1)===normalized)return;
    url.search=normalized;
    window.history.replaceState(null,"",url);
    window.dispatchEvent(new Event("st-scope-change"));
  },[global,blocked,semesterId,pathname,normalized,search]);
  return <div className="st-domain" data-view={view}>
    <header className="domain-head"><h1><Icon size={22}/>{title}</h1>
      {!global&&<div className="domain-actions">
        <select aria-label="选择学期" value={semesterId} onChange={e=>update("semesterId",e.target.value)}>{terms.data?.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select aria-label="选择班级" value={classId} onChange={e=>update("classId",e.target.value)}>{groups.map(g=><option key={g.id} value={g.id}>{g.name||g.code}</option>)}</select>
        {person&&<select aria-label="选择学生" value={studentId} onChange={e=>update("studentId",e.target.value)}>{roster.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>}
      </div>}
    </header>
    <nav aria-label={title+"视图"}>{entries.map(([key,label])=>{
      const p=new URLSearchParams(normalized);p.set("view",key);
      return <Link href={pathname+"?"+p} key={key} aria-current={view===key?"page":undefined}>{label}</Link>;
    })}
    {domain==="classes"&&<Link href={"/semesters/"+encodeURIComponent(semesterId)}>课次记录 ↗</Link>}
    {domain==="clients"&&<Link href={"/history?"+normalized}>反馈历史 ↗</Link>}
    </nav>
    {waiting??(!global&&!term?<Link href="/semesters">创建学期</Link>:!global&&!classId?<Link href={"/semesters/"+semesterId}>管理班级</Link>:
     <div key={[view,semesterId,classId,studentId].join(":")}>
      {view==="research"&&term?<ClassResearch {...scope} classes={groups} activeSemester={term}/>:
        domain==="teaching"&&view!=="interventions"?<Teaching view={view} semesterId={semesterId} classId={classId}/>:
        person&&!studentId?<p>当前班级暂无可选学生。</p>:
        <B5LedgerAndApprovalPanels {...scope} view={view}/>}
     </div>)}
  </div>;
}

function Teaching({view,classId,semesterId}:{view:string;classId:string;semesterId:string}){
  const params=useSearchParams();
  const base=new URLSearchParams({semesterId,classId});
  const {data,status}=useResource<Sources>(view==="methods"?"":"/api/b4/lesson-prep/preview?"+base);
  const [message,notify]=useState("");
  async function copy(task:string,sessionId?:string){
    try{
      await navigator.clipboard.writeText(task+"\n"+new URLSearchParams({semesterId,classId,...(sessionId?{sessionId}:{})}));
      notify("任务已复制，在外部 Agent 中继续");
    } catch {notify("无法访问剪贴板，请检查权限")}
  }
  const tools=[["课后处理","/feedback"],["STEP 接收","/step-inbox"],["试卷分析","/questions"],["手动评分","/quick-score"],["教学总结","/daily-report"]];
  const task="请用 student-track-after-class 核对本班课后材料、归档证据、生成待审反馈并列出未决事项。外部披露须有授权，未经批准不执行正式操作，不发送。";
  if(view==="prep")return <div id="lesson-prep">{status}{data&&<B4LessonPrepSlice semesterId={semesterId} {...data} initialSession={params.get("sessionId")} initialSelection={params.get("selectionId")}/>}</div>;
  return <>
    <div className="domain-actions">{tools.map(([label,path])=><Link key={path} href={path+"?"+base}>{label} ↗</Link>)}</div>
    <p role="status" aria-live="polite">{message}</p>
    {view==="methods"?<div id="b5-teaching-tools" className="domain-stack">
      <section><h3>教学方法库</h3><p>选择方法，交给助教结合本班证据与时间预算讨论教学安排。</p>
       {["VPS","断点四判据","停钉探递退","ChemReview"].map(method=><div className="domain-row" key={method}><strong>{method}</strong><button onClick={()=>copy("请按已确认的 "+method+" 方法和本班政策拟定教学安排，列出依据、时间预算和待核实事项。未提供方法定义时请询问，不要自行推测。仅讨论。")}><Copy size={14}/>复制讨论任务</button></div>)}</section>
      <section><h3>可信 Skill · 课后助教</h3><p>student-track-after-class · v1 · 本地 Agent</p><p>使用所选班级和课次的已授权材料，核查记录并生成待审反馈。对外披露另行授权，实际发送由教师完成。</p><button onClick={()=>copy(task)}>复制 Skill 输入</button></section>
    </div>:<section><h3><BookOpenCheck size={17}/>课次安排</h3>{status}
      {data&&!data.sessions.length&&<p>本班暂无可备课课次。<Link href={"/semesters/"+semesterId}>查看学期安排</Link></p>}
      {data?.sessions.map(s=><div key={s.id} className="domain-row">
        <time>{s.date}</time><Link href={"/semesters/"+semesterId+"?sessionId="+encodeURIComponent(s.id)}>{s.displayLabel||s.code}</Link>
        <Link href={"/teaching?"+new URLSearchParams({semesterId,classId,sessionId:s.id,view:"prep"})}>备课</Link>
        <button onClick={()=>copy(task,s.id)}>复制课后任务</button>
      </div>)}
    </section>}
  </>;
}
