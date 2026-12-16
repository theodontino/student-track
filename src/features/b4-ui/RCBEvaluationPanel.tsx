"use client";
import { useState } from "react";
import { requestJson } from "@/lib/api-client";
import type { PostAction } from "./B5LedgerAndApprovalPanels";
import type { EvaluationRuleOption } from "./B5ConfirmedEvidencePanel";
const card="min-w-0 space-y-3 rounded-lg border border-[var(--color-border)] p-4 text-xs";
const row="space-y-2 border-t py-2 break-words";
const field="block w-full rounded border px-2 py-1";
const btn="rounded border px-2 py-1 font-medium disabled:opacity-50";
const read=(f:FormData,k:string)=>String(f.get(k)??"").trim();
const dims:Record<string,string>={initiative:"主动性",compliance:"依从性",ability:"学习能力",relationship:"客户关系",internal:"内部表现",external:"外部表现"};
type Scope={studentId:string;semesterId:string;classId:string};
type ProductionSource={source:{kind:string;id:string};rulesId:string;dimension:string;expectedRevision:number;expectedSourceHash:string;
  method:"deterministic"|"llm";label:string;auto:boolean};
type Production={enabled:boolean;rulesId:string|null;sources:ProductionSource[]};
type Fact={key:string;hash:string;studentId:string;sessionId:string;occurredAt:string;label:string;source:string};
type Group={id:string;groupKey:string;revision:number;status:string;canonicalKey:string;members:Array<{key:string;hash:string}>;invalidated:boolean;evidenceRef:string};
type Comm={id:string;communicationId:string;revision:number;status:string;grade:number|null;invalidated:boolean};
type Identity={facts:Fact[];groups:Group[];rulesId:string|null;communicationAssessments:Comm[]};
type Output={score:number|null;status:string;reason:string;episodes:number;opportunities:number|null;covered:number|null;positive:number|null;negative:number|null;raw:number|null};
type Aggregate={eligible:number;covered:number;mean:number|null;median:number|null;q1:number|null;q3:number|null;min:number|null;max:number|null;saturated:number;nearFloor:number;bins:Array<{lo:number;count:number}>};
type Comparison={inputFingerprint:string;input:unknown;historyBoundary:string;participationMode:string;
  aggregates:Array<{dimension:string;baseline:Aggregate;experiment:Aggregate}>;
  records:Array<{studentId:string;name:string;comparisons:Array<{dimension:string;baseline:Output;experiment:Output;ruleDelta:number|null;
    timeDecayDelta:number|null;evidenceOrRevisionDelta:number|null}>;participation:{reason:string;factor:number|null;adjustedExposure:number|null}}>};
type History={id:string;rulesId:string;activatedAt:string;activatedBy:string;note:string|null;rules:{version:string;contentHash:string}};
const score=(n:number|null)=>n===null?"未知":n.toFixed(2);
const api="/api/b4/assessments";
export function RCBEvaluationPanel({experiments,scope,stage,rules,activeVersion}:{experiments:boolean;scope:Scope;stage:PostAction;rules:EvaluationRuleOption[];activeVersion:string|null}){
  const [production,setProduction]=useState<Production|null>(null);
  const [identity,setIdentity]=useState<Identity|null>(null);
  const [history,setHistory]=useState<History[]|null>(null);
  const [comparison,setComparison]=useState<Comparison|null>(null);
  const [checked,setChecked]=useState<string[]>([]);
  const [groupId,setGroupId]=useState("");
  const [canonical,setCanonical]=useState("");
  const [ack,setAck]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function load<T>(mode:string,extra:Record<string,string>={}){
    return requestJson<T>(api+"?"+new URLSearchParams({...scope,mode,...extra}));
  }
  async function run(fn:()=>Promise<void>){if(busy)return;setBusy(true);setError("");try{await fn();}
    catch(e){setError(e instanceof Error?e.message:"操作失败");}finally{setBusy(false);}}
  const post=(action:string,payload:Record<string,unknown>,label:string,review?:unknown)=>
    stage("assessments",{action,semesterId:scope.semesterId,payload},label,review??payload);
  const group=identity?.groups.find(g=>g.id===groupId);
  const groupFacts=identity?.facts.filter(f=>checked.includes(f.key))??[];
  const sameSession=groupFacts.length>1&&new Set(groupFacts.map(f=>f.sessionId)).size===1;
  return <section className={card} id="rc-b-evaluation" data-testid="rc-b-evaluation">
    <h3 className="text-sm font-semibold">评价与证据核对</h3>
    <p>正式自动评价仅来自教师已激活的具体规则；未启用时不调用模型、不自动发布。自动准入不是教师逐项签名；低置信、重要负向、越界或不明归并须待审。</p>
    <button className={btn} disabled={busy} onClick={()=>void run(async()=>setProduction(await load<Production>("production_sources")))}>读取可评价事实</button>
    {production&&<div className={row}>
      <p>{production.enabled?"当前规则已配置评价生产":"自动评价尚未开启"} · {production.sources.length} 个来源/维度/方法组合</p>
      <label className="block"><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/> 我知悉明确调用 LLM 可能将当前证据短文本交给已配置模型并离开本机。</label>
      {production.sources.map((s,i)=><details key={s.source.kind+":"+s.source.id+":"+s.dimension+":"+s.method+":"+i} className={row}>
        <summary>{dims[s.dimension]} · {s.method==="llm"?"模型评价":"确定性评价"} · {s.label}</summary>
        <p>来源 {s.source.kind}:{s.source.id} · 基线 r{s.expectedRevision} · {s.auto?"允许规则内自动准入":"仅候选"}</p>
        <button className={btn} disabled={busy||s.method==="llm"&&!ack} onClick={()=>{const {label,auto,...payload}=s;void label;void auto;
          post("evaluate_source",{...payload,...(s.method==="llm"?{teacherAcknowledgedExternalProcessing:true}:{})},"运行已授权来源评价（可能仅产生候选）",s);
          setAck(false);}}>评价此事实</button>
      </details>)}
    </div>}
    <div className={row}>
      <h4 className="font-medium">行为归并与真实沟通评价</h4>
      <button className={btn} disabled={busy} onClick={()=>void run(async()=>{setIdentity(await load<Identity>("identity_sources"));setChecked([]);setGroupId("");setCanonical("");})}>读取可核实证据</button>
      {identity&&<>
        <p>同课次跨源记录不一定是同一行为；未确认的候选匹配不重复计分。仅明确选择同一行为的首选来源，或证明它们相互独立。</p>
        {identity.groups.map(g=><details key={g.id} className={row}>
          <summary>{g.status==="distinct"?"已确认独立":"已确认归并"} · r{g.revision}{g.invalidated?" · 来源已失效":""}</summary>
          <p className="break-all">{g.members.map(m=>m.key).join("、")} · 首选 {g.canonicalKey} · {g.evidenceRef}</p>
          <button className={btn} onClick={()=>{setGroupId(g.id);setChecked(g.members.map(m=>m.key));setCanonical(g.canonicalKey);}}>重新核对此组</button>
          <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);post("confirm_episode_identity",{
            studentId:scope.studentId,groupKey:g.groupKey,expectedRevision:g.revision,status:"revoked",canonicalKey:g.canonicalKey,members:g.members,
            evidenceRef:read(f,"reason")},"撤回确切行为身份修订");}}>
            <label>撤回依据<input name="reason" className={field} required/></label><button className={btn}>撤回归并</button>
          </form>
        </details>)}
        <form className={row} onSubmit={e=>{e.preventDefault();if(!sameSession||!canonical)return;const f=new FormData(e.currentTarget);
          post("confirm_episode_identity",{studentId:scope.studentId,groupKey:group?.groupKey??crypto.randomUUID(),expectedRevision:group?.revision??0,
            status:read(f,"status"),canonicalKey:canonical,members:groupFacts.map(({key,hash})=>({key,hash})),evidenceRef:read(f,"reason")},"确认行为来源身份",groupFacts);}}>
          <p>{group?"修订选中归并":"新建归并/独立确认"} · 已选 {groupFacts.length} 个当前来源</p>
          <button type="button" className={btn} onClick={()=>{setGroupId("");setChecked([]);setCanonical("");}}>清空选择</button>
          <div className="max-h-64 overflow-auto">{identity.facts.map(f=><label key={f.key} className="block border-t py-1">
            <input type="checkbox" checked={checked.includes(f.key)} onChange={e=>{setChecked(prev=>e.target.checked?[...prev,f.key]:prev.filter(k=>k!==f.key));setCanonical("");}}/> {f.occurredAt} · {f.source} · {f.label}
          </label>)}</div>
          <label>身份判定<select name="status" className={field}><option value="confirmed">同一行为，只取首选来源</option><option value="distinct">已核实为相互独立行为</option></select></label>
          <label>首选来源<select className={field} required value={canonical} onChange={e=>setCanonical(e.target.value)}><option value="">明确选择</option>
            {groupFacts.map(f=><option key={f.key} value={f.key}>{f.source} · {f.label}</option>)}</select></label>
          <label>身份核对依据<input name="reason" className={field} required/></label>
          <button className={btn} disabled={!sameSession||!canonical}>确认来源身份</button>
        </form>
        <h4 className="font-medium">独立沟通事实（仅实际发生时间可靠者）</h4>
        {identity.facts.filter(f=>f.source==="communication").map(f=>{
          const communicationId=f.key.slice("communication:".length);
          const prior=identity.communicationAssessments.find(a=>a.communicationId===communicationId);
          return <details className={row} key={f.key}><summary>{f.occurredAt} · {f.label}</summary>
            <p>当前版本 {prior?.revision??0} · {prior?.status??"未评价"} {prior?.invalidated?"来源失效":""}；只有独立观察机会核对后才进入关系属性。</p>
            <form className="space-y-1" onSubmit={e=>{e.preventDefault();if(!identity.rulesId)return;const data=new FormData(e.currentTarget),grade=read(data,"grade");
              post("confirm_communication_assessment",{studentId:scope.studentId,communicationId,rulesId:identity.rulesId,expectedRevision:prior?.revision??0,
                expectedSourceHash:f.hash,grade:grade===""?null:Number(grade),status:read(data,"status"),evidenceRef:read(data,"reason")},"确认实际沟通评价",f);}}>
              <label>状态<select className={field} name="status"><option value="confirmed">确认评价修订</option>{prior?.status==="confirmed"&&<option value="revoked">撤回</option>}</select></label>
              <label>有据可查的关系评价（−5…5；空为不适用）<input name="grade" type="number" min="-5" max="5" step="1" className={field} defaultValue={prior?.grade??""}/></label>
              <label>核对依据<input className={field} name="reason" required/></label><button className={btn} disabled={!identity.rulesId}>确认沟通评价</button>
            </form>
          </details>;})}
      </>}
    </div>
    {experiments && <div className={row}>
      <h4 className="font-medium">规则历史与只读回测</h4>
      <button className={btn} disabled={busy} onClick={()=>void run(async()=>setHistory(await load<History[]>("rule_history")))}>读取激活历史</button>
      {history?.map(h=><details key={h.id} className={row}><summary>{new Date(h.activatedAt).toLocaleString("zh-CN")} · {h.rules.version}</summary>
        <p>{h.activatedBy} · {h.note??"未登记说明"} · {h.rules.contentHash}</p>
        <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);stage("assessments",{action:"activate_rules",
          rulesId:h.rulesId,scopeKey:"global",note:"回滚确认："+read(f,"reason")},"教师确认回滚至历史规则（追加激活记录）",h);}}>
          <label>回滚原因<input name="reason" required className={field}/></label><button className={btn}>重新激活此规则版本</button>
        </form>
      </details>)}
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
        void run(async()=>{const asOf=read(f,"asOf"),previous=read(f,"previous");
          setComparison(await load<Comparison>("rule_comparison",{baselineRulesId:read(f,"baseline"),experimentRulesId:read(f,"experiment"),
            comparisonScope:read(f,"scope"),asOfMs:String(asOf?+new Date(asOf):Date.now()),...(previous?{previousAsOfMs:String(+new Date(previous))}:{})}));});}}>
        <label>基线规则（取其已确认评价）<select name="baseline" className={field} required defaultValue={rules.find(r=>r.version===activeVersion)?.id??""}><option value="">选择规则</option>{rules.map(r=><option key={r.id} value={r.id}>{r.version}</option>)}</select></label>
        <label>实验规则（同一批事实重放）<select name="experiment" className={field} required><option value="">选择规则</option>{rules.map(r=><option key={r.id} value={r.id}>{r.version}</option>)}</select></label>
        <label>范围<select className={field} name="scope"><option value="student">当前学生</option><option value="current_class">当前班级在籍名单（非历史 roster）</option></select></label>
        <label>数据截止（留空为现在）<input type="datetime-local" name="asOf" className={field}/></label>
        <label>趋势对照起点（可选）<input type="datetime-local" name="previous" className={field}/></label>
        <button className={btn} disabled={busy}>冻结并运行只读对照</button>
      </form>
      {comparison&&<div className="space-y-2">
        <p className="break-all">输入摘要 {comparison.inputFingerprint}</p><p>{comparison.historyBoundary}</p><p>{comparison.participationMode}</p>
        <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr><th>维度</th><th>基线覆盖/均值</th><th>实验覆盖/均值</th><th>实验四分位/极值</th><th>高端/近下限</th></tr></thead><tbody>
          {comparison.aggregates.map(a=><tr key={a.dimension} className="border-t"><td>{dims[a.dimension]}</td>
            <td>{a.baseline.covered}/{a.baseline.eligible} · {score(a.baseline.mean)}</td><td>{a.experiment.covered}/{a.experiment.eligible} · {score(a.experiment.mean)}</td>
            <td>{score(a.experiment.q1)}–{score(a.experiment.q3)} · {score(a.experiment.min)}–{score(a.experiment.max)}</td><td>{a.experiment.saturated}/{a.experiment.nearFloor}</td></tr>)}
        </tbody></table></div>
        {comparison.records.map(r=><details className={row} key={r.studentId}><summary>{r.name} · 逐维贡献及差异</summary>
          {r.comparisons.map(c=><p key={c.dimension}>{dims[c.dimension]}：{score(c.baseline.score)}→{score(c.experiment.score)}；规则差 {score(c.ruleDelta)}；时间衰减 {score(c.timeDecayDelta)}；新证据/修订 {score(c.evidenceOrRevisionDelta)}；实验有效贡献 +{score(c.experiment.positive)} / {score(c.experiment.negative)}，证据 {c.experiment.episodes}、覆盖 {c.experiment.covered??"未知"}/{c.experiment.opportunities??"未知"}。{c.experiment.reason}</p>)}
          <p>参与修正实验：{r.participation.reason} · 因子 {score(r.participation.factor)} · 暴露量 {score(r.participation.adjustedExposure)}</p>
        </details>)}
        <button className={btn} onClick={()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(comparison,null,2)],{type:"application/json"}));
          a.download="scoring-comparison.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);}}>导出本机冻结输入与对照结果（含内部学生标识）</button>
      </div>}
    </div>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
