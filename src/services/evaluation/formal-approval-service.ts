import { businessFacts, executeBusiness } from "./business-approval";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ApprovalBatch, Prisma, PrismaClient } from "@/generated/prisma/client";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";
import { approveAssessmentCandidate } from "@/services/evaluation/formal-assessment-service";
import { confirmCommitmentDeliveryAndSettleCredit } from "@/services/evaluation/formal-ledger-service";
import { prepareReset, settleFrozenReset } from "@/services/evaluation/persisted-reset";
import { ServiceError } from "@/services/service-error";

export type ApprovalActor = { role: "teacher" | "agent"; actorId: string };
export const APPROVAL_BATCH_TYPES = [
  "teaching_decision", "feedback_approval", "intervention", "assessment_publish", "credit_settlement", "scheduled_reset", "element_reset", "wcg_prefill", "external_send",
] as const;
export type ApprovalBatchType = (typeof APPROVAL_BATCH_TYPES)[number];
const id = z.string().trim().min(1);
const itemSchema = z.strictObject({ itemId:id, summary:id, payload:z.record(z.string(),z.unknown()) });
const freezeBatchSchema = z.strictObject({
  batchType:z.enum(APPROVAL_BATCH_TYPES), title:id.max(160),
  createdBy:id.optional(), // legacy input; never used as the authority
  items:z.array(itemSchema).min(1).max(100),
});
const assessmentRequest = z.strictObject({ assessmentId:id, revokePrevious:z.boolean().default(false),
  effectiveMultiplier:z.number().min(.5).max(1.5).optional(),effectiveReason:z.string().trim().min(1).max(1000).optional() });
const creditRequest = z.strictObject({
  commitmentId:id, deliveredAt:z.iso.datetime({offset:true}), deliveryEvidenceRef:id,
});
const frozenItemSchema = itemSchema.extend({ itemHash:z.string().regex(/^[a-f0-9]{64}$/) });
export type FrozenApprovalItem = z.output<typeof frozenItemSchema>;

function assertTeacher(actor: ApprovalActor, actionLabel: string) {
  if (actor.role !== "teacher" || !actor.actorId.trim())
    throw new ServiceError(`仅可信教师入口可执行${actionLabel}，禁止 Agent 自报审批或越权`,403);
}
function jsonFacts(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value,(_,v) => typeof v === "bigint" ? String(v) : v));
}
async function assessmentFacts(tx:Prisma.TransactionClient, assessmentId:string) {
  const target = await tx.eventAssessment.findUnique({where:{id:assessmentId}, include:{
    student:{select:{id:true,name:true}}, rules:{select:{id:true,version:true,contentHash:true}},
  }});
  if (!target) return null;
  const previous = await tx.eventAssessment.findFirst({where:{
    studentId:target.studentId,episodeKey:target.episodeKey,dimension:target.dimension,
    rulesId:target.rulesId,status:"effective",
  },select:{id:true,revision:true,sourceHash:true,effectiveAt:true,invalidated:true}});
  return jsonFacts({target,previous});
}
async function commitmentFacts(tx:Prisma.TransactionClient, commitmentId:string) {
  const target = await tx.teachingCommitment.findUnique({where:{id:commitmentId},include:{
    student:{select:{id:true,name:true}},
  }});
  return target ? jsonFacts(target) : null;
}
function itemHash(item: z.output<typeof itemSchema>) {
  return canonicalSha256({itemId:item.itemId,summary:item.summary,payload:item.payload});
}
function hashBatch(batch: Pick<ApprovalBatch,"id"|"batchType"|"title"|"frozenBy"|"frozenAt">,items:FrozenApprovalItem[]) {
  return canonicalSha256({version:2,batchId:batch.id,batchType:batch.batchType,title:batch.title,
    frozenBy:batch.frozenBy,frozenAt:+batch.frozenAt,
    items:items.map(i=>({itemId:i.itemId,itemHash:i.itemHash}))});
}
export function verifyFrozen(batch:ApprovalBatch) {
  const items=z.array(frozenItemSchema).min(1).max(100).parse(JSON.parse(batch.frozenItemsJson));
  if(items.length!==batch.itemCount || new Set(items.map(i=>i.itemId)).size!==items.length ||
      items.some(i=>itemHash(i)!==i.itemHash) || hashBatch(batch,items)!==batch.batchHash)
    throw new ServiceError("冻结批次缺少当前版本绑定或摘要校验失败，请重新冻结",409);
  return items;
}

export async function freezePersistedApprovalBatch(db:PrismaClient,rawInput:unknown,actor:ApprovalActor) {
  assertTeacher(actor,"冻结审批批次");
  const input=freezeBatchSchema.parse(rawInput);
  if(new Set(input.items.map(i=>i.itemId)).size!==input.items.length)
    throw new ServiceError("审批批次存在重复 itemId",400);
  if((input.batchType==="element_reset"||input.batchType==="scheduled_reset") && input.items.length!==1)
    throw new ServiceError("每个清算批次只能包含一个计划节点",400);
  return db.$transaction(async tx=>{
    const items:FrozenApprovalItem[]=[];
    for(const item of input.items) {
      let payload:Record<string,unknown>=item.payload;
      if(["teaching_decision","feedback_approval","intervention"].includes(input.batchType)){
        payload=await businessFacts(tx,input.batchType,item.payload);
        if(items.some(i=>canonicalSha256(i.payload)===canonicalSha256(payload)))throw new ServiceError("重复业务对象",400);
      } else if(input.batchType==="assessment_publish") {
        const request=assessmentRequest.parse(item.payload);
        payload={...request,reviewedFacts:await assessmentFacts(tx,request.assessmentId)};
      } else if(input.batchType==="credit_settlement") {
        const request=creditRequest.parse(item.payload);
        const facts=await commitmentFacts(tx,request.commitmentId);
        if(!facts) throw new ServiceError("承诺不存在",404);
        payload={...request,reviewedFacts:facts};
      } else if(input.batchType==="element_reset"||input.batchType==="scheduled_reset") {
        const {payload:live}=await prepareReset(tx,{
          schedule:item.payload.schedule,nodeId:item.payload.nodeId,balancePolicy:item.payload.balancePolicy,
        });
        if(canonicalSha256(live)!==canonicalSha256(item.payload))
          throw new ServiceError("请先读取服务端完整清算预览，禁止自报余额/名单/哈希",409);
        if(input.batchType==="scheduled_reset"){
          const a=live.schedule.preauthorization;
          if(live.schedule.mode!=="preauthorized_auto"||!a||live.schedule.nodes.some(n=>n.cutoffAt>a.validUntil))
            throw new ServiceError("自动计划需明确授权至末节点",409);
        }
        payload=live;
      }
      const frozen={itemId:item.itemId,summary:item.summary,payload};
      items.push({...frozen,itemHash:itemHash(frozen)});
    }
    const meta={id:randomUUID(),batchType:input.batchType,title:input.title,frozenBy:actor.actorId,frozenAt:new Date()};
    return tx.approvalBatch.create({data:{
      ...meta,batchHash:hashBatch(meta,items),frozenItemsJson:JSON.stringify(items),itemCount:items.length,
      status:"frozen",requiresHumanSend:input.batchType==="external_send",noSendOnly:input.batchType==="wcg_prefill",
      createdBy:actor.actorId,
    }});
  },{timeout:30000});
}

export async function decideApprovalBatch(db:PrismaClient,input:{
  batchId:string;decision:"approve"|"reject";expectedBatchHash:string;reason?:string;actor:ApprovalActor;
}) {
  assertTeacher(input.actor,input.decision==="approve"?"批准审批批次":"驳回审批批次");
  return db.$transaction(async tx=>{
    const batch=await tx.approvalBatch.findUnique({where:{id:input.batchId}});
    if(!batch) throw new ServiceError("审批批次不存在",404);
    if(batch.status!=="frozen" && !(batch.status==="approved" && input.decision==="reject"))
      throw new ServiceError("仅待审核批次可审批，未执行的已批准批次可撤回",409);
    if(batch.batchHash!==input.expectedBatchHash) throw new ServiceError("审批批次哈希不匹配",409);
    const now=new Date();
    if(input.decision==="approve") {
      const items=verifyFrozen(batch);
      if(batch.batchType==="element_reset"||batch.batchType==="scheduled_reset") {
        const p=items[0]!.payload;
        const {payload:live,preview}=await prepareReset(tx,{schedule:p.schedule,nodeId:p.nodeId,balancePolicy:p.balancePolicy});
        if(canonicalSha256(live)!==canonicalSha256(p))
          throw new ServiceError("清算事实已变化，请重新预览并冻结",409);
        if(live.schedule.mode==="manual_confirm" && +now<preview.cutoffAt)
          throw new ServiceError("手动清算必须在截止后确认",409);
        if(live.schedule.mode==="preauthorized_auto" &&
           (+now>preview.cutoffAt || +now>live.schedule.preauthorization!.validUntil))
          throw new ServiceError("预授权必须在节点截止及窗口到期前完成教师审批",409);
      }
    }
    return tx.approvalBatch.update({where:{id:batch.id,status:batch.status,batchHash:batch.batchHash},
      data:input.decision==="reject"?{status:"rejected",rejectedBy:input.actor.actorId,rejectedAt:now,
        rejectionReason:input.reason?.trim()||"教师驳回"}:{status:"approved",approvedBy:input.actor.actorId,approvedAt:now}});
  },{timeout:30000});
}

export interface BatchExecutionItemResult {
  itemId:string;
  status:"executed"|"invalidated"|"requires_human_send"|"prefill_ready_no_send";
  detail:string;
}

export async function executeApprovedBatch(db:PrismaClient,input:{
  batchId:string;expectedBatchHash:string;executionKey:string;actor:ApprovalActor;
}) {
  const execKey=input.executionKey.trim();
  if(!execKey || !input.actor.actorId.trim()) throw new ServiceError("执行审批批次必须提供执行主体及幂等键",400);
  return db.$transaction(async tx=>{
    const replay=await tx.approvalBatch.findUnique({where:{executionKey:execKey}});
    if(replay) {
      if(replay.id!==input.batchId || replay.batchHash!==input.expectedBatchHash)
        throw new ServiceError("executionKey 已绑定其他批次或版本",409);
      return {batch:replay,results:JSON.parse(replay.executionResultJson||"[]") as BatchExecutionItemResult[],idempotentReplay:true};
    }
    const batch=await tx.approvalBatch.findUnique({where:{id:input.batchId}});
    if(!batch) throw new ServiceError("审批批次不存在",404);
    if(batch.status!=="approved" || !batch.approvedBy || !batch.approvedAt)
      throw new ServiceError("审批批次尚未获教师批准，或已执行",403);
    if(batch.batchHash!==input.expectedBatchHash) throw new ServiceError("执行请求 batchHash 不一致",409);
    if(batch.batchType==="scheduled_reset")throw new ServiceError("周期计划仅按已授权的到期节点调度",409);
    const items=verifyFrozen(batch);
    const results:BatchExecutionItemResult[]=[];
    const teacher:ApprovalActor={role:"teacher",actorId:batch.approvedBy};
    for(const item of items) {
      const p=item.payload;
      if(batch.batchType==="external_send") {
        results.push({itemId:item.itemId,status:"requires_human_send",detail:"外部消息仍需教师人工发送，未发送"});
      } else if(batch.batchType==="wcg_prefill") {
        results.push({itemId:item.itemId,status:"prefill_ready_no_send",detail:"仅预填候选，尚未调用 WCG，未发送"});
      } else if(batch.batchType==="element_reset") {
        // Any mismatch or failure aborts this complete transaction. Never fabricate success.
        const execution=await settleFrozenReset(tx,p,{id:batch.id,approvedBy:batch.approvedBy,approvedAt:batch.approvedAt});
        results.push({itemId:item.itemId,status:"executed",detail:`实际清算 ${execution.entries.length} 人 · ${execution.id}`});
      } else {
        try {
          if(["teaching_decision","feedback_approval","intervention"].includes(batch.batchType)){
            await executeBusiness(tx,batch.batchType,p,{batchId:batch.id,approvedAt:batch.approvedAt,approvedBy:batch.approvedBy});
          } else if(batch.batchType==="assessment_publish") {
            const req=assessmentRequest.parse({assessmentId:p.assessmentId,revokePrevious:p.revokePrevious,effectiveMultiplier:p.effectiveMultiplier,effectiveReason:p.effectiveReason});
            const live=await assessmentFacts(tx,req.assessmentId);
            if(!live || canonicalSha256(live)!==canonicalSha256(p.reviewedFacts))
              throw new ServiceError("评价目标或前序版本已变化",409);
            await approveAssessmentCandidate(tx,{...req,approvalRef:`batch:${batch.id}:${item.itemId}`,actor:teacher});
          } else if(batch.batchType==="credit_settlement") {
            const req=creditRequest.parse({commitmentId:p.commitmentId,deliveredAt:p.deliveredAt,deliveryEvidenceRef:p.deliveryEvidenceRef});
            const live=await commitmentFacts(tx,req.commitmentId);
            if(!live || canonicalSha256(live)!==canonicalSha256(p.reviewedFacts))
              throw new ServiceError("承诺事实或状态已变化",409);
            await confirmCommitmentDeliveryAndSettleCredit(tx,{...req,deliveredAt:new Date(req.deliveredAt),
              idempotencyKey:`batch:${batch.id}:${item.itemId}`,approvalBatchId:batch.id,actor:teacher});
          } else throw new ServiceError("未注册的执行动作",409);
          results.push({itemId:item.itemId,status:"executed",detail:"已执行冻结内容"});
        } catch(err) {
          // Expected domain failures occur before writes. Unexpected DB/runtime errors
          // abort the entire transaction, including earlier items; retry cannot double-write.
          if(!(err instanceof ServiceError)) throw err;
          results.push({itemId:item.itemId,status:"invalidated",detail:err.message});
        }
      }
    }
    const updated=await tx.approvalBatch.update({where:{id:batch.id,status:"approved",batchHash:batch.batchHash},data:{
      status:results.some(r=>r.status==="invalidated")?"partially_invalidated":"executed",
      executionKey:execKey,executedBy:input.actor.actorId,executedAt:new Date(),executionResultJson:JSON.stringify(results),
    }});
    return {batch:updated,results,idempotentReplay:false};
  },{timeout:30000});
}

export async function listApprovalBatches(db:PrismaClient,filter?:{status?:string;batchType?:string;limit?:number}) {
  return db.approvalBatch.findMany({where:{
    ...(filter?.status?{status:filter.status}:{}),...(filter?.batchType?{batchType:filter.batchType}:{}),
  },orderBy:{frozenAt:"desc"},take:filter?.limit??30});
}
