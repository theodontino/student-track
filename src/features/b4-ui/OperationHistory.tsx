"use client";

import { useState } from "react";
import { z } from "zod";

const schema = z.object({
  attempt: z.string(), operation: z.string(), stage: z.string(), elapsedMs: z.number(),
  errorCode: z.number().optional(), revision: z.number().optional(),
  batchRef: z.string().optional(), refs: z.record(z.string(), z.string()).default({}),
  inputHash: z.string().optional(), outputHash: z.string().optional(),
  outcomes: z.object({total:z.number(),invalidated:z.number(),replay:z.boolean()}).optional(),
});
type Row = { id:string; createdAt:string; detail:string };
const names:Record<string,string> = {
  "approvals.execute":"执行审批批次","approvals.approve":"教师批准","approvals.reject":"教师驳回",
  "approvals.freeze":"冻结审批内容", save_checkpoint:"保存助教交接", get_checkpoint:"读取助教交接",
  list_checkpoints:"查找交接记录", get_collection_status:"核查课次材料", get_feedback_items:"读取反馈依据",
  submit_feedback_drafts:"提交反馈草稿", plan_lesson:"准备教案",
};
const states:Record<string,string> = {
  started:"仅有开始记录", completed:"已完成", blocked:"已阻塞", needs_attention:"需核对",
  failed:"失败", partially_invalidated:"部分内容已失效",
};
function parse(text:string) {
  try { return schema.parse(JSON.parse(text)); } catch { return null; }
}

export function OperationHistory({rows}:{rows:Row[]}) {
  const [issues,setIssues]=useState(false);
  const [filter,setFilter]=useState("");
  const attempts=new Map<string,{row:Row;data:z.infer<typeof schema>}>();
  let unreadable=0;
  for(const row of rows){
    const data=parse(row.detail);
    if(!data){unreadable++;continue}
    if (!attempts.has(data.attempt)||data.stage!=="started") attempts.set(data.attempt,{row,data});
  }
  const visible=[...attempts.values()].filter(({data})=>
    (!issues||data.stage!=="completed")&&(!filter||[data.batchRef,...Object.values(data.refs)].includes(filter)));
  return <section className="domain-stack">
    <div className="domain-row"><h3>最近操作轨迹</h3>
      <label><input type="checkbox" checked={issues} onChange={e=>setIssues(e.target.checked)}/> 只看异常与待核对</label>
      {filter&&<button onClick={()=>setFilter("")}>清除关联筛选</button>}
    </div>
    {unreadable>0&&<p role="alert">{unreadable} 条旧记录无法解析</p>}
    {!visible.length&&<p>当前范围没有匹配记录</p>}
    {visible.map(({row,data:d})=>{
      const batch=d.batchRef||d.refs.batchId;
      const count=d.outcomes;
      return <details key={row.id}>
        <summary><time>{new Date(row.createdAt).toLocaleString()}</time>　{names[d.operation]??d.operation}　
          <strong style={{color:d.stage==="completed"?"var(--st-accent)":"var(--st-gold)"}}>{states[d.stage]??d.stage}</strong>
          {d.errorCode&&" · "+d.errorCode}　{d.stage!=="started"&&d.elapsedMs+" ms"}
          {d.revision!=null&&" · r"+d.revision}
        </summary>
        {count&&<p>共 {count.total} 项，失效 {count.invalidated} 项{count.replay?" · 已返回首次执行结果":""}</p>}
        <div className="domain-actions">
          {batch&&<button onClick={()=>setFilter(batch)}>同一审批批次</button>}
          {d.refs.jobId&&<button onClick={()=>setFilter(d.refs.jobId)}>同一助教任务</button>}
          {d.refs.planId&&<button onClick={()=>setFilter(d.refs.planId)}>同一反馈计划</button>}
        </div>
        <details><summary>技术摘要与范围指纹</summary>
          <pre className="whitespace-pre-wrap break-all">{JSON.stringify(d,null,2)}</pre>
        </details>
      </details>;
    })}
  </section>;
}
