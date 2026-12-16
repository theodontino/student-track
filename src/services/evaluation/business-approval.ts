import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-errors";
import { approveFeedbackInTransaction } from "@/services/feedback-plan/review";
import { ServiceError } from "@/services/service-error";
import { canonicalSha256 } from "./canonical-hash";
import { reviseTeachingWork } from "./business-workflows";
import { freezeDecision, enactDecision } from "./teaching-decisions";

type Tx=Prisma.TransactionClient;
const id=z.string().trim().min(1);
export async function businessFacts(tx:Tx,kind:string,raw:unknown){
  if(kind==="teaching_decision")return freezeDecision(tx,raw);
  if(kind==="intervention"){
    const request=z.strictObject({workKey:id,revision:z.int().positive()}).parse(raw);
    const prior=await tx.teachingWorkRecord.findFirst({where:{workKey:request.workKey},orderBy:{revision:"desc"}});
    if(!prior||prior.revision!==request.revision||prior.status!=="candidate"||prior.kind!=="intervention")
      throw new ServiceError("干预候选已变化",409);
    const member=await tx.studentClassEnrollment.findFirst({where:{studentId:prior.studentId,semesterId:prior.semesterId,
      rosterStatus:"ACTIVE",class:{deletedAt:null},semester:{deletedAt:null}},select:{classId:true,student:{select:{name:true}}}});
    if(!member)throw new ServiceError("干预对象不在有效范围",409);
    return {request,member,studentId:prior.studentId,semesterId:prior.semesterId,title:prior.title,plan:prior.plan,dueAt:prior.dueAt?.toISOString()??null};
  }
  const request=z.strictObject({itemId:id,hash:id,revision:z.int().positive()}).parse(raw);
  const item=await tx.feedbackPlanItem.findUnique({where:{id:request.itemId},include:{
    student:{select:{name:true}},plan:{select:{id:true,semesterId:true,classId:true,archivedAt:true,planRevision:true,inputFingerprint:true}},
    tasks:{orderBy:{id:"asc"}}}});
  if(!item||item.status!=="needs_review"||item.plan.archivedAt||item.finalTextHash!==request.hash||
     item.itemRevision!==request.revision||!item.studentId||!item.finalText)
    throw new ServiceError("反馈正文、对象或状态已变化",409);
  const classId=item.classId??item.plan.classId;
  if(!classId||!await tx.studentClassEnrollment.count({where:{classId,semesterId:item.plan.semesterId,
    studentId:item.studentId,rosterStatus:"ACTIVE",class:{deletedAt:null},semester:{deletedAt:null}}}))
    throw new ServiceError("反馈对象已不在该班级",409);
  return {request,studentId:item.studentId,student:item.student?.name??null,classId,sessionId:item.sessionId,
    plan:item.plan,text:item.finalText,recipient:"学生家庭 · 仅内部审批，实际收件人须另核对",
    fingerprint:canonicalSha256(JSON.parse(JSON.stringify(item)))};
}

export async function executeBusiness(tx:Tx,kind:string,p:Record<string,unknown>,
  auth:{batchId:string;approvedAt:Date;approvedBy:string}){
  if(kind==="teaching_decision")return enactDecision(tx,p,auth);
  const live=await businessFacts(tx,kind,p.request);
  if(canonicalSha256(live)!==canonicalSha256(p))throw new ServiceError("内容或对象已变化，请重新审批",409);
  if("member" in live && "workKey" in live.request){
    return reviseTeachingWork(tx,{workKey:live.request.workKey,expectedRevision:live.request.revision,
      semesterId:live.semesterId,studentId:live.studentId,kind:"intervention",status:"planned",title:live.title,
      plan:live.plan,dueAt:live.dueAt,changeReason:"审批批次 "+auth.batchId},{role:"teacher",actorId:auth.approvedBy});
  }
  if(!("fingerprint" in live) || typeof live.plan==="string" || !("itemId" in live.request))throw new ServiceError("动作无效",400);
  try{
    return await approveFeedbackInTransaction(tx,{planId:live.plan.id,itemIds:[live.request.itemId],
      expectedHashes:{[live.request.itemId]:live.request.hash}});
  }catch(error){
    if(error instanceof ApiError && error.status<500)throw new ServiceError("反馈未通过当前审核规则，请回到计划复查",409);
    throw error;
  }
}
