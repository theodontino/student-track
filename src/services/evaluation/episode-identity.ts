import { z } from "zod";
import type { PrismaClient,Prisma } from "@/generated/prisma/client";
import { readEventAnchors } from "@/services/evidence/anchored-event";
import { canonicalSha256 } from "./canonical-hash";
import { evidenceTimeAtOrBefore } from "@/services/evidence/time";
import { ServiceError } from "@/services/service-error";
import type { FormalAssessmentActor,FormalAssessmentAccess } from "./formal-assessment-service";
type DB=PrismaClient|Prisma.TransactionClient;
const id=z.string().trim().min(1).max(200);
const sourceSchema=z.strictObject({kind:z.enum(["event","question_response","communication"]),id});
const memberSchema=z.strictObject({key:id,hash:z.string().regex(/^[a-f0-9]{64}$/)});
const ref=z.string().trim().min(1).max(500);
const session={select:{id:true,date:true,classId:true,semesterId:true,semester:{select:{deletedAt:true}},class:{select:{deletedAt:true}}}} as const;
export async function readIdentityFact(db:DB,source:z.output<typeof sourceSchema>,asOf:Date){
  const row=source.kind==="event"?await db.event.findUnique({where:{id:source.id},include:{session}}):
    source.kind==="communication"?await db.communication.findUnique({where:{id:source.id},include:{session}}):
    await db.studentQuestionResponse.findUnique({where:{id:source.id},include:{session}});
  if(!row||!row.session||!row.session.classId||row.session.semester.deletedAt||row.session.class?.deletedAt||
    row.createdAt>asOf||("updatedAt" in row&&row.updatedAt>asOf)||
    ("submissionStatus" in row&&(row.submissionStatus!=="submitted"||row.classId!==row.session.classId)))return null;
  const occurredAt="occurredAt" in row?row.occurredAt:row.session.date;
  if(!evidenceTimeAtOrBefore(occurredAt,asOf))return null;
  const anchors=source.kind==="event"&&"stepBridgeSessionId" in row?await readEventAnchors(db,row,asOf):null;
  if(anchors&&!anchors.valid)return null;
  return {key:source.kind+":"+source.id,hash:canonicalSha256(JSON.parse(JSON.stringify({row,anchors}))),
    studentId:row.studentId,sessionId:row.session.id,classId:row.session.classId,semesterId:row.session.semesterId,
    occurredAt,recordedAt:row.createdAt.toISOString(),label:source.kind==="event"&&"description" in row?row.description:
      "classification" in row?row.classification:"summary" in row?row.summary:"来源事实",
    source:source.kind};
}
function parseKey(key:string){const i=key.indexOf(":");return sourceSchema.parse({kind:key.slice(0,i),id:key.slice(i+1)});}
function assertTeacher(actor:FormalAssessmentActor){if(actor.role!=="teacher"||!actor.actorId.trim())throw new ServiceError("仅教师可确认行为归并或沟通评价",403);}
async function latestGroups(db:DB,studentId:string,asOf:Date){
  const rows=await db.evaluationEpisodeLink.findMany({where:{studentId,confirmedAt:{lte:asOf}},orderBy:{revision:"desc"}});
  const groups=new Map<string,typeof rows[number]>();
  for(const row of rows)if(!groups.has(row.groupKey))groups.set(row.groupKey,row);
  return [...groups.values()].filter(r=>r.status!=="revoked");
}
export async function previewIdentitySources(db:DB,studentId:string,access:FormalAssessmentAccess){
  if(!access.studentIds.includes(studentId))throw new ServiceError("学生超出授权",403);
  const where={studentId,session:{semesterId:access.semesterId,classId:{in:access.classIds},semester:{deletedAt:null},class:{deletedAt:null}}};
  const [events,responses,communications,groups]=await Promise.all([
    db.event.findMany({where,select:{id:true},orderBy:{createdAt:"desc"},take:100}),
    db.studentQuestionResponse.findMany({where:{...where,submissionStatus:"submitted"},select:{id:true},orderBy:{createdAt:"desc"},take:100}),
    db.communication.findMany({where,select:{id:true},orderBy:{createdAt:"desc"},take:100}),
    latestGroups(db,studentId,new Date()),
  ]);
  const now=new Date();
  const facts=(await Promise.all([...events.map(e=>({kind:"event" as const,id:e.id})),
    ...responses.map(e=>({kind:"question_response" as const,id:e.id})),...communications.map(e=>({kind:"communication" as const,id:e.id}))]
    .map(src=>readIdentityFact(db,src,now)))).filter(x=>x!==null);
  return {facts,groups:groups.map(g=>({...g,members:JSON.parse(g.membersJson)}))};
}
const linkSchema=z.strictObject({studentId:id,groupKey:id,expectedRevision:z.int().nonnegative(),status:z.enum(["confirmed","distinct","revoked"]),
  canonicalKey:id,members:z.array(memberSchema).min(2).max(20),evidenceRef:ref});
export async function confirmEpisodeIdentity(db:PrismaClient,raw:unknown,access:FormalAssessmentAccess,actor:FormalAssessmentActor){
  assertTeacher(actor);const p=linkSchema.parse(raw);
  if(!access.studentIds.includes(p.studentId))throw new ServiceError("学生超出授权",403);
  if(new Set(p.members.map(m=>m.key)).size!==p.members.length||!p.members.some(m=>m.key===p.canonicalKey))
    throw new ServiceError("归并来源重复或缺少首选证据",409);
  return db.$transaction(async tx=>{
    const prior=await tx.evaluationEpisodeLink.findFirst({where:{studentId:p.studentId,groupKey:p.groupKey},orderBy:{revision:"desc"}});
    if((prior?.revision??0)!==p.expectedRevision)throw new ServiceError("归并修订变化",409);
    if(p.status==="revoked"){
      if(!prior||prior.status==="revoked"||prior.canonicalKey!==p.canonicalKey||canonicalSha256(JSON.parse(prior.membersJson))!==canonicalSha256(p.members))
        throw new ServiceError("只能撤回确切的现行归并",409);
    }else{
      const now=new Date(),facts=await Promise.all(p.members.map(m=>readIdentityFact(tx,parseKey(m.key),now)));
      if(facts.some((f,i)=>!f||f.studentId!==p.studentId||f.semesterId!==access.semesterId||
        !access.classIds.includes(f.classId)||f.hash!==p.members[i]!.hash))throw new ServiceError("来源不匹配或证据已漂移",409);
      if(new Set(facts.map(f=>f!.sessionId)).size!==1)throw new ServiceError("跨课次行为身份需独立核对，不能合并为同次",409);
      const others=await latestGroups(tx,p.studentId,now);
      if(others.some(g=>g.groupKey!==p.groupKey&&z.array(memberSchema).parse(JSON.parse(g.membersJson)).some(m=>p.members.some(n=>n.key===m.key))))
        throw new ServiceError("来源已属于另一确认组，须先撤回或修订",409);
    }
    return tx.evaluationEpisodeLink.create({data:{studentId:p.studentId,groupKey:p.groupKey,revision:p.expectedRevision+1,status:p.status,
      canonicalKey:p.canonicalKey,membersJson:JSON.stringify(p.members),evidenceRef:p.evidenceRef,confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}
export async function resolveEpisodeIdentity(db:DB,studentId:string,asOf:Date){
  const groups=await latestGroups(db,studentId,asOf);
  const blocked=new Set<string>(),canonical=new Map<string,string>(),distinct=new Map<string,string>();
  for(const g of groups){
    const members=z.array(memberSchema).parse(JSON.parse(g.membersJson));
    const facts=await Promise.all(members.map(m=>readIdentityFact(db,parseKey(m.key),asOf)));
    if(g.invalidated||facts.some((f,i)=>!f||f.hash!==members[i]!.hash)){members.forEach(m=>blocked.add(m.key));continue;}
    if(g.status==="distinct"){members.forEach(m=>distinct.set(m.key,g.id));continue;}
    members.forEach(m=>canonical.set(m.key,g.canonicalKey));
  }
  return {blocked,canonical,distinct};
}
const communicationSchema=z.strictObject({studentId:id,communicationId:id,rulesId:id,expectedRevision:z.int().nonnegative(),
  expectedSourceHash:z.string().regex(/^[a-f0-9]{64}$/),grade:z.int().min(-5).max(5).nullable(),status:z.enum(["confirmed","revoked"]),evidenceRef:ref});
export async function confirmCommunicationAssessment(db:PrismaClient,raw:unknown,access:FormalAssessmentAccess,actor:FormalAssessmentActor){
  assertTeacher(actor);const p=communicationSchema.parse(raw);
  if(!access.studentIds.includes(p.studentId))throw new ServiceError("学生超出授权",403);
  return db.$transaction(async tx=>{
    const prior=await tx.communicationAssessment.findFirst({where:{communicationId:p.communicationId,rulesId:p.rulesId},orderBy:{revision:"desc"}});
    if((prior?.revision??0)!==p.expectedRevision)throw new ServiceError("沟通评价修订变化",409);
    const fact=await readIdentityFact(tx,{kind:"communication",id:p.communicationId},new Date());
    if(!fact||fact.studentId!==p.studentId||fact.semesterId!==access.semesterId||!access.classIds.includes(fact.classId)||fact.hash!==p.expectedSourceHash)
      throw new ServiceError("沟通证据缺少可信实际发生时间、范围不符或已变化",409);
    if(!await tx.scoringRuleVersion.findUnique({where:{id:p.rulesId}}))throw new ServiceError("评分规则不存在",404);
    if(p.status==="revoked"&&(!prior||prior.status!=="confirmed"))throw new ServiceError("仅当前已确认评价可撤回",409);
    return tx.communicationAssessment.create({data:{studentId:p.studentId,communicationId:p.communicationId,rulesId:p.rulesId,
      revision:p.expectedRevision+1,status:p.status,grade:p.status==="revoked"?null:p.grade,sourceHash:fact.hash,
      evidenceRef:p.evidenceRef,confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}
export async function readCommunicationAssessments(db:DB,studentId:string,rulesId:string,asOf:Date){
  const rows=await db.communicationAssessment.findMany({where:{studentId,rulesId,confirmedAt:{lte:asOf}},orderBy:{revision:"desc"}});
  const latest=new Map<string,typeof rows[number]>();for(const row of rows)if(!latest.has(row.communicationId))latest.set(row.communicationId,row);
  const result=[];
  for(const row of latest.values()){
    if(row.invalidated||row.status!=="confirmed"||row.grade===null)continue;
    const fact=await readIdentityFact(db,{kind:"communication",id:row.communicationId},asOf);
    if(!fact||fact.hash!==row.sourceHash)continue;
    result.push({row,fact});
  }
  return result;
}

export type EpisodeCandidate={key:string;source:string;sessionId?:string|null;anchor?:string|null};
/** A teacher-confirmed group may select one authoritative source or assert
 * distinct behaviors. No fuzzy text similarity can establish equivalence. */
export function filterEpisodeCandidates<T extends EpisodeCandidate>(items:T[],identity:Awaited<ReturnType<typeof resolveEpisodeIdentity>>){
  const uncertain=new Set<string>(),suppressed=new Set<string>();
  const candidates=items.filter(item=>{
    if(identity.blocked.has(item.key)){uncertain.add(item.key);return false;}
    const canonical=identity.canonical.get(item.key);
    if(canonical&&canonical!==item.key){
      if(!items.some(other=>other.key===canonical))uncertain.add(item.key);
      else suppressed.add(item.key);
      return false;
    }
    return true;
  });
  const groups=new Map<string,T[]>();
  for(const item of candidates)if(item.sessionId){const group=groups.get(item.sessionId)??[];group.push(item);groups.set(item.sessionId,group);}
  for(const group of groups.values())for(let i=0;i<group.length;i++)for(let j=i+1;j<group.length;j++){
    const a=group[i]!,b=group[j]!;
    if(a.key===b.key||a.source===b.source&&(!a.anchor||a.anchor!==b.anchor))continue;
    const distinct=identity.distinct.get(a.key);
    if(distinct&&distinct===identity.distinct.get(b.key))continue;
    uncertain.add(a.key);uncertain.add(b.key);
  }
  return {items:candidates.filter(item=>!uncertain.has(item.key)),uncertain:[...uncertain].sort(),suppressed:[...suppressed].sort()};
}
