"use client";
import { useEffect,useState,type CSSProperties } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { requestJson } from "@/lib/api-client";
import { TeachingDesk,type Desk } from "./TeachingDesk";
import { displayDimensionScore,type DimensionEntry } from "@/lib/b4-ui/catalog";
import type { PostAction } from "./B5LedgerAndApprovalPanels";

type Scope={semesterId:string;classId:string;studentId:string};
type Work={id:string;workKey:string;revision:number;kind:string;status:string;title:string;plan:string;
  dueAt:string|null;actualStart:string|null;actualEnd:string|null;executionRef:string|null;reviewRef:string|null;
  outcome:string|null;changeReason:string;actorKind:string;recordedAt:string};
type Renewal={id:string;studentId:string;revision:number;included:boolean;intent:string;paymentStatus:string;
  intentRef:string|null;paymentRef:string|null;changeReason:string;student:{name:string}};
type Totals={eligible:number;paid:number;rate:number|null;considering:number;intends:number;noIntent:number;unknownIntent:number;unknownPayment:number};
type Cycle={id:string;name:string;startsOn:string;endsOn:string;targetCount:number;remainingTarget:number;targetRevision:number;initialTargetCount:number;targetRevisions:Array<{id:string;revision:number;targetCount:number;reason:string}>;
  totals:Totals;classTotals:Totals;rows:Renewal[];history:Renewal[]};
type Preview={semesterId:string;classIds:string[];rosterFingerprint:string;roster:Array<{studentId:string;studentName:string;classId:string;className:string}>};
type Overview={klass:{name:string|null;code:string};asOf:number;ruleVersion:string|null;rosterCount:number;
  students:Array<{studentId:string;name:string;dimensions:DimensionEntry[];credit:number|null;overdueDebt:number|null}>;
  dimensions:Array<{key:string;eligible:number;covered:number;mean:number|null;median:number|null;q1:number|null;q3:number|null;distribution:Array<{lo:number;count:number}>}>;
  sessions:Array<{id:string;code:string;date:string;type:string;displayLabel:string|null;_count:{events:number;questionResponses:number;recordings:number}}>};
type Data={desk:Desk|null;overview:Overview;renewal:Cycle[];work:{current:Work[];history:Work[];
  communications:Array<{id:string;target:string;summary:string;occurredAt:string;session:{id:string;date:string;code:string}}> }|null};
const panel="min-w-0 space-y-3 rounded-lg border border-[var(--color-border)] p-4 text-xs";
const field="block w-full rounded border px-2 py-1";
const button="rounded border px-2 py-1 font-medium disabled:opacity-50";
const row="space-y-2 border-t py-2 break-words";
const read=(f:FormData,key:string)=>String(f.get(key)??"").trim();
const optional=(f:FormData,key:string)=>read(f,key)||null;
const time=(f:FormData,key:string)=>read(f,key)?new Date(read(f,key)).toISOString():null;
function localTime(value:string|null){if(!value)return "";const d=new Date(value);return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}
const num=(n:number|null)=>n===null?"未知":n.toFixed(1);
const labels:Record<string,string>={initiative:"主动性",ability:"学习能力",compliance:"依从性",external:"外部表现",internal:"内部表现",relationship:"客户关系",
  candidate:"未批准候选",planned:"已确认计划",in_progress:"落实中",awaiting_review:"待效果评估",closed:"已结案",cancelled:"已撤回",
  independent_teaching:"独立辅导",intervention:"学生干预",unknown:"未知",considering:"考虑中",intends_to_renew:"有续班意愿",
  does_not_intend:"无续班意愿",not_paid:"已核实未付",confirmed_paid:"已核实成交",refunded:"已核实退款"};
const options=(keys:string[])=>keys.map(k=><option key={k} value={k}>{labels[k]}</option>);
const fmt=(s:string|null)=>s?new Date(s).toLocaleString("zh-CN"):"未记录";

function ClassPanel({data,scope}:{data:Overview;scope:Scope}){
  const search=useSearchParams();
  const field=data.dimensions.find(row=>row.key===search.get("dimension"));
  const range=field?.distribution.find(bin=>String(bin.lo)===search.get("band"));
  function filter(d?:string, lo?:number){
    const url=new URL(location.href);
    if(d&&lo!=null) {
      url.searchParams.set("dimension",d);
      url.searchParams.set("band",String(lo));
    } else {
      url.searchParams.delete("dimension");
      url.searchParams.delete("band");
    }
    window.history.replaceState(null,"",url);
  }
  const shown=data.students.filter(s=>{
    if(!field||!range)return true;
    const v=s.dimensions.find(d=>d.key===field.key);
    return v?.status==="published"&&v.score!==null&&v.score>=range.lo&&v.score<range.lo+20;
  });
  return <section className={panel} id="b5-class-overview">
    <h3>班级发展 · {data.klass.name??data.klass.code}</h3>
    <p>在读 {data.rosterCount} 人 · 截至 {new Date(data.asOf).toLocaleString("zh-CN")} · {data.ruleVersion??"评分规则未启用"}</p>
    {data.dimensions.some(d=>d.covered>0)?<>
      <div className="overflow-x-auto"><table className="w-full"><thead><tr>
        <th>属性</th><th>覆盖</th><th>均值</th><th>中位数</th><th>中间 50%</th><th>分布 · 0 至 100 分，每格 20 分</th>
      </tr></thead><tbody>
      {data.dimensions.map(d=><tr key={d.key}>
        <td>{labels[d.key]}</td><td>{d.covered}/{d.eligible}</td>
        {d.covered?<><td>{num(d.mean)}</td><td>{num(d.median)}</td><td>{num(d.q1)}–{num(d.q3)}</td>
        <td><div className="distribution">{d.distribution.map(bin=><button key={bin.lo}
          title={labels[d.key]+" · "+bin.lo+" 至不足 "+(bin.lo+20)+" 分 · "+bin.count+" 人"}
          disabled={!bin.count} aria-pressed={field===d&&range===bin}
          style={{"--intensity":Math.min(62,10+52*bin.count/d.covered)+"%"} as CSSProperties}
          onClick={()=>field===d&&range===bin?filter():filter(d.key,bin.lo)}>{bin.count}</button>)}</div></td></>:<td colSpan={4}>暂无有效分</td>}
      </tr>)}
      </tbody></table></div>
      <p>点选区间筛选学生。仅统计当前有效分，未知、暂定和过期不参与计算。</p>
    </>:<p>当前暂无可比较的六维数据。<Link href={"/system/rules?"+new URLSearchParams(scope)}>核对规则与证据 ↗</Link></p>}
    <div className="domain-actions"><h3>班级学生 · {shown.length} 人</h3>
      {field&&range&&<button onClick={()=>filter()}>{labels[field.key]} · {range.lo} 至不足 {range.lo+20} 分 ×</button>}
    </div>
    <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>学生</th>{data.dimensions.map(d=><th key={d.key}>{labels[d.key]}</th>)}<th>Credit</th><th>债务</th></tr></thead><tbody>
      {shown.map(s=><tr key={s.studentId}><td><Link href={"/students/"+encodeURIComponent(s.studentId)+"?"+new URLSearchParams({semesterId:scope.semesterId,classId:scope.classId,...(field?{dimension:field.key}:{})})}>{s.name} ↗</Link></td>
        {data.dimensions.map(d=>{const value=s.dimensions.find(v=>v.key===d.key);return <td key={d.key} title={value?.explanation}>{value?displayDimensionScore(value):"—"}</td>;})}
        <td>{num(s.credit)}</td><td>{num(s.overdueDebt)}</td></tr>)}
    </tbody></table></div>
    <details open><summary>近期课次 · 课堂证据</summary>{data.sessions.map(s=><p key={s.id} className={row}>{s.date} · {s.displayLabel??s.code} · {s.type==="CHECKPOINT"?"检查点":"常规课"} · {s._count.events}事件 / {s._count.questionResponses}作答记录 / {s._count.recordings}录音</p>)}
      <Link className="underline" href={"/semesters/"+scope.semesterId}>全部课次与教学进度 ↗</Link>
    </details>
  </section>;
}

function RenewalPanel({scope,cycles,students,stage,desk}:{desk:Desk|null;scope:Scope;cycles:Cycle[];students:Overview["students"];stage:PostAction}){
  const [preview,setPreview]=useState<Preview|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [filter,setFilter]=useState("all");
  const [sort,setSort]=useState("name");
  const [search,setSearch]=useState("");
  const post=(action:string,payload:Record<string,unknown>,title:string,review?:unknown)=>stage("business",{action,payload},title,review??payload);
  return <section className={panel} id="b5-renewal">
    <h3 className="text-sm font-semibold">客户经营 · 续班周期</h3>
    <p>冻结名单及班级归属，转班/停用不会自动改变旧分母。纳入、排除和意愿/付款纠正均追加修订；意愿与实际成交严格独立。</p>
    <button className={button} disabled={busy} onClick={async()=>{setBusy(true);setError("");setPreview(null);try{
      setPreview(await requestJson<Preview>("/api/b4/business?"+new URLSearchParams({semesterId:scope.semesterId,classId:scope.classId,mode:"renewal_preview"})));
    }catch(e){setError(e instanceof Error?e.message:"名单读取失败");}finally{setBusy(false);}}}>核对当前班级续班名单</button>
    {error&&<p role="alert">{error}</p>}
    {preview&&<form className={row} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
      const payload={semesterId:preview.semesterId,classIds:preview.classIds,rosterFingerprint:preview.rosterFingerprint,
        requestKey:crypto.randomUUID(),name:read(f,"name"),startsOn:read(f,"start"),endsOn:read(f,"end"),targetCount:Number(read(f,"target"))};
      post("create_renewal_cycle",payload,"冻结续班目标及名单",{...payload,roster:preview.roster});}}>
      <p>初始分母 {preview.roster.length} 人：{preview.roster.map(r=>r.studentName).join("、")||"无"}</p>
      <label>周期名称<input className={field} name="name" required/></label>
      <div className="grid grid-cols-2 gap-2"><label>开始<input className={field} type="date" name="start" required/></label>
      <label>结束<input className={field} type="date" name="end" required/></label></div>
      <label>目标成交人数<input className={field} type="number" min="0" max={preview.roster.length} defaultValue={preview.roster.length} name="target" required/></label>
      <button className={button} disabled={!preview.roster.length}>确认冻结周期</button>
    </form>}
    <div className="flex flex-wrap gap-2">
      <input aria-label="搜索续班学生" placeholder="搜索学生" className="rounded border px-2" value={search} onChange={e=>setSearch(e.target.value)}/>
      <select aria-label="续班筛选" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部</option><option value="included">有效成员</option><option value="unknown">付款未知</option><option value="confirmed_paid">已成交</option><option value="excluded">已排除</option></select>
      <select aria-label="续班排序" value={sort} onChange={e=>setSort(e.target.value)}><option value="name">姓名</option><option value="credit">Credit</option><option value="debt">欠账</option></select>
    </div>
    {cycles.map(c=>{
      const rows=c.rows.filter(r=>r.student.name.includes(search)&&(filter==="all"||filter==="included"&&r.included||filter==="excluded"&&!r.included||r.paymentStatus===filter&&r.included));
      const metric=(r:Renewal)=>{const s=students.find(s=>s.studentId===r.studentId);return (sort==="credit"?s?.credit:s?.overdueDebt)??-Infinity;};
      rows.sort((a,b)=>sort==="name"?a.student.name.localeCompare(b.student.name,"zh-CN"):metric(b)-metric(a)||a.student.name.localeCompare(b.student.name,"zh-CN"));
      return <details key={c.id} className={row} open><summary>{c.name} · {c.startsOn}—{c.endsOn}</summary>
        <p>全周期：目标 {c.targetCount} · 已核实成交 {c.totals.paid}/{c.totals.eligible} · 距目标 {c.remainingTarget}</p>
        <details className={row}><summary>目标调整与历史</summary>
          <p>初始目标 {c.initialTargetCount} 人</p>
          {c.targetRevisions.map(t=><p key={t.id}>r{t.revision} · {t.targetCount} 人 · {t.reason}</p>)}
          <form key={c.targetRevision} className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);post("revise_renewal_target",{
            cycleId:c.id,expectedRevision:c.targetRevision,targetCount:Number(read(f,"target")),reason:read(f,"reason")},"确认续班目标调整");}}>
            <label>新目标人数<input name="target" type="number" min="0" max={c.totals.eligible} defaultValue={c.targetCount} className={field} required/></label>
            <label>调整依据<input name="reason" className={field} required/></label><button className={button}>确认目标修订</button>
          </form>
        </details>
        <p>本班冻结范围：{c.classTotals.paid}/{c.classTotals.eligible} · 续班率 {c.classTotals.rate===null?"未知":(c.classTotals.rate*100).toFixed(1)+"%"} · 付款未知 {c.classTotals.unknownPayment} · 意愿未知 {c.classTotals.unknownIntent}</p>
        {rows.map(r=>{const student=students.find(s=>s.studentId===r.studentId);const relation=student?.dimensions.find(d=>d.key==="relationship");
          return <details key={r.id} className={row}><summary>{r.student.name} · {r.included?"纳入":"排除"} · {labels[r.intent]} · {labels[r.paymentStatus]} · Credit {num(student?.credit??null)} · 关系 {relation?displayDimensionScore(relation):"未知"} · 欠账 {num(student?.overdueDebt??null)} · 未完成承诺 {student&&desk?desk.commitments.filter(c=>c.studentId===r.studentId).length:"未知"}</summary>
            <p>可比校内化学排名 · {desk?.changes.find(c=>c.studentId===r.studentId)?.pair.map(e=>e.examDate+" "+e.examType+" "+e.rank+"/"+e.participants+" ("+e.ref+")").join(" → ")??"缺少两次同口径排名"}</p>
            {student&&<a className="underline" href={"/students/"+encodeURIComponent(r.studentId)+"?semesterId="+encodeURIComponent(scope.semesterId)}>查看学生、校内证据与承诺</a>}
            <form className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
              post("revise_renewal",{cycleId:c.id,studentId:r.studentId,expectedRevision:r.revision,included:f.has("included"),
                intent:read(f,"intent"),paymentStatus:read(f,"payment"),intentRef:optional(f,"intentRef"),paymentRef:optional(f,"paymentRef"),
                changeReason:read(f,"reason")},"核对续班事实修订 · "+r.student.name);}}>
              <label><input type="checkbox" name="included" defaultChecked={r.included}/> 纳入本周期分母</label>
              <label>已核实意愿<select name="intent" defaultValue={r.intent} className={field}>{options(["unknown","considering","intends_to_renew","does_not_intend"])}</select></label>
              <label>意愿事实依据<input name="intentRef" className={field} defaultValue={r.intentRef??""}/></label>
              <label>付款事实<select name="payment" className={field} defaultValue={r.paymentStatus}>{options(["unknown","not_paid","confirmed_paid","refunded"])}</select></label>
              <label>付款事实依据<input name="paymentRef" className={field} defaultValue={r.paymentRef??""}/></label>
              <label>本次修订原因<input name="reason" className={field} required/></label>
              <button className={button}>确认本次修订</button>
            </form>
            <details><summary>历史修订</summary>{c.history.filter(h=>h.studentId===r.studentId).map(h=><p key={h.id}>r{h.revision} · {h.included?"纳入":"排除"} · {labels[h.intent]} · {labels[h.paymentStatus]} · {h.changeReason}</p>)}</details>
          </details>;})}
        {students.some(s=>!c.rows.some(r=>r.studentId===s.studentId))&&<form className={row} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);post("revise_renewal",{
          cycleId:c.id,studentId:read(f,"student"),expectedRevision:0,included:true,changeReason:read(f,"reason")},"明确新增周期成员");}}>
          <label>新增名单成员<select className={field} name="student">{students.filter(s=>!c.rows.some(r=>r.studentId===s.studentId)).map(s=><option value={s.studentId} key={s.studentId}>{s.name}</option>)}</select></label>
          <label>纳入原因<input className={field} name="reason" required/></label><button className={button}>确认调整分母</button>
        </form>}
      </details>;
    })}
    {!cycles.length&&<p>当前班级尚无教师确认的续班周期。</p>}
  </section>;
}
function WorkPanel({scope,work,stage}:{scope:Scope;work:Data["work"];stage:PostAction}){
  const [kind,setKind]=useState("intervention");
  const post=(payload:Record<string,unknown>,title:string)=>stage("business",{action:"revise_teaching_work",payload:{semesterId:scope.semesterId,studentId:scope.studentId,...payload}},title);
  const current=work?.current??[];
  return <section className={panel} id="b5-student-work">
    <h3 className="text-sm font-semibold">独立教学与学生干预</h3>
    <p>独立辅导不改变主班归属或考勤分母。干预计划、落实、效果评估分开确认；Agent 候选不会自动生效。</p>
    <details><summary>登记独立辅导 / 确认新干预计划</summary>
      <form className="space-y-2 mt-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
        post({workKey:crypto.randomUUID(),expectedRevision:0,kind,status:kind==="independent_teaching"?"closed":"planned",
          title:read(f,"title"),plan:read(f,"plan"),dueAt:time(f,"due"),actualStart:time(f,"start"),actualEnd:time(f,"end"),
          executionRef:optional(f,"executionRef"),changeReason:read(f,"reason")},"确认新教学事实或干预计划");}}>
        <label>业务类型<select className={field} value={kind} onChange={e=>setKind(e.target.value)}>{options(["intervention","independent_teaching"])}</select></label>
        <label>标题<input className={field} name="title" required/></label>
        <label>{kind==="intervention"?"计划与目标":"实际教学内容"}<textarea className={field} name="plan" required/></label>
        {kind==="intervention"?<label>复查/到期时间<input className={field} type="datetime-local" name="due"/></label>:<>
          <label>实际开始<input className={field} type="datetime-local" name="start" required/></label>
          <label>实际结束<input className={field} type="datetime-local" name="end" required/></label>
          <label>落实证据<input className={field} name="executionRef" required/></label>
        </>}
        <label>确认依据<input className={field} name="reason" required/></label>
        <button className={button}>确认登记</button>
      </form>
    </details>
    <p>待落实 {current.filter(w=>["planned","in_progress"].includes(w.status)).length} · 待评估 {current.filter(w=>w.status==="awaiting_review").length} · 未批准候选 {current.filter(w=>w.status==="candidate").length}</p>
    {current.map(w=><details key={w.id} className={row}><summary>{labels[w.kind]} · {w.title} · {labels[w.status]} · r{w.revision}</summary>
      <p>{w.plan}</p>
      {w.status==="candidate"&&<button className={button} onClick={()=>stage("approvals",{action:"freeze",payload:{batchType:"intervention",title:w.title,items:[{itemId:w.id,summary:w.title,payload:{workKey:w.workKey,revision:w.revision}}]}},"冻结干预候选",w)}>冻结为干预审批</button>}<p>到期 {fmt(w.dueAt)} · 实际 {fmt(w.actualStart)}—{fmt(w.actualEnd)}</p>
      {w.executionRef&&<p>落实依据 {w.executionRef}</p>}{w.reviewRef&&<p>评估依据 {w.reviewRef}：{w.outcome}</p>}
      {w.status!=="cancelled"&&<form className="space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const status=read(f,"status");
        post({workKey:w.workKey,expectedRevision:w.revision,kind:w.kind,status,title:read(f,"title"),plan:read(f,"plan"),
          dueAt:time(f,"due"),actualStart:time(f,"start"),actualEnd:time(f,"end"),executionRef:optional(f,"executionRef"),
          reviewRef:optional(f,"reviewRef"),outcome:optional(f,"outcome"),changeReason:read(f,"reason")},"确认教学记录新修订 · "+w.title);}}>
        <label>下一状态<select name="status" className={field}>{options(w.status==="candidate"?["planned","cancelled"]:w.status==="planned"?["planned","in_progress","cancelled"]:w.status==="in_progress"?["in_progress","awaiting_review","cancelled"]:w.status==="awaiting_review"?["awaiting_review","closed","cancelled"]:["closed","cancelled"])}</select></label>
        <label>标题<input name="title" className={field} defaultValue={w.title} required/></label>
        <label>计划或内容<textarea name="plan" className={field} defaultValue={w.plan} required/></label>
        <label>到期<input name="due" type="datetime-local" className={field} defaultValue={localTime(w.dueAt)}/></label>
        <label>实际开始<input name="start" type="datetime-local" className={field} defaultValue={localTime(w.actualStart)}/></label>
        <label>实际结束<input name="end" type="datetime-local" className={field} defaultValue={localTime(w.actualEnd)}/></label>
        <label>落实证据<input name="executionRef" className={field} defaultValue={w.executionRef??""}/></label>
        <label>效果评估依据（结案时填写）<input name="reviewRef" className={field} defaultValue={w.reviewRef??""}/></label>
        <label>效果评估结论<textarea name="outcome" className={field} defaultValue={w.outcome??""}/></label>
        <label>修订/撤回原因<input name="reason" className={field} required/></label>
        <button className={button}>确认状态与事实</button>
      </form>}
      <details><summary>记录历史</summary>{work?.history.filter(h=>h.workKey===w.workKey).map(h=><p key={h.id}>r{h.revision} · {labels[h.status]} · {h.actorKind} · {h.changeReason}</p>)}</details>
    </details>)}
  </section>;
}
export function B5BusinessPanels({scope,stage,refresh,view}:{view:string;scope:Scope;stage:PostAction;refresh:number}){
  const [data,setData]=useState<Data|null>(null);
  const [error,setError]=useState("");
  const [retry,reload]=useState(0);
  useEffect(()=>{const controller=new AbortController();
    requestJson<Data>("/api/b4/business?"+new URLSearchParams({semesterId:scope.semesterId,classId:scope.classId,...(scope.studentId&&view!=="overview"?{studentId:scope.studentId}:{})}),{signal:controller.signal}).then(v=>{if(!controller.signal.aborted){setData(v);setError("");}})
      .catch(e=>{if(!controller.signal.aborted){setData(null);setError(e instanceof Error?e.message:"读取失败");}});
    return ()=>controller.abort();
  },[scope.semesterId,scope.classId,scope.studentId,refresh,view,retry]);
  return <>{!error&&!data&&<p role="status">正在读取…</p>}{error&&<p role="alert" className={panel}>{error} <button onClick={()=>reload(n=>n+1)}>重试</button></p>}{data&&<>
    {view==="relationships"&&<section className={panel}>
    <details id="rc-relationship" open><summary>{data.desk?.member.student.name} · 家校沟通 {data.work?.communications.length??0} 条</summary>
      <p>仅显示所选学生的沟通记录。</p>
      {data.work?.communications.map(c=><div className={row} key={c.id}><p>{c.occurredAt||"发生时间未知"} · {c.target} · {c.session.date}</p><p>{c.summary}</p></div>)}
    </details>
    <div className="domain-actions"><Link href={"/feedback?"+new URLSearchParams(scope)}>编辑反馈</Link><Link href={"/wecom?"+new URLSearchParams(scope)}>企微协作</Link></div>
    </section>}
    {data.desk&&view!=="renewal"&&<TeachingDesk view={view} key={data.desk.asOf} desk={data.desk} scope={scope} stage={stage}/>}
    {view==="policy"&&!data.desk&&<p>班级尚无学生，暂不能读取教学政策。可在班级发展中查看课次。</p>}
    {view==="overview"&&<ClassPanel data={data.overview} scope={scope}/>}
    {view==="interventions"&&<WorkPanel scope={scope} work={data.work} stage={stage}/>}
    {view==="renewal"&&<RenewalPanel desk={data.desk} scope={scope} cycles={data.renewal} students={data.overview.students} stage={stage}/>}
  </>}</>;
}
