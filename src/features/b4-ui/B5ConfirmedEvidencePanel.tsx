"use client";

import { useState } from "react";
import { requestJson } from "@/lib/api-client";
import { dimensions,teacherCalibrationCandidate, productionCalibrationCandidate, rulesSchema } from "@/config/evaluation";
import { RCBEvaluationPanel } from "./RCBEvaluationPanel";
import type { PostAction } from "./B5LedgerAndApprovalPanels";

type Identity={id:string;grade:string;administrativeClass:string;effectiveFrom:string;effectiveThrough:string;
  school:{name:string;region:string}};
type Exam={id:string;identityId:string;examKey:string;revision:number;status:string;examDate:string;examType:string;subject:string;
  cohortScope:string|null;cohortKey:string|null;rankConvention:string|null;rank:number|null;participantCount:number|null;
  rawScore:number|null;rawMaxScore:number|null;assignedScore:number|null;assignedMaxScore:number|null;evidenceRef:string};
type Window={id:string;dimension:string;revision:number;status:string;from:string;through:string;evidenceRef:string;
  manifest:Array<{sessionId:string;sessionDate:string;state:string;episodeKeys:string[]}>};
export type ConfirmedEvidenceData={identities:Identity[];exams:Exam[];windows:Window[];metrics?:{ability:Metrics|null;relationship:Metrics|null}};
export type EvaluationRuleOption={id:string;version:string;contentHash:string;configJson:string};
type Preview={
  expectedRevision:number;scopeFingerprint:string;previewFingerprint:string;
  sessions:Array<{id:string;date:string;code:string;displayLabel:string|null;sources:Array<{key:string;label:string;seal:string}>}>;
};
type Scope={studentId:string;classId:string;dimension:"ability"|"relationship";from:string;through:string};
type SpecialTask={taskKey:string;criteria:string;dueOn:string;state:"fulfilled"|"unfulfilled"|"unknown"|"not_applicable";episodeKeys:string[];evidenceRef:string};
type Metric={numerator:number;denominator:number|null;known:number;value:number|null};
type Metrics={observation:Metric;basicFulfillment:Metric;special:Metric};
type Selection={basicFulfilled?:boolean|null;basicCriteriaRef?:string;specialReviewComplete?:boolean;specialTasks?:SpecialTask[];state:"observed"|"unobserved"|"not_assigned"|"excused"|"";episodeKeys:string[]};
const card="min-w-0 space-y-3 rounded-lg border border-[var(--color-border)] p-4 text-xs";
const row="space-y-2 border-t py-2 break-words";
const field="block w-full rounded border px-2 py-1";
const button="rounded border px-2 py-1 font-medium disabled:opacity-50";
const read=(f:FormData,k:string)=>String(f.get(k)??"").trim();
const numeric=(f:FormData,k:string)=>read(f,k)===""?null:Number(read(f,k));
const dim=(d:string)=>d==="ability"?"学习能力":"客户关系";
const states={observed:"已观察（附事实）",unobserved:"适用但未观察",not_assigned:"无此机会",excused:"已明确免除"};

function SchoolFacts({facts,studentId,semesterId,stage}:{facts:ConfirmedEvidenceData;studentId:string;semesterId:string;stage:PostAction}) {
  const [editing,setEditing]=useState("");
  const current=facts.exams.find(e=>e.id===editing);
  const post=(action:string,payload:Record<string,unknown>,label:string)=>stage("assessments",{action,semesterId,
    payload:{...payload,studentId}},label,payload);
  return <section className={card} data-testid="b5-school-evidence">
    <h3 className="text-sm font-semibold">校内身份与外部考试事实</h3>
    <p>独立于 ST 主班。仅同学校、年级、学科、考试类型、可比范围和来源名次口径的化学排名进入外部属性；不从机构成绩倒推名次。</p>
    {facts.identities.map(i=><p className={row} key={i.id}>{i.school.region} · {i.school.name} · {i.grade} · {i.administrativeClass} · {i.effectiveFrom} 至 {i.effectiveThrough}</p>)}
    <details>
      <summary>登记校内身份</summary>
      <form className="space-y-2 mt-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
        post("confirm_school_identity",Object.fromEntries(["schoolName","region","grade","administrativeClass","effectiveFrom","effectiveThrough","evidenceRef"].map(k=>[k,read(f,k)])),"确认校内身份有效期");}}>
        <label className="block">学校名称<input name="schoolName" className={field} required/></label>
        <label className="block">学校地区<input name="region" className={field} required/></label>
        <label className="block">校内年级<input name="grade" className={field} required/></label>
        <label className="block">行政班<input name="administrativeClass" className={field} required/></label>
        <label className="block">有效开始<input type="date" name="effectiveFrom" className={field} required/></label>
        <label className="block">有效结束（含当日）<input type="date" name="effectiveThrough" className={field} required/></label>
        <label className="block">校内身份依据<input name="evidenceRef" className={field} required/></label>
        <button className={button}>确认校内身份</button>
      </form>
    </details>
    <div className="space-y-2">
      {facts.exams.map(e=><details key={e.id} className={row}>
        <summary>{e.examDate} · {e.subject} · {e.examType} · {e.status==="revoked"?"已撤回":"r"+e.revision}</summary>
        <p>编号 {e.examKey} · 排名 {e.rank===null?"未知":e.rank+"/"+e.participantCount} · 卷面 {e.rawScore===null?"未知":e.rawScore+"/"+e.rawMaxScore} · 赋分 {e.assignedScore===null?"未知":e.assignedScore+"/"+e.assignedMaxScore}</p>
        <p>范围 {e.cohortScope??"无排名"} · {e.cohortKey??""} · 口径 {e.rankConvention??"未知"} · 依据 {e.evidenceRef}</p>
        <button className={button} onClick={()=>setEditing(e.id)}>修订本考试</button>
        {e.status==="confirmed"&&<form className="space-y-1" onSubmit={ev=>{ev.preventDefault();const f=new FormData(ev.currentTarget);
          post("revoke_school_exam",{examKey:e.examKey,expectedRevision:e.revision,evidenceRef:read(f,"reason")},"撤回已确认学校考试事实");}}>
          <label className="block">撤回原因<input name="reason" required className={field}/></label>
          <button className={button}>撤回考试</button>
        </form>}
      </details>)}
    </div>
    <details open={current?true:undefined}>
      <summary>{current?"修订考试 · "+current.examKey:"登记学校考试"}</summary>
      {!facts.identities.length?<p>先登记校内身份。</p>:<form key={current?.id??"new"} className="space-y-2 mt-2" onSubmit={e=>{
        e.preventDefault();const f=new FormData(e.currentTarget);
        const rank=numeric(f,"rank");
        post("confirm_school_exam",{
          identityId:current?.identityId??read(f,"identityId"),examKey:current?.examKey??read(f,"examKey"),expectedRevision:current?.revision??0,
          examDate:current?.examDate??read(f,"examDate"),examType:read(f,"examType"),subject:current?.subject??read(f,"subject"),
          rank,participantCount:numeric(f,"participantCount"),cohortScope:rank===null?null:read(f,"cohortScope"),
          cohortKey:rank===null?null:read(f,"cohortKey"),rankConvention:rank===null?null:read(f,"rankConvention"),
          rawScore:numeric(f,"rawScore"),rawMaxScore:numeric(f,"rawMaxScore"),assignedScore:numeric(f,"assignedScore"),
          assignedMaxScore:numeric(f,"assignedMaxScore"),evidenceRef:read(f,"evidenceRef"),
        },"确认学校考试来源事实");}}>
        {current?<p>考试身份、日期和学科锁定；纠正归属须先撤回原考试，再登记正确编号。</p>:<>
          <label className="block">考试时校内身份<select name="identityId" className={field} required>{facts.identities.map(i=>
            <option key={i.id} value={i.id}>{i.school.name} {i.grade} {i.effectiveFrom}—{i.effectiveThrough}</option>)}</select></label>
          <label className="block">来源考试唯一编号<input name="examKey" className={field} required/></label>
          <label className="block">考试日期<input name="examDate" type="date" className={field} required/></label>
          <label className="block">学科<input name="subject" className={field} defaultValue="化学" required/></label>
        </>}
        <label className="block">考试类型<input name="examType" className={field} defaultValue={current?.examType??""} required/></label>
        <div className="grid grid-cols-2 gap-2">
          <label>原始名次<input name="rank" type="number" min="1" step="1" className={field} defaultValue={current?.rank??""}/></label>
          <label>实际参考人数<input name="participantCount" type="number" min="2" step="1" className={field} defaultValue={current?.participantCount??""}/></label>
          <label>卷面分<input name="rawScore" type="number" min="0" step="any" className={field} defaultValue={current?.rawScore??""}/></label>
          <label>卷面满分<input name="rawMaxScore" type="number" min="0" step="any" className={field} defaultValue={current?.rawMaxScore??""}/></label>
          <label>赋分<input name="assignedScore" type="number" min="0" step="any" className={field} defaultValue={current?.assignedScore??""}/></label>
          <label>赋分满分<input name="assignedMaxScore" type="number" min="0" step="any" className={field} defaultValue={current?.assignedMaxScore??""}/></label>
        </div>
        <label className="block">排名范围（有排名才填）<select name="cohortScope" className={field} defaultValue={current?.cohortScope??"school_grade"}>
          <option value="school_grade">同校年级</option><option value="administrative_class">校内行政班</option><option value="documented_external_cohort">来源明确的联考群体</option>
        </select></label>
        <label className="block">可比群体标识（同口径才复用）<input name="cohortKey" className={field} defaultValue={current?.cohortKey??""}/></label>
        <label className="block">原始排名/并列口径<input name="rankConvention" className={field} defaultValue={current?.rankConvention??""}/></label>
        <label className="block">成绩来源或复核依据<input name="evidenceRef" className={field} required defaultValue={current?.evidenceRef??""}/></label>
        <div className="flex gap-2"><button className={button}>确认考试事实</button>{current&&<button type="button" className={button} onClick={()=>setEditing("")}>新建考试</button>}</div>
      </form>}
    </details>
  </section>;
}

function OpportunityFacts({facts,studentId,semesterId,classId,stage}:{facts:ConfirmedEvidenceData;studentId:string;semesterId:string;classId:string;stage:PostAction}) {
  const [draft,setDraft]=useState<{scope:Scope;preview:Preview}|null>(null);
  const [selections,setSelections]=useState<Record<string,Selection>>({});
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const complete=Boolean(draft?.preview.sessions.length&&draft.preview.sessions.every(s=>{
    const value=selections[s.id];return value?.state&&(value.state!=="observed"||value.episodeKeys.length);
  }));
  return <section className={card} data-testid="b5-opportunity-evidence">
    <h3 className="text-sm font-semibold">能力与关系 · 观察机会核对</h3>
    <p>不把出勤、刷卡或已有评价条数自动当作机会。选择已结束日期，逐项核对当前班级所有课次；确实观察到的行为需关联原始事实。</p>
    {facts.metrics&&Object.entries(facts.metrics).map(([dimension,m])=><div className={row} key={dimension}><p>{dim(dimension)} · 独立指标（不是属性得分）</p>
      {m?Object.entries(m).map(([k,v])=><p key={k}>{({observation:"观察覆盖",basicFulfillment:"基础落实",special:"专项落实"} as Record<string,string>)[k]}：{v.numerator}/{v.denominator??"未知"} · 已核实 {v.known} · {v.value===null?"未知/不适用":(v.value*100).toFixed(1)+"%"}</p>):<p>没有有效完整窗口。</p>}
    </div>)}
    {facts.windows.map(w=><details className={row} key={w.id}>
      <summary>{dim(w.dimension)} · {w.from} 至 {w.through} · r{w.revision} · {w.status==="revoked"?"已撤回":"已确认"}</summary>
      <p>当前核对窗口 {w.manifest.length} 课次；依据 {w.evidenceRef}。原始事实变化时自动停止使用该窗口。</p>
      {w.manifest.map(m=><p key={m.sessionId}>{m.sessionDate} · {states[m.state as keyof typeof states]??m.state} · {m.episodeKeys.length} 项来源</p>)}
      {w.status==="confirmed"&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
        stage("assessments",{action:"revoke_opportunities",semesterId,payload:{studentId,dimension:w.dimension,windowId:w.id,expectedRevision:w.revision,evidenceRef:read(f,"reason")}},"撤回观察机会窗口",w);}}>
        <label className="block">撤回依据<input name="reason" className={field} required/></label><button className={button}>撤回窗口</button>
      </form>}
    </details>)}
    <form className="space-y-2" onChange={()=>{setDraft(null);setSelections({});}} onSubmit={async e=>{
      e.preventDefault();const f=new FormData(e.currentTarget);
      const scope:Scope={studentId,classId,dimension:read(f,"dimension")==="relationship"?"relationship":"ability",from:read(f,"from"),through:read(f,"through")};
      setBusy(true);setError("");setDraft(null);setSelections({});
      try {
        const params=new URLSearchParams({...scope,semesterId,mode:"opportunity_preview"});
        const preview=await requestJson<Preview>("/api/b4/assessments?"+params);
        setDraft({scope,preview});
      } catch(err){setError(err instanceof Error?err.message:"读取观察机会失败");}
      finally{setBusy(false);}
    }}>
      <label className="block">观察维度<select name="dimension" className={field}><option value="ability">学习能力</option><option value="relationship">客户关系</option></select></label>
      <label className="block">窗口开始日期<input type="date" name="from" className={field} required/></label>
      <label className="block">窗口结束日期<input type="date" name="through" className={field} required/></label>
      <button className={button} disabled={busy||!classId}>读取完整课次清单</button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {draft&&<form className="space-y-2" onSubmit={e=>{
      e.preventDefault();if(!complete)return;const f=new FormData(e.currentTarget);
      let entries;
      try{entries=draft.preview.sessions.map(s=>{
        const v=selections[s.id]!,basic=read(f,"basic:"+s.id),criteria=read(f,"criteria:"+s.id),special=read(f,"special:"+s.id);
        return {sessionId:s.id,...v,basicFulfilled:basic==="yes"?true:basic==="no"?false:null,
          ...(criteria?{basicCriteriaRef:criteria}:{}),specialReviewComplete:f.has("specialComplete:"+s.id),
          specialTasks:special?JSON.parse(special):[]};
      });}catch{setError("专项任务 JSON 无效，请核对后再确认");return;}
      stage("assessments",{action:"confirm_opportunities",semesterId,payload:{
        ...draft.scope,expectedRevision:draft.preview.expectedRevision,scopeFingerprint:draft.preview.scopeFingerprint,
        previewFingerprint:draft.preview.previewFingerprint,evidenceRef:read(f,"evidenceRef"),complete:true,entries,
      }},"确认完整独立观察机会窗口",{scope:draft.scope,entries:draft.preview.sessions.map(s=>({date:s.date,code:s.code,
        state:selections[s.id]?.state,metrics:entries.find(e=>e.sessionId===s.id),sources:s.sources.filter(src=>selections[s.id]?.episodeKeys.includes(src.key)).map(src=>src.label)}))});
    }}>
      <p>{dim(draft.scope.dimension)} · 共 {draft.preview.sessions.length} 个课次。没有默认观察状态，须逐项选择。</p>
      {draft.preview.sessions.map(s=>{
        const current=selections[s.id]??{state:"",episodeKeys:[]};
        return <fieldset key={s.id} className={row}>
          <legend>{s.date} · {s.displayLabel??s.code}</legend>
          <select aria-label={"观察状态 "+s.code} required className={field} value={current.state} onChange={e=>{
            const state=e.target.value as Selection["state"];
            setSelections(prev=>({...prev,[s.id]:{state,episodeKeys:state==="observed"?prev[s.id]?.episodeKeys??[]:[]}}));
          }}><option value="">待核对</option>{Object.entries(states).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          {current.state==="observed"&&(s.sources.length?s.sources.map(src=><label className="flex items-start gap-1" key={src.key}>
            <input type="checkbox" checked={current.episodeKeys.includes(src.key)} onChange={e=>setSelections(prev=>({...prev,[s.id]:{
              state:"observed",episodeKeys:e.target.checked?[...current.episodeKeys,src.key]:current.episodeKeys.filter(k=>k!==src.key),
            }}))}/><span>{src.label}</span>
          </label>):<p>无已收集的原始来源，不能确认已观察。</p>)}
          <details><summary>独立落实与专项观察（未核实保持未知）</summary>
            <label>基础观察计划实际落实<select name={"basic:"+s.id} className={field}><option value="">未知/不适用</option>
              {current.state==="observed"&&<option value="yes">已核实达到基础标准</option>}{["observed","unobserved"].includes(current.state)&&<option value="no">已核实未达到基础标准</option>}</select></label>
            <label>基础标准与核对依据<input name={"criteria:"+s.id} className={field}/></label>
            <label><input type="checkbox" name={"specialComplete:"+s.id}/> 已核对所有到期适用专项任务（无任务也需明确）</label>
            <label>专项任务 JSON（可空；每项 taskKey, criteria, dueOn, state, episodeKeys, evidenceRef；state: fulfilled/unfulfilled/unknown/not_applicable）
              <textarea className={field+" font-mono"} name={"special:"+s.id} rows={3} placeholder="[]"/></label>
            <p>专项落实不得由已有事件条数推断；已落实必须引用上方选定的真实来源。</p>
          </details>
        </fieldset>;
      })}
      <label className="block">核对依据<input name="evidenceRef" className={field} required/></label>
      <label className="block"><input type="checkbox" required/> 我已核对该范围的全部适用机会及真实观察来源；未观察不等于学生负面行为。</label>
      <button disabled={!complete} className={button}>确认观察机会窗口</button>
    </form>}
  </section>;
}
function RulePanel({rules,activeVersion,stage}:{rules:EvaluationRuleOption[];activeVersion:string|null;stage:PostAction}) {
  const [draft,setDraft]=useState(()=>JSON.stringify(teacherCalibrationCandidate,null,2));
  const [error,setError]=useState("");
  const [selected,setSelected]=useState("");
  const rule=rules.find(r=>r.id===selected);
  const [selectedDimension,choose]=useState<(typeof dimensions)[number]>("initiative");
  const config=(()=>{try{return rulesSchema.safeParse(JSON.parse(draft)).data}catch{return undefined}})();
  const fields=[
    ["halfLifeDays","半衰期（天）"],["staleDays","过期（天）"],["minEpisodes","最低证据数"],["minSessions","最低课次"],
    ["minCoverage","最低覆盖率"],["gain","增益"],["shrinkage","收缩系数"],["earlyWeight","早期权重"],
  ] as const;
  const names={initiative:"主动性",ability:"学习能力",compliance:"依从性",external:"外部表现",internal:"内部表现",relationship:"客户关系"};
  function update(next:unknown){
    const check=rulesSchema.safeParse(next);
    if(!check.success){setError("请检查参数范围，当前修改未应用。"+check.error.issues[0].message);return false}
    setDraft(JSON.stringify(check.data,null,2));setError("");return true;
  }
  return <section className={card}>
    <h3 className="text-sm font-semibold">六维规则版本</h3>
    <p>当前全局规则：{activeVersion??"未启用"}。候选参数未校准，只有教师明确核对、注册并激活后才用于正式计算。</p>
    <details><summary>注册候选规则（可编辑 JSON）</summary>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();try {
        const parsed=rulesSchema.parse(JSON.parse(draft));setError("");
        stage("assessments",{action:"register_rules",rules:parsed},"注册不可变规则版本",parsed);
      }catch(err){setError(err instanceof Error?err.message:"规则无效");}}}>
        <button type="button" className={button} onClick={()=>setDraft(JSON.stringify(productionCalibrationCandidate,null,2))}>载入评价生产候选（默认关闭）</button>
        {rule&&<button type="button" onClick={()=>setDraft(rule.configJson)}>从 {rule.version} 复制参数</button>}
        {config&&<>
          <label>新版本名<input className={field} defaultValue={config.version} key={config.version}
            onBlur={e=>{if(!update({...config,version:e.target.value}))e.target.value=config.version}}/></label>
          <label>调整属性<select className={field} value={selectedDimension}
            onChange={e=>choose(e.target.value as typeof selectedDimension)}>{dimensions.map(d=><option value={d} key={d}>{names[d]}</option>)}</select></label>
          <div className="domain-parameters">{fields.map(([key,label])=>{
            const params=config.policies[selectedDimension];
            return <label key={selectedDimension+key+params[key]}>{label}<input className={field} type="number" step="any" required
              defaultValue={params[key]} onBlur={e=>{
                const updated={...config,policies:{...config.policies,[selectedDimension]:{...params,[key]:e.target.valueAsNumber}}};
                if(!update(updated))e.target.value=String(params[key]);
              }}/></label>
          })}</div>
        </>}
        <details open={!config}><summary>高级参数 · 曲线、参与修正及事件权重</summary>
        <textarea aria-label="候选规则 JSON" className={field+" font-mono"} rows={12} value={draft} onChange={e=>setDraft(e.target.value)}/></details>
        {error&&<p role="alert">{error}</p>}<button className={button}>注册候选规则</button>
      </form>
    </details>
    <label className="block">已注册规则<select className={field} value={selected} onChange={e=>setSelected(e.target.value)}>
      <option value="">请选择版本</option>{rules.map(r=><option key={r.id} value={r.id}>{r.version}</option>)}
    </select></label>
    {rule&&<>
      <details><summary>完整配置及版本摘要</summary><p className="break-all">{rule.contentHash}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all">{rule.configJson}</pre></details>
      <button className={button} onClick={()=>stage("assessments",{action:"activate_rules",rulesId:rule.id,scopeKey:"global",
        note:"教师确认激活实验性规则"},"激活全局评分规则（影响全部学生）",JSON.parse(rule.configJson))}>教师确认激活此版本</button>
    </>}
  </section>;
}
export function B5ConfirmedEvidencePanel({view,experiments,facts,rules,activeVersion,studentId,semesterId,classId,stage}:{
  view:string;experiments:boolean;facts:ConfirmedEvidenceData;rules:EvaluationRuleOption[];activeVersion:string|null;studentId:string;semesterId:string;classId:string;stage:PostAction;
}) {
  return <>
    {view==="evidence"&&<><SchoolFacts facts={facts} studentId={studentId} semesterId={semesterId} stage={stage}/>
    <OpportunityFacts key={classId} facts={facts} studentId={studentId} semesterId={semesterId} classId={classId} stage={stage}/></>}
    {view==="lab"&&!experiments&&<section><h3>当前评分规则</h3><strong>{activeVersion??"尚未启用"}</strong>
      <p>当前环境未开放实验参数编辑、版本回测与激活。下方仍可核对评价来源。</p></section>}
    {view==="lab"&&experiments && <RulePanel rules={rules} activeVersion={activeVersion} stage={stage}/>}
    {view==="lab"&&<RCBEvaluationPanel experiments={experiments} key={semesterId+":"+classId+":"+studentId} scope={{semesterId,classId,studentId}} rules={rules} activeVersion={activeVersion} stage={stage}/>}
  </>;
}
