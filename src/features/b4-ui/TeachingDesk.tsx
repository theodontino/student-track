"use client";
import { useState } from "react";
import type { teachingDesk } from "@/services/b4-ui/teaching-desk";
import type { PostAction } from "./B5LedgerAndApprovalPanels";
export type Desk=Awaited<ReturnType<typeof teachingDesk>>;
const field="block w-full rounded border p-1.5";
const button="rounded border px-2 py-1 disabled:opacity-50";
const box="rounded-lg border p-3 space-y-2 text-xs scroll-mt-24";
const val=(f:FormData,k:string)=>String(f.get(k)??"").trim();

export function TeachingDesk({desk:d,scope,stage,view}:{view:string;desk:Desk;scope:{semesterId:string;classId:string;studentId:string};stage:PostAction}){
  const [notice,setNotice]=useState("");
  async function drafts(planId:string){
    const items=d.approved.filter(i=>i.planId===planId);
    setNotice("");
    try{
      const res=await fetch("/api/report/feedback-plans/"+encodeURIComponent(planId),{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"export_wecom_drafts",itemIds:items.map(i=>i.id)})});
      if(!res.ok)throw new Error("导出被阻断，请核对计划和版本");
      const packet=await res.json();
      if(packet.items?.length!==items.length||items.some(i=>!packet.items.some((x:{itemId:string;text:string})=>x.itemId===i.id&&x.text===i.finalText?.trim())))
        throw new Error("反馈已变化，请刷新后重新核对");
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([JSON.stringify(packet,null,2)],{type:"application/json"}));
      a.download="wecom-drafts_"+planId+".json";a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      setNotice("已生成 "+items.length+" 份草稿包。尚未填入或发送。");
    }catch(e){setNotice(e instanceof Error?e.message:"无法导出");}
  }
  const [query,setQuery]=useState("");
  const [reading,readItem]=useState("");
  const active=d.feedback.find(item=>item.id===reading)??d.feedback[0];
  const [selected,setSelected]=useState<string[]>([]);
  const {semesterId,classId,studentId}=scope;
  const current=d.policies[0];
  const decide=(title:string,request:Record<string,unknown>)=>{
    const payload={semesterId,classId,...request};
    stage("approvals",{action:"freeze",payload:{batchType:"teaching_decision",title,items:[{itemId:crypto.randomUUID(),summary:title,payload}]}},title,payload);
  };
  const chosen=d.feedback.filter(i=>selected.includes(i.id+":"+i.finalTextHash));
  return <>
    {view==="interventions"&&<section className={box} id="rc-profile">
      <h3 className="text-base font-semibold">{d.member.student.name} · {d.member.student.studentId}</h3>
      <p>机构名册 · {d.member.rosterStatus==="ACTIVE"?"在读":"停读"}　<a className="underline" href={"/students/"+encodeURIComponent(studentId)}>独立档案</a></p>
      {!d.school.length&&<p>校内身份待核实</p>}
      {d.school.map((s,i)=><p key={i}>校内 · {s.school.name} / {s.grade} / {s.administrativeClass}　{s.effectiveFrom} 至 {s.effectiveThrough}</p>)}
      <details><summary>观察与落实 · 截至 {new Date(d.asOf).toLocaleString()}</summary>
        {d.observations.map((r,i)=><div key={i} className="border-t py-2">{i?"客户关系":"学习能力"} · {!r?"缺少有效观察窗口":<>
          {Object.entries(r.metrics).map(([k,m])=><p key={k}>{k==="observation"?"有效观察":k==="special"?"到期专项":"基础落实"} {m.numerator} / {m.denominator??"未知"} · 已核实 {m.known} · {m.value===null?"覆盖不足或不适用":(m.value*100).toFixed(1)+"%"}</p>)}
          {r.windows.map(w=><p key={w.id}>{w.from} 至 {w.through} · r{w.revision}</p>)}</>}</div>)}
      </details>
      <details><summary>事件与作答 · 已交 {d.submitted}（独立 {d.independent}，提示 {d.prompted}）· 缺交 {d.missing}</summary>
        <input className={field} placeholder="日期、事件、题干或知识标签" aria-label="筛选个人证据" value={query} onChange={e=>setQuery(e.target.value)}/>
        <div className="max-h-72 overflow-auto">
          {d.events.filter(e=>[e.session.date,e.type,e.description].join(" ").includes(query)).map(e=><p key={e.id} className="border-t py-2">{e.session.date} · {e.type} · {e.description} {e.recordingId&&e.audioOffsetMs!==null&&<>录音 {e.recordingId} · {e.audioOffsetMs/1000} 秒</>}</p>)}
          {d.answers.filter(a=>[a.occurredAt,a.questionVersion.stemText,...a.questionVersion.annotations.map(t=>t.tag)].join(" ").includes(query)).map(a=><details key={a.id} className="border-t py-2"><summary>{a.occurredAt} · {a.submissionStatus} · {a.assistLevel} · {a.outcome}</summary>{a.questionVersion.stemText}<p>{a.questionVersion.annotations.map(t=>t.dimension+" · "+t.tag+" ("+t.source+")").join(" / ")}</p>题面版本 {a.questionVersionId}</details>)}
        </div>
      </details>
      <details><summary>学习特征 · 仅记录可核实行为，不计分</summary>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const label=val(f,"label");
          decide("学习特征 · "+label,{kind:"trait",studentId,label,evidence:val(f,"evidence"),review:val(f,"review"),state:val(f,"state"),expectedRevision:d.traits.find(t=>t.label===label)?.revision??0});}}>
          <label>特征<input name="label" required className={field}/></label><label>观察依据<input name="evidence" required className={field}/></label>
          <label>复查日期<input type="date" name="review" required className={field}/></label>
          <label>处理方式<select name="state" className={field}><option value="candidate">登记候选</option><option value="confirmed">确认或复查</option><option value="withdrawn">撤回</option></select></label>
          <button className={button}>冻结特征记录</button>
        </form>
        {d.traits.map(t=><p key={t.label+t.revision}>{t.label} · r{t.revision} · {t.state} · {t.evidence} · 复查 {t.review}</p>)}
      </details>
    </section>}
    {view==="policy"&&<section className={box} id="rc-policy">
      <h3 className="font-semibold text-sm">班级发展目标与教学政策</h3>
      <p>{d.currentPolicy?d.currentPolicy.goal+" · "+d.currentPolicy.constraint:"今日无生效政策"} · 教案按实际课次日期匹配</p>
      <details><summary>制定、修订或退出</summary>
        <form key={current?.revision??0} className="grid gap-2 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
          decide("班级教学政策 · "+val(f,"goal"),{kind:"policy",expectedRevision:current?.revision??0,goal:val(f,"goal"),denominator:val(f,"denominator"),
            constraint:val(f,"constraint"),method:val(f,"method"),excluded:val(f,"excluded").split(/[,，]/).map(s=>s.trim()).filter(Boolean),
            start:val(f,"start"),end:val(f,"end"),review:val(f,"review"),enabled:!f.has("exit")});}}>
          {[["goal","发展目标"],["denominator","适用人群与分母"],["constraint","难度、观察与训练约束"],["method","教学方法与步骤"],["excluded","排除知识标签（逗号分隔）"],["start","起始日"],["review","复查日"],["end","结束日"]].map(([k,label])=><label key={k}>{label}<input className={field} name={k} type={["start","review","end"].includes(k)?"date":"text"} required={k!=="excluded"} defaultValue={k==="excluded"?current?.excluded.join(","):current?.[k]}/></label>)}
          <label><input type="checkbox" name="exit"/> 退出该政策</label><button className={button}>冻结政策待批准</button>
        </form>
        {d.policies.map(p=><p key={p.revision}>r{p.revision} · {p.enabled?"已批准":"已退出"} · {p.start} 至 {p.end} · {p.goal} · {p.denominator} · {p.method} · 复查 {p.review}</p>)}
      </details>
      <details><summary>课次时间轴 · {d.sessions.length} 讲</summary>
        {d.sessions.map(s=><div key={s.id} className="border-t py-2"><strong>{s.date} · {s.displayLabel||s.code}</strong>
          <p>{s.revision?"教案 r"+s.revision+" · "+s.minutes+" 分钟 / 巡堂 "+s.walk+" 分钟":"未保存教案"} · {s.approved?"已审 r"+s.approved:"未批准"} · {s.commonMaterialConfirmedAt?"材料已确认":"材料待核实"} · {s.actual?"有实授记录":"实授未知"}</p>
          <p>录音 {s._count.recordings} · 事件 {s._count.events} · 作答 {s._count.questionResponses} · 反馈计划 {s._count.feedbackPlans}</p>
          {!!s.revision&&s.approved!==s.revision&&<button className={button} onClick={()=>decide("教案 "+s.code+" r"+s.revision,{kind:"lesson",sessionId:s.id,revision:s.revision,expectedRevision:s.decision})}>冻结本版教案</button>}
        </div>)}
      </details>
    </section>}
    {view==="relationships"&&<section id="rc-feedback" className={box}>
      <h3 className="font-semibold text-sm">本班反馈审核 · {d.feedback.length} 份待复核</h3>
      <details><summary>待跟进 {d.tasks.length} · 班级未完成承诺 {d.commitments.length}</summary>
        {d.tasks.map(t=><p key={t.id}>{t.dueDate??"按课次"} · {t.action}</p>)}
        {d.commitments.map(c=><a className="block underline" href={"/clients?"+new URLSearchParams({...scope,studentId:c.studentId,view:"service"})} key={c.id}>{c.dueDate} · {c.action}</a>)}
      </details>
      <details><summary>已批准的个人反馈 · 最近 {d.approved.length} 份 · 企微草稿包</summary>
        <p>请逐项核对对象和正文。草稿包只供 WCG 无发送预填，实际收件人和发送状态须另行确认。</p>
        {[...new Set(d.approved.map(i=>i.planId))].map(planId=><details key={planId}><summary>计划 {planId}</summary>
          {d.approved.filter(i=>i.planId===planId).map(i=><p className="border-t py-2" key={i.id}><b>{i.student?.name}</b> · {i.finalText}</p>)}
          <button className={button} onClick={()=>void drafts(planId)}>导出本组已核对草稿（不发送）</button>
        </details>)}
        <p role="status">{notice}</p>
      </details>
      <button className={button} onClick={()=>setSelected(d.feedback.slice(0,100).map(i=>i.id+":"+i.finalTextHash))}>选中前 100 份以内</button> <button className={button} onClick={()=>setSelected([])}>清空选择</button>
      {active&&<div className="feedback-review">
        <aside aria-label="待审名单">{d.feedback.map(i=>{
          const key=i.id+":"+i.finalTextHash;
          return <div key={key} className="feedback-person">
            <input type="checkbox" aria-label={"选择 "+i.student?.name+" 反馈 r"+i.itemRevision} checked={selected.includes(key)} onChange={e=>setSelected(e.target.checked?[...selected,key]:selected.filter(k=>k!==key))}/>
            <button aria-pressed={active.id===i.id} onClick={()=>readItem(i.id)}>{i.student?.name}<small>r{i.itemRevision}</small></button>
          </div>})}</aside>
        <div key={active.id} className="feedback-body">
          <h3>{active.student?.name} · r{active.itemRevision}</h3><p>{active.plan.displayName}</p>
          {active.finalText}
        </div>
      </div>}
      <button disabled={!chosen.length||chosen.length>100} className={button} onClick={()=>stage("approvals",{action:"freeze",payload:{batchType:"feedback_approval",title:"反馈内部审核",items:chosen.map(i=>({itemId:i.id,summary:i.student!.name+" · r"+i.itemRevision,payload:{itemId:i.id,revision:i.itemRevision,hash:i.finalTextHash}}))}},"冻结所选反馈，执行后仅批准正文",chosen)}>冻结 {chosen.length} 份 · 不发送</button>
    </section>}
  </>;
}
