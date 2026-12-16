"use client";

import { useEffect, useState } from "react";
import { RefreshCw, Files } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { methods, presets, fromPreset, type Workflow } from "@/lib/contracts/teaching-skills";
import type { SkillRunSummary } from "@/lib/contracts/skill-runs";

const endpoint = "/api/teaching/skill-runs";
const stateLabel = { active:"执行中", blocked:"等待处理", failed:"执行失败", completed:"已报告完成" };
const actions: Record<string,string> = {start:"开始",call:"调用",advance:"交接",blocked:"待处理",failed:"失败",resume:"恢复",review:"评价"};
const ratings = {accepted:"可采用", rework:"需要返工", rejected:"不采用"};
const formatTime = (iso:string) => new Date(iso).toLocaleString("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit"});

function reusable(run: SkillRunSummary): Workflow {
  // Only use trusted preset definitions. No run notes, scope, goals, reviews,
  // artifact contents or student identifiers are part of a reusable template.
  const ids = [...new Set(run.steps.map(s=>s.base))];
  const [base,...chain] = ids;
  const usedMethods = methods.filter(name=>run.steps.some(s=>s.method===name));
  const method = usedMethods.length===1?usedMethods[0]:null;
  const lessons = [
    ...ids.map((id,i)=>{
      const calls=[...new Set(run.events.filter(e=>e.index===i&&e.ok&&e.operation&&presets[id].tools.includes(e.operation)).map(e=>e.operation))];
      return (i+1)+". "+presets[id].name+" · "+presets[id].steps+(calls.length?" 上次已验证的调用顺序："+calls.join(" → "):"");
    }),
    ...(run.events.some(event=>!event.ok)?["出现局部异常时先核对已保存成果与版本，保留成功项，仅恢复受影响的步骤。"]:[]),
    ...(run.review?.interventions?["需要教师判断时集中列出证据与备选项，收到决定后再继续。"]:[]),
  ];
  return {
    ...fromPreset(base), chain, method,
    name: presets[base].name+" · 复用候选",
    input: [...new Set(ids.map(id=>presets[id].input))].join("；"),
    steps: lessons.join("\n"),
    output: ids.map(id=>presets[id].output).join("；"),
    lesson: ids.includes("st-lesson-prep") ? fromPreset("st-lesson-prep").lesson : undefined,
    enabled:false,share:false,
  };
}

function Review({run,onReview}:{run:SkillRunSummary;onReview:(run:SkillRunSummary)=>void}){
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState("");
  async function submit(form:HTMLFormElement){
    if(busy)return;
    const data=new FormData(form);
    const secret=form.elements.namedItem("teacher") as HTMLInputElement;
    secret.value="";
    const reason=String(data.get("reason")??"").trim();
    if(!reason){fail("请填写采用依据或具体的改进意见。");return}
    setBusy(true);
    fail("");
    try{
      const result=await requestJson<SkillRunSummary>(endpoint,{
        method:"POST", headers:{"Content-Type":"application/json","x-st-teacher-confirmation":String(data.get("teacher"))},
        body:JSON.stringify({runId:run.id,expectedRevision:run.revision,rating:data.get("rating"),reason,interventions:Number(data.get("interventions"))}),
      });
      onReview(result);
    }catch(e){fail(e instanceof Error?e.message:"评价保存失败，请刷新后重试。")}
    finally{setBusy(false)}
  }
  return <form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}}>
    <h3>评价本次执行</h3>
    <p>评价仅用于复盘。教案、反馈和其他正式操作仍需单独审核。</p>
    <fieldset disabled={busy}>
      <div className="skill-budget">
        <label>结果<select name="rating" required defaultValue="">
          <option value="" disabled>请选择</option>
          {Object.entries(ratings).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>教师介入次数<input required name="interventions" type="number" min="0" step="1"/></label>
      </div>
      <label>评价理由<textarea name="reason" rows={3} required maxLength={2000} placeholder="哪些步骤有效？哪里需要重新处理？请勿填写学生信息。"/></label>
      <label>教师确认凭据<input name="teacher" type="password" autoComplete="off" required placeholder="仅用于本次评价"/></label>
      <button type="submit">保存评价</button>
    </fieldset>
    {error&&<p role="alert">{error}</p>}
  </form>;
}

function RunDetail({run,onReuse,onReview}:{run:SkillRunSummary;onReuse:(value:Workflow)=>void;onReview:(run:SkillRunSummary)=>void}){
  const calls=run.events.filter(e=>e.operation);
  const failures=run.events.filter(e=>!e.ok).length;
  const elapsed=Date.parse(run.updatedAt)-Date.parse(run.createdAt);
  const terminal=run.state==="completed"||run.state==="failed";
  return <section>
    <div className="skill-header">
      <h3>{run.goal}</h3>
      {run.state==="completed"&&run.steps.length>0&&<button onClick={()=>onReuse(reusable(run))}><Files size={14}/>提炼为个人流程</button>}
    </div>
    <small>{stateLabel[run.state]} · r{run.revision} · 最后更新 {formatTime(run.updatedAt)}</small>
    <div className="skill-metrics">
      <span>业务调用<b>{calls.length}</b></span>
      <span>异常记录<b>{failures}</b></span>
      <span>记录跨度<b>{Math.max(0, Math.round(elapsed/1000))} 秒</b></span>
      <span>Token<b>{run.usage.tokens?.toLocaleString()??"未知"}</b></span>
      <span>费用<b>{run.usage.cost??"未知"}</b></span>
    </div>
    <p>记录跨度从创建至最后更新。只统计已记录的操作，未上报的模型用量保持未知。</p>
    <div className="skill-chain">
      <ol>{run.steps.map((step,i)=><li key={i}>
        <span>{i+1}</span><div><b>{step.name}</b> <small>{step.method??""} · v{step.version}{step.revision>0&&" · r"+step.revision}</small>
        <small>{presets[step.base].name}{!terminal&&i===run.current?" · 当前步骤":""}</small></div>
      </li>)}</ol>
    </div>
    <details><summary>运行轨迹 · {run.events.length} 条</summary>
      {run.events.map((evt,i)=><div className="skill-event" key={i}>
        <small>{formatTime(evt.at)}</small>
        <span>{run.steps[evt.index]?.name} · {evt.operation??actions[evt.action]??evt.action}
          {evt.note&&<small>{evt.note}</small>}
          {evt.fingerprint&&<small title={evt.fingerprint}>证据指纹 {evt.fingerprint.slice(0,12)}</small>}
        </span>
        <span data-ok={evt.ok}>{evt.ok?"已记录":"异常"}{evt.elapsedMs!=null&&" · "+evt.elapsedMs+" ms"}</span>
      </div>)}
    </details>
    {run.review?<div className="skill-review">
      <b>教师评价 · {ratings[run.review.rating]}</b>　<small>介入 {run.review.interventions} 次 · {formatTime(run.review.at)}</small>
      <p>{run.review.reason}</p>
    </div>:terminal?<Review run={run} onReview={onReview}/>:<p>待运行结束后评价。</p>}
  </section>;
}

export function SkillRuns({initialId,semesterId,classId,onReuse}:{initialId:string;semesterId:string;classId:string;onReuse:(value:Workflow)=>void}){
  const [rows,setRows]=useState<SkillRunSummary[]>();
  const [selected,setSelected]=useState(initialId);
  const [reload,refresh]=useState(0);
  const [failed,fail]=useState(false);
  const [filter,change]=useState("all");
  useEffect(()=>{
    const c=new AbortController();
    requestJson<SkillRunSummary[]>(endpoint+"?"+new URLSearchParams({semesterId,classId}),{signal:c.signal,cache:"no-store"})
      .then(data=>{if(!c.signal.aborted){setRows(data);fail(false)}})
      .catch(()=>{if(!c.signal.aborted)fail(true)});
    return ()=>c.abort();
  },[semesterId,classId,reload]);
  const visible=rows?.filter(row=>filter==="all"||filter===row.state);
  const scored=visible?.filter(x=>x.review)??[];
  const run=selected?visible?.find(row=>row.id===selected):visible?.[0];
  return <div className="domain-stack">
    <section>
      <div className="skill-header"><h3>本班运行记录</h3>
        <select aria-label="运行状态" value={filter} onChange={e=>{change(e.target.value);setSelected("")}}>
          <option value="all">全部状态</option>
          {Object.entries(stateLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select>
        <button onClick={()=>{setRows(undefined);fail(false);refresh(n=>n+1)}}><RefreshCw size={14}/>刷新</button>
      </div>
      {visible&&<p>最近 {visible.length} 条 · 已评价 {scored.length} · 可采用 {scored.filter(x=>x.review?.rating==="accepted").length} · 需返工 {scored.filter(x=>x.review?.rating==="rework").length} · 介入 {scored.length?scored.reduce((sum,x)=>sum+(x.review?.interventions??0),0)+" 次":"未知"}</p>}
      {failed?<p role="alert">记录读取失败，请刷新后重试。</p>:!visible?<p>正在读取运行记录…</p>:visible.length===0?
        <p>{rows?.length?"没有符合筛选条件的记录。":"本班尚无通过 MCP 启动的流程。"}</p>:
        <div className="skill-history">{visible.map(row=><button key={row.id} onClick={()=>setSelected(row.id)} aria-pressed={row.id===run?.id}>
          <small>{formatTime(row.createdAt)}</small><span>{row.goal}</span><span>{stateLabel[row.state]}</span>
          <small>{row.review?ratings[row.review.rating]:"未评价"}</small>
        </button>)}</div>}
    </section>
    {selected&&rows&&!run&&<p role="alert">当前列表找不到指定记录，请重新选择。</p>}
    {run&&!failed&&<RunDetail key={run.id+run.revision} run={run} onReuse={onReuse}
      onReview={updated=>setRows(old=>old?.map(row=>row.id===updated.id?updated:row))}/>}
  </div>;
}
