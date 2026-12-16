"use client";

import { B5BusinessPanels } from "./B5BusinessPanels";

import { B5ConfirmedEvidencePanel, type ConfirmedEvidenceData, type EvaluationRuleOption } from "./B5ConfirmedEvidencePanel";
import { useEffect, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import { displayDimensionScore, type DimensionEntry } from "@/lib/b4-ui/catalog";
import { creditDeliverableKinds, experimentalCreditFaceValues, type CreditDeliverableKind } from "@/config/credit-rules";

type Scope = { semesterId: string; studentId: string; classId: string };
type Pending = {
  endpoint: "ledgers" | "approvals" | "assessments" | "business";
  body: Record<string, unknown>;
  label: string;
  review?: unknown;
};
export type PostAction = (endpoint: Pending["endpoint"], body: Pending["body"], label: string, review?: unknown) => void;

type Batch = {
  id: string; batchType: string; title: string; batchHash: string; itemCount: number;
  status: string; requiresHumanSend: boolean; noSendOnly: boolean;
  frozenItemsJson: string; executionResultJson: string | null; rejectionReason: string | null;
};
type AssessmentData = {
  evidence: ConfirmedEvidenceData;
  experiments: boolean;
  rules: EvaluationRuleOption[];
  effective: { dimensions: DimensionEntry[]; ruleVersion: string | null };
  assessments: Array<{
    id: string; dimension: string; signedGrade: number | null; revision: number;
    status: string; invalidated: boolean; episodeKey: string; rubricVersion: string;
    eventId: string | null; responseId: string | null; sourceHash: string;
    productionJson:string|null;effectiveReason:string|null;baseWeight:number;proposedMultiplier:number|null;effectiveMultiplier:number|null;
  }>;
};
type Ledger = {
  credit: {
    current: number | null; overdueDebt: number | null; onTimeRate: number | null;
    fulfilledCount: number; activeOverdueCount: number; cancelledCount: number;
    overdueHistoryCount: number; halfLifeDays?: number;
  };
  elementPoints: {
    availableBalance: number | null; cumulativeEarned: number | null;
    historicalCleared: number | null; legacyNet: number;
  };
  commitments: Array<{
    id: string; action: string; dueDate: string; status: string; faceValue: number | null;
    promiseConfirmedAt: string | null; effectiveDueAt: string | null; promiseEvidenceRef: string | null;
    recipientKind: string | null; deliverableKind: CreditDeliverableKind | null;
    deliveryEvidenceRef: string | null; cancelReason: string | null;
  }>;
  creditEntries: Array<{
    id: string; delta: number; occurredAt: string; note: string | null;
    reversalOfId: string | null; entryKind: string;
  }>;
  resetEntries: Array<{
    id: string; balanceBefore: number; clearedAmount: number; balanceAfter: number;
    entryKind: string; reversalOfId: string | null; execution: { quarterKey: string; nodeId: string };
  }>;
};

const kinds: Record<CreditDeliverableKind, string> = {
  simple_material_qa: "简单资料或答疑", personalized_feedback: "个性化反馈",
  targeted_practice: "针对性练习", full_exam_analysis: "完整试卷分析", staged_intervention: "阶段干预",
};
const states: Record<string, string> = {
  pending: "待审核", rejected: "已驳回", effective: "已生效", revoked: "已撤销",
  active: "待履约", fulfilled: "已履约", cancelled: "已取消", frozen: "待审批",
  approved: "已批准", executed: "已执行", partially_invalidated: "部分失效",
  published: "有效", unknown: "未知", provisional: "暂定", stale: "过期", not_started: "未开始",
};
const panel = "min-w-0 space-y-3 rounded-lg border border-[var(--color-border)] p-4 text-xs";
const row = "space-y-2 border-t border-[var(--color-border)] py-2 break-words";
const button = "rounded border px-2 py-1 font-medium disabled:opacity-50";
const field = "block w-full rounded border px-2 py-1";
const date = (iso: string) => new Date(iso).toLocaleString("zh-CN");
const read = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const instant = (form: FormData, key: string) => new Date(read(form, key)).toISOString();

const fieldLabels: Record<string,string> = {
  title:"标题",summary:"摘要",studentId:"学生编号",name:"姓名",reason:"依据",revision:"版本",student:"学生",plan:"计划",displayName:"名称",
  recipient:"接收方",recipientKind:"接收方类型",content:"正文",text:"内容",finalText:"正式正文",teacherText:"教师正文",itemRevision:"正文版本",
  payload:"操作详情",items:"项目",classId:"班级编号",semesterId:"学期编号",sessionId:"课次编号",status:"状态",hash:"内容摘要",finalTextHash:"正文摘要",
  deliveryEvidenceRef:"履约凭据",deliveredAt:"交付时间",balance:"余额",clear:"清算",action:"操作",result:"结果",error:"异常",itemId:"项目编号",
};
function decode(raw:string){try{return JSON.parse(raw)}catch{return raw}}
function ReviewValue({value}:{value:unknown}) {
  if(Array.isArray(value))return <ol className="domain-review">{value.map((item,i)=><li key={i}><ReviewValue value={item}/></li>)}</ol>;
  if(value && typeof value==="object")return <dl className="domain-review">{Object.entries(value).map(([key,v])=><div key={key}><dt>{fieldLabels[key]??key}</dt><dd><ReviewValue value={v}/></dd></div>)}</dl>;
  return <span>{value==null?"未提供":typeof value==="boolean"?(value?"是":"否"):String(value)}</span>;
}

function Confirmation({ pending, close, submit }: {
  pending: Pending; close: () => void; submit: (secret: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={close} aria-label="教师确认"
      className="m-auto max-w-[min(32rem,95vw)] rounded-lg p-5 backdrop:bg-black/40">
      <form className="space-y-3 text-sm" autoComplete="off" onSubmit={e => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("credential") as HTMLInputElement;
        const secret = input.value;
        input.value = "";
        submit(secret);
      }}>
        <h3 className="font-semibold">{pending.label}</h3>
        {pending.review !== undefined && <ReviewValue value={pending.review}/>}
        <details><summary>核对本次操作参数</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(pending.body, null, 2)}</pre>
        </details>
        <label className="block">教师确认凭据（仅本次操作）
          <input className={field} required name="credential" type="password" minLength={12} maxLength={512} autoComplete="off" />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={button} onClick={close}>返回</button>
          <button className={button}>确认提交</button>
        </div>
      </form>
    </dialog>
  );
}

function Commitments({ ledger, studentId, stage }: { ledger: Ledger; studentId: string; stage: PostAction }) {
  return (
    <section className={panel} id="b5-commitments">
      <h3 className="text-sm font-semibold">服务承诺 · 近期 {ledger.commitments.length} 条</h3>
      <details>
        <summary>登记已作出的承诺</summary>
        <form className="mt-2 space-y-2" onSubmit={e => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const promiseEvidenceRef = read(data, "evidence");
          const action = read(data, "action");
          stage("ledgers", { action: "create_commitment", payload: {
            studentId, action, promiseEvidenceRef, sourceKey: JSON.stringify(["teacher", studentId, promiseEvidenceRef, action]),
            promisedAt: instant(data, "promised"), dueDate: instant(data, "due"),
            deliverableKind: read(data, "kind"), recipientKind: read(data, "recipient"),
          } }, "确认登记承诺 · " + action);
        }}>
          <label className="block">承诺事项<input name="action" className={field} required /></label>
          <label className="block">接收方<select name="recipient" className={field} required defaultValue="">
            <option value="" disabled>请选择</option><option value="student">学生</option><option value="parent">家长</option>
          </select></label>
          <label className="block">交付物与面值<select name="kind" className={field} required defaultValue="">
            <option value="" disabled>请选择</option>
            {creditDeliverableKinds.map(k => <option key={k} value={k}>{kinds[k]} · {experimentalCreditFaceValues.values[k]}</option>)}
          </select></label>
          <label className="block">承诺证据编号<input name="evidence" className={field} required /></label>
          <label className="block">承诺时间<input type="datetime-local" name="promised" className={field} required /></label>
          <label className="block">截止时间<input type="datetime-local" name="due" className={field} required /></label>
          <button className={button}>确认承诺</button>
        </form>
      </details>
      {ledger.commitments.map(c => (
        <details key={c.id} className={row}>
          <summary>{c.action} · {states[c.status] ?? c.status} · 截止 {c.effectiveDueAt ? date(c.effectiveDueAt) : c.dueDate}</summary>
          {!c.promiseConfirmedAt ? <p>缺少确认事实，旧记录只读。</p> : <>
            <p>{c.recipientKind === "student" ? "学生" : "家长"} · {c.deliverableKind && kinds[c.deliverableKind]} · 面值 {c.faceValue} · 承诺证据 {c.promiseEvidenceRef}</p>
            {c.deliveryEvidenceRef && <p>交付证据 {c.deliveryEvidenceRef}</p>}
            {c.cancelReason && <p>取消原因 {c.cancelReason}</p>}
            {c.status === "active" && <>
              <form className="space-y-2" onSubmit={e => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const delivery = { commitmentId: c.id, deliveredAt: instant(data, "delivered"), deliveryEvidenceRef: read(data, "evidence") };
                if (data.has("freeze")) {
                  stage("approvals", { action: "freeze", payload: { batchType: "credit_settlement", title: c.action,
                    items: [{ itemId: c.id, summary: c.action, payload: delivery }] } }, "冻结履约审批 · " + c.action);
                } else {
                  stage("ledgers", { action: "confirm_delivery_settle", ...delivery, idempotencyKey: "teacher:delivery:" + c.id }, "确认实际交付并结算 · " + c.action);
                }
              }}>
                <label className="block">实际交付时间<input type="datetime-local" name="delivered" className={field} required /></label>
                <label className="block">交付证据编号<input name="evidence" className={field} required /></label>
                <label className="block"><input type="checkbox" name="freeze" /> 仅冻结为审批批次，暂不结算</label>
                <button className={button}>提交履约记录</button>
              </form>
              <form className={row} onSubmit={e => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                stage("ledgers", { commitmentId: c.id, reason: read(data, "reason"),
                  action: "renegotiate_commitment", newDueAt: instant(data, "due") }, "改期承诺 · " + c.action);
              }}>
                <label className="block">变更原因<input name="reason" className={field} required /></label>
                <label className="block">新截止时间<input name="due" className={field} type="datetime-local" required /></label>
                <button className={button}>确认改期</button>
              </form>
              <form className={row} onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);
                stage("ledgers",{action:"cancel_commitment",commitmentId:c.id,reason:read(data,"reason")},"取消承诺 · "+c.action);}}>
                <label className="block">取消原因<input name="reason" className={field} required/></label>
                <button className={button}>取消承诺</button>
              </form>
            </>}
          </>}
        </details>
      ))}
    </section>
  );
}

export function B5LedgerAndApprovalPanels({ semesterId, studentId, classId, view }: Scope & {view:string}) {
  const shared=view==="operations"||view==="queue";
  const needAssessment=view==="lab"||view==="evidence";
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [assessments, setAssessments] = useState<AssessmentData | null>(null);
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [failedPanels, setFailedPanels] = useState<string[]>([]);
  const [health,setHealth]=useState<{scheduler:boolean;teacherConfigured:boolean;traces:{id:string;createdAt:string;detail:string}[]}|null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loadedScope, setLoadedScope] = useState("");
  const scopeKey = JSON.stringify([semesterId, studentId]);
  useEffect(() => {
    let live = true;
    if (!shared && (!semesterId || !classId)) return;
    const query = new URLSearchParams({ semesterId, studentId });
    Promise.allSettled([
      view==="service"?requestJson<Ledger>("/api/b4/ledgers?" + query):null,
      needAssessment?requestJson<AssessmentData>("/api/b4/assessments?" + query):null,
      shared?requestJson<{ batches: Batch[] } & NonNullable<typeof health>>("/api/b4/approvals"):null,
    ]).then(([l,a,b]) => {
      if (!live) return;
      setLedger(l.status === "fulfilled" ? l.value : null);
      setAssessments(a.status === "fulfilled" ? a.value : null);
      setBatches(b.status === "fulfilled" ? b.value?.batches??null : null);
      setFailedPanels([
        ...(l.status === "rejected" ? ["账本"] : []),
        ...(a.status === "rejected" ? ["评价"] : []),
        ...(b.status === "rejected" ? ["审批"] : []),
      ]);
      setLoadedScope(scopeKey);
      setHealth(b.status === "fulfilled" ? b.value : null);
    });
    return () => { live = false; };
  }, [semesterId, studentId, classId,refresh, scopeKey,view,needAssessment,shared]);

  const stage: PostAction = (endpoint, body, label, review) => {
    if (!busy && loadedScope === scopeKey) setPending({ endpoint, body, label, review });
  };
  async function submit(secret: string) {
    if (!pending || loadedScope !== scopeKey || busy) return;
    const action = pending;
    setPending(null); setBusy(true); setMessage("");
    try {
      await requestJson("/api/b4/" + action.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ST-Teacher-Confirmation": secret },
        body: JSON.stringify(action.body),
      });
      setMessage("操作完成");
      setRefresh(n => n + 1);
      window.dispatchEvent(new Event("b5-data-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "操作未完成");
    } finally { setBusy(false); }
  }
  if(!shared && (!classId || !semesterId)) return <p>请选择班级。</p>;
  return <div className="space-y-3" data-testid="b5-ledger-approval-panels">
    <p role="status" className="text-xs">{message}</p>
    {failedPanels.length > 0 && <p role="alert" className="text-sm">
      {failedPanels.join("、")}读取失败。<button className="underline" onClick={()=>setRefresh(n=>n+1)}>重新读取业务数据</button>
    </p>}
    {loadedScope !== scopeKey && <p role="status">正在加载…</p>}
    {loadedScope === scopeKey && <div className="domain-stack">
      {ledger && <><section className={panel} id="b5-credit">
        <h3 className="text-sm font-semibold">Credit 与元素分正式账本</h3>
        <p>当前 Credit：{ledger.credit.current?.toFixed(1) ?? "未知"} · 逾期欠账：{ledger.credit.overdueDebt ?? "未知"} · 按时履约率：{ledger.credit.onTimeRate === null ? "未知" : (100 * ledger.credit.onTimeRate).toFixed(0) + "%"}</p>
        <p>已确认履约 {ledger.credit.current === null ? "未知" : ledger.credit.fulfilledCount} · 历史逾期 {ledger.credit.current === null ? "未知" : ledger.credit.overdueHistoryCount} · 半衰期 {ledger.credit.halfLifeDays ?? "未知"} 天</p>
        <p>元素分可用：{ledger.elementPoints.availableBalance ?? "未知"} · 累计获得：{ledger.elementPoints.cumulativeEarned ?? "未知"} · 历史清算：{ledger.elementPoints.historicalCleared ?? "未知"}</p>
        <p>旧奖励流水净额：{ledger.elementPoints.legacyNet}</p>
        <details><summary>元素分清算分录</summary>
          {ledger.resetEntries.map(e=><div key={e.id} className={row}>
            <p>{e.execution.quarterKey} · {e.execution.nodeId} · {e.balanceBefore} → {e.balanceAfter} · 清算 {e.clearedAmount}</p>
            {e.clearedAmount>0 && !e.reversalOfId && !ledger.resetEntries.some(r=>r.reversalOfId===e.id) &&
              <button className={button} onClick={()=>stage("ledgers",{action:"reverse_element_reset",entryId:e.id,idempotencyKey:"teacher:reset-reversal:"+e.id},"确认冲正该清算分录",e)}>冲正清算</button>}
          </div>)}
        </details>
        <details><summary>Credit 分录</summary>
          {ledger.creditEntries.map(e => <div key={e.id} className={row}>
            <p>{date(e.occurredAt)} · {e.delta} · {e.note}</p>
            {e.entryKind === "delivery_settlement" && !ledger.creditEntries.some(r => r.reversalOfId === e.id) &&
              <form onSubmit={ev => { ev.preventDefault(); const f = new FormData(ev.currentTarget);
                stage("ledgers", { action:"reverse_credit", entryId:e.id, reason:read(f,"reason"), idempotencyKey:"teacher:reverse:"+e.id }, "冲正履约分录"); }}>
                <input name="reason" required placeholder="冲正原因" className={field}/><button className={button}>冲正</button>
              </form>}
          </div>)}
        </details>
      </section>
      <Commitments ledger={ledger} studentId={studentId} stage={stage}/></>}
      {assessments && view==="evidence" && <section className={panel}>
        <h3 className="text-sm font-semibold">正式六维评价</h3>
        <p>规则版本：{assessments?.effective.ruleVersion ?? "未启用"}</p>
        {assessments?.effective.dimensions.map(d => <p key={d.key}>{d.label}：{displayDimensionScore(d)} · {states[d.status] ?? d.status}{d.explanation && <span className="block opacity-75">{d.explanation}</span>}</p>)}
        {assessments?.assessments.map(a => <details key={a.id} className={row}>
          <summary>{a.dimension} · {a.signedGrade ?? "未评分"} · r{a.revision} · {states[a.status] ?? a.status}{a.invalidated ? "（已失效）" : ""}</summary>
          <p className="break-all">{a.episodeKey} · {a.rubricVersion} · {a.sourceHash}</p>
          <p>默认倍率 {a.baseWeight} · 建议 {a.proposedMultiplier??"未建议"} · 生效 {a.effectiveMultiplier??"未生效"}</p>
          {a.effectiveReason&&<p>生效依据：{a.effectiveReason}</p>}
          {a.productionJson&&<details><summary>评价依据、模型与规则准入</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(JSON.parse(a.productionJson),null,2)}</pre></details>}
          {a.status==="pending"&&!a.invalidated&&<form className="space-y-2" onSubmit={e=>{
            e.preventDefault();const f=new FormData(e.currentTarget),effectiveMultiplier=Number(f.get("multiplier")),effectiveReason=String(f.get("reason")??"").trim();
            const payload={assessmentId:a.id,revokePrevious:f.has("replace"),effectiveMultiplier,effectiveReason};
            stage("approvals",{action:"freeze",payload:{batchType:"assessment_publish",title:"评价审核",items:[{itemId:a.id,summary:a.dimension,payload}]}},
              "冻结评价及本次有效倍率审批",{candidate:a,payload});
          }}>
            <label>确认生效倍率<input name="multiplier" className="w-full rounded border px-2 py-1" type="number" min=".5" max="1.5" step=".01" defaultValue={1} required/></label>
            <label>本次核对理由<input name="reason" className="w-full rounded border px-2 py-1" required/></label>
            <label><input type="checkbox" name="replace"/> 明确撤销同来源旧生效修订</label>
            <button className={button}>加入审批</button>
          </form>}
          {a.status==="pending"&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);stage("assessments",{action:"reject",assessmentId:a.id,closureRef:String(f.get("reason"))},"驳回评价候选");}}>
            <label>驳回原因<input name="reason" required className="w-full rounded border px-2 py-1"/></label><button className={button}>驳回</button>
          </form>}
          {a.status==="effective"&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);stage("assessments",{action:"revoke",assessmentId:a.id,closureRef:String(f.get("reason"))},"撤销正式评价并重算");}}>
            <label>撤销原因<input name="reason" required className="w-full rounded border px-2 py-1"/></label><button className={button}>撤销评价</button>
          </form>}
        </details>)}
      </section>}
      {assessments && <B5ConfirmedEvidencePanel view={view} experiments={assessments.experiments} facts={assessments.evidence} rules={assessments.rules}
        activeVersion={assessments.effective.ruleVersion} semesterId={semesterId} studentId={studentId} classId={classId} stage={stage}/>}
      {["policy","overview","renewal","relationships","interventions"].includes(view)&&<B5BusinessPanels view={view} key={semesterId+":"+classId+":"+studentId} scope={{semesterId,classId,studentId}} stage={stage} refresh={refresh}/>}
      {view==="operations"&&<section className={panel} id="rc-operations">
        <h3 className="font-semibold text-sm">运行与授权</h3>
        <p>教师凭据 {health?.teacherConfigured?"已配置":"未配置，正式写入关闭"} · 自动清算 {health?.scheduler?"已启动，仍需教师授权计划":"未启用，授权计划不会自动执行"} · 模型用量及订阅费用未知</p>
        <a className="underline" href="/system/integrations">连接与设备</a> · <a className="underline" href="/system/configuration">模型与配置</a>
        <details><summary>最近操作轨迹 · 输入输出仅显示摘要</summary>
          {health?.traces.map(t=>{const detail=JSON.parse(t.detail);return <details key={t.id} className="border-t py-1"><summary>{new Date(t.createdAt).toLocaleString()} · {detail.operation} · {detail.stage} · {detail.elapsedMs} ms</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(detail,null,2)}</pre></details>;})}
        </details>
      </section>}
      {view==="reset" && <ElementResetPanel key={classId} classId={classId} stage={stage}/>}
      {view==="queue"&&batches && <section className={panel} id="b5-approvals">
        <h3 className="text-sm font-semibold">待审与执行记录</h3>
        {batches.length === 0 && <p>当前暂无冻结审批批次。</p>}
        {batches.map(b => <details className={row} key={b.id}>
          <summary>{b.title} · {states[b.status] ?? b.status} · {b.itemCount} 项</summary>
          <small>批次凭据 · {b.batchHash.slice(0,12)}</small>
          <ReviewValue value={decode(b.frozenItemsJson)}/>
          {b.requiresHumanSend && <p>外部发送必须由教师手动完成。</p>}
          {b.noSendOnly && <p>仅预填，不发送。</p>}
          {b.status === "frozen" && <div className="flex gap-2">
            <button className={button} onClick={() => stage("approvals",{action:"approve",batchId:b.id,expectedBatchHash:b.batchHash},"确认已逐项核对并批准",JSON.parse(b.frozenItemsJson))}>教师批准</button>
            <button className={button} onClick={() => stage("approvals",{action:"reject",batchId:b.id,expectedBatchHash:b.batchHash},"驳回批次")}>驳回</button>
          </div>}
          {b.status === "approved" && <div className="flex flex-wrap gap-2">
            {b.batchType==="scheduled_reset"?<span>已授权自动调度</span>:<button className={button} onClick={() => stage("approvals",{action:"execute",batchId:b.id,expectedBatchHash:b.batchHash,executionKey:"teacher:batch:"+b.id},"执行已批准批次",JSON.parse(b.frozenItemsJson))}>执行已批准批次</button>}
            <button className={button} onClick={() => stage("approvals",{action:"reject",batchId:b.id,expectedBatchHash:b.batchHash,reason:"教师撤回尚未执行的批准"},"撤回批准")}>撤回批准</button>
          </div>}
          {b.executionResultJson && <ReviewValue value={decode(b.executionResultJson)}/>}
        </details>)}
      </section>}
    </div>}
    {pending && loadedScope === scopeKey && <Confirmation pending={pending} close={() => setPending(null)} submit={secret => void submit(secret)}/>}
  </div>;
}

type ResetPreview = Record<string,unknown> & {
  items:Array<{studentId:string;name:string;balance:number;clear:number;cumulativeEarned:number}>;
  previewHash:string;
};
function ElementResetPanel({classId,stage}:{classId:string;stage:PostAction}) {
  const [preview,setPreview]=useState<ResetPreview|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [mode,setMode]=useState<"manual_confirm"|"preauthorized_auto">("manual_confirm");
  const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <section className={panel} id="b5-reset">
    <h3 className="text-sm font-semibold">元素分双节点清算</h3>
    <p>先由服务端核对当前在籍名单及既有流水，再冻结为教师审批批次。按实际入账时间结转，保留原始流水。选择自动模式并批准后，服务运行时按分钟检查剩余节点，按各截止时间重新计算余额。名单变化将阻断。可在审批列表撤回后续授权。</p>
    <details>
      <summary>配置并预览季度清算</summary>
      <form className="space-y-2 mt-2" onChange={()=>setPreview(null)} onSubmit={async e=>{
        e.preventDefault(); const form=new FormData(e.currentTarget);
        const secret=read(form,"credential");
        const credential=e.currentTarget.elements.namedItem("credential") as HTMLInputElement;
        credential.value="";
        setBusy(true);setError("");setPreview(null);
        try {
          const first=new Date(read(form,"first"));const second=new Date(read(form,"second"));
          const quarterKey=read(form,"quarter")||first.getFullYear()+"-Q"+Math.ceil((first.getMonth()+1)/3);
          const all=read(form,"scope")==="all";
          const scope=all?{kind:"all_students"}:{kind:"class_ids",classIds:[classId]};
          if(!all && !classId) throw new Error("请选择班级");
          const schedule={scheduleId:"element:"+quarterKey+":"+(all?"all":classId),ruleVersion:"example-element-reset-v1",
            timezone,scope,quarterKey,...(read(form,"quarter")?{customPeriod:{start:+new Date(read(form,"start")),endExclusive:+new Date(read(form,"end"))}}:{}),nodes:[{nodeId:"mid",cutoffAt:+first},{nodeId:"end",cutoffAt:+second}],
            mode,lateEntryPolicy:"next_period_carry"};
          const response=await requestJson<{payload:ResetPreview}>("/api/b4/ledgers",{
            method:"POST",headers:{"Content-Type":"application/json","X-ST-Teacher-Confirmation":secret},
            body:JSON.stringify({action:"preview_element_reset",payload:{schedule,nodeId:read(form,"node"),
              balancePolicy:"reviewed_legacy_net",...(mode==="preauthorized_auto"?{authorizationWindow:{
                validFrom:+new Date(read(form,"validFrom")),validUntil:+new Date(read(form,"validUntil")),
              }}:{})}}),
          });
          setPreview(response.payload);
        } catch(err) {setError(err instanceof Error?err.message:"生成清算预览失败");}
        finally {setBusy(false);}
      }}>
        <label className="block">范围<select name="scope" className={field}><option value="class">当前班级</option><option value="all">全部当前在籍学生</option></select></label>
        <p>浏览器时区：{timezone}。默认使用自然季度。自定义时同时填写季度编号与起止时刻，结束时刻不含在内。第二节点沿用同一配置。</p>
        <label>自定义季度编号<input className={field} name="quarter" placeholder="2030-Q1" pattern="[0-9]{4}-Q[1-4]"/></label>
        <label>季度起始<input className={field} name="start" type="datetime-local"/></label>
        <label>季度结束<input className={field} name="end" type="datetime-local"/></label>
        <label className="block">节点一<input required name="first" type="datetime-local" className={field}/></label>
        <label className="block">节点二<input required name="second" type="datetime-local" className={field}/></label>
        <label className="block">本次节点<select name="node" className={field}><option value="mid">节点一</option><option value="end">节点二</option></select></label>
        <label className="block">执行方式<select className={field} value={mode} onChange={e=>setMode(e.target.value==="preauthorized_auto"?"preauthorized_auto":"manual_confirm")}><option value="manual_confirm">手动确认</option><option value="preauthorized_auto">教师预授权</option></select></label>
        {mode==="preauthorized_auto"&&<>
          <label className="block">授权生效<input required name="validFrom" type="datetime-local" className={field}/></label>
          <label className="block">授权失效<input required name="validUntil" type="datetime-local" className={field}/></label>
        </>}
        <label className="block"><input type="checkbox" required/> 我确认本次预览以现存旧奖励净额及已批准清算作为核对基础，不补造历史记录。</label>
        <label className="block">教师确认凭据（仅预览使用）<input name="credential" type="password" autoComplete="off" minLength={12} required className={field}/></label>
        <button disabled={busy} className={button}>生成服务端清算预览</button>
      </form>
      {error&&<p role="alert">{error}</p>}
      {preview&&<div className={row}>
        <p>在籍 {preview.items.length} 人 · 本次待清算 {preview.items.reduce((n,i)=>n+i.clear,0)} 分</p>
        <div className="max-h-56 overflow-auto">{preview.items.map(i=><p key={i.studentId}>{i.name}：余额 {i.balance}，清算 {i.clear}，累计 {i.cumulativeEarned}</p>)}</div>
        <button className={button} onClick={()=>stage("approvals",{action:"freeze",payload:{
          batchType:mode==="preauthorized_auto"?"scheduled_reset":"element_reset",title:mode==="preauthorized_auto"?"自动清算 · 授权剩余节点按到期余额结算":"元素分清算节点",items:[{itemId:preview.previewHash,summary:"教师核对清算名单与余额",payload:preview}],
        }},"冻结当前清算预览",preview)}>冻结清算审批</button>
      </div>}
    </details>
  </section>;
}
