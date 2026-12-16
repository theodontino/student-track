import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ServiceError } from "@/services/service-error";
import { canonicalSha256 } from "./canonical-hash";

type DB = Prisma.TransactionClient;
const id = z.string().trim().min(1).max(200);
const common = { classId:id, semesterId:id, expectedRevision:z.int().nonnegative() };
const policy = z.strictObject({ ...common, kind:z.literal("policy"), goal:id, denominator:id,
  constraint:id, method:id, excluded:z.array(id).max(30), start:z.iso.date(), end:z.iso.date(),
  review:z.iso.date(), enabled:z.boolean() });
const trait = z.strictObject({ ...common, kind:z.literal("trait"), studentId:id, label:id,
  evidence:id, review:z.iso.date(), state:z.enum(["candidate","confirmed","withdrawn"]) });
const lesson = z.strictObject({ ...common, kind:z.literal("lesson"), sessionId:id, revision:z.int().positive() });
const decision = z.discriminatedUnion("kind",[policy,trait,lesson]);

export async function currentPolicy(db:DB,classId:string,date:string) {
  const row=await db.teachingDecision.findFirst({where:{kind:"policy",scopeKey:classId},orderBy:{revision:"desc"}});
  if(!row)return null;
  const p=policy.parse(JSON.parse(row.factsJson).request);
  return p.enabled && p.start<=date && p.end>=date ? {...p,revision:row.revision,batchId:row.batchId}:null;
}

export async function freezeDecision(db:DB,raw:unknown) {
  const request=decision.parse(raw);
  const {classId,semesterId,kind}=request;
  const klass=await db.class.findFirst({where:{id:classId,semesterId,deletedAt:null,semester:{deletedAt:null}},
    select:{name:true,code:true}});
  if(!klass)throw new ServiceError("班级或学期不可用",409);
  const scopeKey=kind==="trait"?JSON.stringify([request.studentId,request.label]):kind==="lesson"?request.sessionId:classId;
  const prior=await db.teachingDecision.findFirst({where:{scopeKey,kind},orderBy:{revision:"desc"}});
  if((prior?.revision??0)!==request.expectedRevision)throw new ServiceError("决策版本已变，请重新核对",409);
  let evidence:unknown=null;
  if(kind==="policy"){
    if(request.start>request.review||request.end<request.review)throw new ServiceError("复查日期须在政策有效期内",400);
  }else if(kind==="trait"){
    const student=await db.studentClassEnrollment.findFirst({where:{classId,semesterId,studentId:request.studentId,rosterStatus:"ACTIVE"},
      select:{student:{select:{name:true}}}});
    if(!student)throw new ServiceError("学生不在当前班级",409);
    const previous=prior?trait.parse(JSON.parse(prior.factsJson).request):null;
    if((!previous||previous.state==="withdrawn")!== (request.state==="candidate"))
      throw new ServiceError("需先登记候选，再确认、复查或撤回",409);
    evidence=student;
  }else{
    const session=await db.classSession.findFirst({where:{id:request.sessionId,classId,semesterId},select:{date:true,code:true}});
    const saved=await db.agentCheckpoint.findFirst({where:{jobId:"lesson:"+request.sessionId},orderBy:{revision:"desc"}});
    if(!session||saved?.revision!==request.revision)throw new ServiceError("教案或课次已变化",409);
    const plan=JSON.parse(saved.snapshot).lesson;
    if(!plan?.activities?.length||canonicalSha256(plan.teachingPolicy??null)!==canonicalSha256(await currentPolicy(db,classId,session.date)))
      throw new ServiceError("请按现行政策重新预演并保存教案",409);
    const {verifyPinnedLessonActivities}=await import("../lesson-plan-service");
    const check=await verifyPinnedLessonActivities(plan.activities,{...plan.brief,
      excludedKnowledgeTags:[...(plan.brief.excludedKnowledgeTags??[]),...(plan.teachingPolicy?.excluded??[])]},db);
    if(check.slotConflicts.length)throw new ServiceError("题目版本、政策限制或先备条件已变化，请重新预演",409);
    evidence={session,plan};
  }
  return {request,scopeKey,klass,evidence};
}

export async function enactDecision(db:DB,raw:Record<string,unknown>,auth:{batchId:string;approvedAt:Date;approvedBy:string}){
  const live=await freezeDecision(db,raw.request);
  if(canonicalSha256(live)!==canonicalSha256(raw))throw new ServiceError("审批依据已变更",409);
  return db.teachingDecision.create({data:{...auth,kind:live.request.kind,scopeKey:live.scopeKey,
    revision:live.request.expectedRevision+1,factsJson:JSON.stringify(live)}});
}
