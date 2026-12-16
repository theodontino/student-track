import { inTransaction } from "./transaction";
import { z } from "zod";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";
import type { PrismaClient, Prisma, RenewalRecord, TeachingWorkRecord } from "@/generated/prisma/client";
import { canonicalSha256 } from "./canonical-hash";
import { validEvidenceDay } from "@/services/evidence/time";
import { ServiceError } from "@/services/service-error";
import { queryEffectiveStudentDimensions } from "./formal-assessment-service";
import { queryStudentCreditSummary } from "./formal-ledger-service";

const id=z.string().trim().min(1).max(200);
const note=z.string().trim().min(1).max(4000);
const ref=z.string().trim().min(1).max(500);
const day=z.string().refine(validEvidenceDay,"日期无效");
const instant=z.iso.datetime({offset:true});
const revision=z.int().nonnegative();
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const intent=z.enum(["unknown","considering","intends_to_renew","does_not_intend"]);
const payment=z.enum(["unknown","not_paid","confirmed_paid","refunded"]);
type DB=PrismaClient|Prisma.TransactionClient;
export type WorkActor={role:"teacher"|"agent";actorId:string};
const teacher=(actor:WorkActor)=>{if(actor.role!=="teacher"||!actor.actorId.trim())throw new ServiceError("仅教师本人可确认正式业务",403);};
async function scope(db:DB,semesterId:string,classIds:string[]) {
  const classes=await db.class.findMany({where:{semesterId,id:{in:classIds},deletedAt:null,semester:{deletedAt:null}},
    select:{id:true,name:true,code:true},orderBy:{id:"asc"}});
  if(classes.length!==classIds.length)throw new ServiceError("班级或学期不可用，或范围重复",409);
  return classes;
}
async function studentScope(db:DB,semesterId:string,studentId:string,classId?:string) {
  const row=await db.studentClassEnrollment.findFirst({where:{semesterId,studentId,...(classId?{classId}:{}),
    semester:{deletedAt:null},class:{deletedAt:null}},select:{studentId:true,classId:true,rosterStatus:true}});
  if(!row)throw new ServiceError("学生不在指定可用学期/班级范围",403);
  return row;
}
const renewalScope=z.strictObject({semesterId:id,classIds:z.array(id).min(1).max(100)});
export async function previewRenewalCycle(db:DB,raw:unknown) {
  const p=renewalScope.parse(raw);
  const classIds=[...p.classIds].sort();
  await scope(db,p.semesterId,classIds);
  const rows=await db.studentClassEnrollment.findMany({where:{semesterId:p.semesterId,classId:{in:classIds},rosterStatus:"ACTIVE"},
    select:{studentId:true,classId:true,statusEffectiveAt:true,student:{select:{name:true}},class:{select:{name:true,code:true}}},
    orderBy:{studentId:"asc"}});
  const roster=rows.map(r=>({studentId:r.studentId,classId:r.classId,studentName:r.student.name,
    className:r.class.name??r.class.code,statusEffectiveAt:r.statusEffectiveAt.toISOString()}));
  return {semesterId:p.semesterId,classIds,roster,rosterFingerprint:canonicalSha256({semesterId:p.semesterId,classIds,roster})};
}
const createCycleSchema=renewalScope.extend({requestKey:id,name:id,startsOn:day,endsOn:day,targetCount:z.int().nonnegative(),
  rosterFingerprint:hash}).refine(p=>p.startsOn<=p.endsOn,"续班周期无效");
export async function createRenewalCycle(db:PrismaClient,raw:unknown,actor:WorkActor) {
  teacher(actor);
  const p=createCycleSchema.parse(raw);
  const requestHash=canonicalSha256({...p,classIds:[...p.classIds].sort()});
  return db.$transaction(async tx=>{
    const replay=await tx.renewalCycle.findUnique({where:{requestKey:p.requestKey}});
    if(replay){if(replay.requestHash!==requestHash)throw new ServiceError("续班请求键已绑定其他内容",409);return replay;}
    const preview=await previewRenewalCycle(tx,{semesterId:p.semesterId,classIds:p.classIds});
    if(preview.rosterFingerprint!==p.rosterFingerprint)throw new ServiceError("在籍名单变化，请重新核对冻结范围",409);
    if(!preview.roster.length||p.targetCount>preview.roster.length)throw new ServiceError("目标人数必须在已核对名单范围内",400);
    // Overlapping cycles in the same semester/time range would double-count a cohort.
    const overlaps=await tx.renewalCycle.findMany({where:{semesterId:p.semesterId,startsOn:{lte:p.endsOn},endsOn:{gte:p.startsOn}}});
    if(overlaps.some(c=>(JSON.parse(c.scopeJson) as string[]).some(id=>preview.classIds.includes(id))))
      throw new ServiceError("同一班级在重叠时间内已有续班周期",409);
    const conflicting=overlaps.length?latestByCycleAndStudent(await tx.renewalRecord.findMany({
      where:{cycleId:{in:overlaps.map(c=>c.id)},studentId:{in:preview.roster.map(r=>r.studentId)}},
    })): [];
    if(conflicting.some(r=>r.included))throw new ServiceError("在籍学生已被重叠周期纳入，须先核对旧周期范围",409);
    const now=new Date();
    return tx.renewalCycle.create({data:{requestKey:p.requestKey,requestHash,semesterId:p.semesterId,name:p.name,
      startsOn:p.startsOn,endsOn:p.endsOn,targetCount:p.targetCount,scopeJson:JSON.stringify(preview.classIds),
      rosterFingerprint:preview.rosterFingerprint,confirmedBy:actor.actorId,confirmedAt:now,
      records:{create:preview.roster.map(r=>({studentId:r.studentId,classId:r.classId,revision:1,included:true,
        intent:"unknown",paymentStatus:"unknown",changeReason:"初始教师核对名单",confirmedBy:actor.actorId,confirmedAt:now}))}}});
  },{timeout:30000});
}
const updateRenewalSchema=z.strictObject({cycleId:id,studentId:id,expectedRevision:revision,
  included:z.boolean().optional(),intent:intent.optional(),paymentStatus:payment.optional(),
  intentRef:ref.nullable().optional(),paymentRef:ref.nullable().optional(),changeReason:note});
export async function reviseRenewalRecord(db:PrismaClient,raw:unknown,actor:WorkActor) {
  teacher(actor);const p=updateRenewalSchema.parse(raw);
  return db.$transaction(async tx=>{
    const cycle=await tx.renewalCycle.findUnique({where:{id:p.cycleId}});
    if(!cycle)throw new ServiceError("续班周期不存在",404);
    const classIds=z.array(id).parse(JSON.parse(cycle.scopeJson));
    // Archived cycles remain readable in audit; no writes through unavailable scopes.
    await scope(tx,cycle.semesterId,classIds);
    const previous=await tx.renewalRecord.findFirst({where:{cycleId:cycle.id,studentId:p.studentId},orderBy:{revision:"desc"}});
    if((previous?.revision??0)!==p.expectedRevision)throw new ServiceError("续班记录修订变化，请重新读取",409);
    let classId=previous?.classId;
    if(!previous) {
      const enrolled=await studentScope(tx,cycle.semesterId,p.studentId);
      if(enrolled.rosterStatus!=="ACTIVE"||!classIds.includes(enrolled.classId)||p.included!==true)
        throw new ServiceError("新增范围成员须为当前周期班级在籍学生并明确纳入",409);
      classId=enrolled.classId;
    }
    const next={included:p.included??previous?.included??true,intent:p.intent??previous?.intent??"unknown",
      paymentStatus:p.paymentStatus??previous?.paymentStatus??"unknown",
      intentRef:p.intentRef===undefined?previous?.intentRef??null:p.intentRef,
      paymentRef:p.paymentRef===undefined?previous?.paymentRef??null:p.paymentRef};
    if(p.intent!==undefined&&p.intent!==(previous?.intent??"unknown")&&p.intent!=="unknown"&&!p.intentRef)
      throw new ServiceError("改变续班意愿须提供本次确认依据",400);
    if(p.paymentStatus!==undefined&&p.paymentStatus!==(previous?.paymentStatus??"unknown")&&p.paymentStatus!=="unknown"&&!p.paymentRef)
      throw new ServiceError("付款状态变化须提供本次核实依据",400);
    if(next.intent==="unknown")next.intentRef=null;
    if(next.paymentStatus==="unknown")next.paymentRef=null;
    if(next.intent!=="unknown"&&!next.intentRef||next.paymentStatus!=="unknown"&&!next.paymentRef)
      throw new ServiceError("非未知事实必须保留确认依据",400);
    if(!next.included&&(next.paymentStatus==="confirmed_paid"||previous?.paymentStatus==="confirmed_paid"))throw new ServiceError("已确认成交者不得直接移出分母，须先核对付款事实",409);
    if(next.included&&!previous?.included) {
      const overlaps=await tx.renewalRecord.findMany({where:{studentId:p.studentId,cycleId:{not:cycle.id},
        cycle:{semesterId:cycle.semesterId,startsOn:{lte:cycle.endsOn},endsOn:{gte:cycle.startsOn}}}});
      if(latestByCycleAndStudent(overlaps).some(r=>r.included))
        throw new ServiceError("该学生已被另一个重叠周期纳入",409);
    }
    return tx.renewalRecord.create({data:{cycleId:cycle.id,studentId:p.studentId,classId:classId!,revision:p.expectedRevision+1,
      ...next,changeReason:p.changeReason,confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}
function latestByCycleAndStudent<T extends Pick<RenewalRecord,"cycleId"|"studentId"|"revision">>(rows:T[]) {
  const latest=new Map<string,T>();
  for(const r of rows){const key=JSON.stringify([r.cycleId,r.studentId]);if(!latest.has(key)||latest.get(key)!.revision<r.revision)latest.set(key,r);}
  return [...latest.values()];
}
export async function reviseRenewalTarget(db:PrismaClient,raw:unknown,actor:WorkActor) {
  teacher(actor);
  const p=z.strictObject({cycleId:id,expectedRevision:revision,targetCount:z.int().nonnegative(),reason:note}).parse(raw);
  return db.$transaction(async tx=>{
    const cycle=await tx.renewalCycle.findUnique({where:{id:p.cycleId}});
    if(!cycle)throw new ServiceError("续班周期不存在",404);
    await scope(tx,cycle.semesterId,z.array(id).parse(JSON.parse(cycle.scopeJson)));
    const previous=await tx.renewalTargetRevision.findFirst({where:{cycleId:cycle.id},orderBy:{revision:"desc"}});
    if((previous?.revision??0)!==p.expectedRevision)throw new ServiceError("目标修订已变化",409);
    const rows=latestRenewals(await tx.renewalRecord.findMany({where:{cycleId:cycle.id}}));
    if(p.targetCount>rows.filter(r=>r.included).length)throw new ServiceError("目标超过当前冻结范围",400);
    return tx.renewalTargetRevision.create({data:{cycleId:cycle.id,revision:p.expectedRevision+1,targetCount:p.targetCount,
      reason:p.reason,confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}
export function latestRenewals<T extends Pick<RenewalRecord,"studentId"|"revision">>(rows:T[]) {
  const latest=new Map<string,T>();
  for(const r of rows)if(!latest.has(r.studentId)||latest.get(r.studentId)!.revision<r.revision)latest.set(r.studentId,r);
  return [...latest.values()];
}
export function renewalTotals(rows:Array<Pick<RenewalRecord,"included"|"paymentStatus"|"intent">>) {
  const members=rows.filter(r=>r.included),paid=members.filter(r=>r.paymentStatus==="confirmed_paid").length;
  return {eligible:members.length,paid,rate:members.length?paid/members.length:null,
    considering:members.filter(r=>r.intent==="considering").length,intends:members.filter(r=>r.intent==="intends_to_renew").length,
    noIntent:members.filter(r=>r.intent==="does_not_intend").length,unknownIntent:members.filter(r=>r.intent==="unknown").length,
    unknownPayment:members.filter(r=>r.paymentStatus==="unknown").length};
}
export async function readRenewalCycles(db:DB,semesterId:string,classId:string) {
  await scope(db,semesterId,[classId]);
  const cycles=await db.renewalCycle.findMany({where:{semesterId},orderBy:{confirmedAt:"desc"},include:{
    records:{include:{student:{select:{name:true}}},orderBy:{revision:"desc"}},
    targetRevisions:{orderBy:{revision:"desc"}},
  }});
  return cycles.filter(c=>(JSON.parse(c.scopeJson) as string[]).includes(classId)).map(c=>{
    const {records,...meta}=c;
    const current=latestRenewals(records);
    const totals=renewalTotals(current);
    const classRows=current.filter(r=>r.classId===classId);
    const targetCount=c.targetRevisions[0]?.targetCount??c.targetCount;
    return {...meta,targetCount,initialTargetCount:c.targetCount,targetRevision:c.targetRevisions[0]?.revision??0,
      totals,remainingTarget:Math.max(0,targetCount-totals.paid),classTotals:renewalTotals(classRows),
      rows:classRows,history:records.filter(r=>r.classId===classId)};
  });
}

const workKind=z.enum(["independent_teaching","intervention"]);
const workStatus=z.enum(["candidate","planned","in_progress","awaiting_review","closed","cancelled"]);
const workSchema=z.strictObject({workKey:id,expectedRevision:revision,semesterId:id,studentId:id,
  kind:workKind,status:workStatus,title:id,plan:note,dueAt:instant.nullable().default(null),
  actualStart:instant.nullable().default(null),actualEnd:instant.nullable().default(null),
  executionRef:ref.nullable().default(null),reviewRef:ref.nullable().default(null),outcome:note.nullable().default(null),changeReason:note});
const transition:Record<string,string[]>={candidate:["planned","cancelled"],planned:["planned","in_progress","cancelled"],
  in_progress:["in_progress","awaiting_review","cancelled"],awaiting_review:["awaiting_review","closed","cancelled"],
  closed:["closed","cancelled"],cancelled:[]};
export async function reviseTeachingWork(db:DB,raw:unknown,actor:WorkActor) {
  const p=workSchema.parse(raw);
  if(!actor.actorId.trim())throw new ServiceError("缺少操作主体",403);
  if(actor.role==="agent"&&(p.kind!=="intervention"||p.status!=="candidate"||p.expectedRevision!==0))
    throw new ServiceError("Agent 只能提出未执行的独立干预候选",403);
  if(actor.role==="teacher"&&p.status==="candidate")throw new ServiceError("教师须明确确认计划或实际记录",400);
  const now=new Date();
  const start=p.actualStart?new Date(p.actualStart):null,end=p.actualEnd?new Date(p.actualEnd):null;
  if(start&&start>now||end&&(!start||end<start||end>now))throw new ServiceError("实际执行时间无效",400);
  if(p.kind==="independent_teaching"&&p.status!=="closed"&&p.status!=="cancelled")
    throw new ServiceError("独立辅导只登记真实已发生事实或撤回",400);
  if(["candidate","planned"].includes(p.status)&&(start||end||p.executionRef||p.reviewRef||p.outcome))
    throw new ServiceError("候选及计划不能填写已执行事实",400);
  if(p.status==="in_progress"&&(!start||end||p.reviewRef||p.outcome))
    throw new ServiceError("开始落实须登记实际开始，尚不能填写完成或效果",400);
  if(["awaiting_review","closed"].includes(p.status)&&(!start||!end||!p.executionRef))
    throw new ServiceError("完成落实须有实际起止时间与证据",400);
  if(p.status==="awaiting_review"&&(p.reviewRef||p.outcome))throw new ServiceError("待评估阶段不得伪造已评估结果",400);
  if(p.status==="closed"&&p.kind==="intervention"&&(!p.reviewRef||!p.outcome))
    throw new ServiceError("干预结案须单独确认效果评估依据和结论",400);
  return inTransaction(db,async tx=>{
    await studentScope(tx,p.semesterId,p.studentId);
    const prior=await tx.teachingWorkRecord.findFirst({where:{workKey:p.workKey},orderBy:{revision:"desc"}});
    if(prior&&(prior.semesterId!==p.semesterId||prior.studentId!==p.studentId||prior.kind!==p.kind))
      throw new ServiceError("记录标识已绑定其他学生或业务类型",409);
    if(actor.role==="agent"&&prior?.revision===1&&prior.status==="candidate"&&prior.actorKind==="agent"&&prior.title===p.title&&
      prior.plan===p.plan&&(prior.dueAt?.toISOString()??null)===(p.dueAt?new Date(p.dueAt).toISOString():null))return prior;
    if((prior?.revision??0)!==p.expectedRevision)throw new ServiceError("教学记录修订变化，请刷新",409);
    if(prior&&!transition[prior.status]?.includes(p.status))throw new ServiceError("教学落实状态转换不合法",409);
    if(!prior&&!(p.kind==="independent_teaching"&&p.status==="closed"||p.kind==="intervention"&&["candidate","planned"].includes(p.status)))
      throw new ServiceError("新干预须先有候选或教师确认计划",409);
    const {expectedRevision,...data}=p;
    if(p.status==="cancelled"&&prior&&((prior.actualStart?.toISOString()??null)!==p.actualStart||
        (prior.actualEnd?.toISOString()??null)!==p.actualEnd||prior.executionRef!==p.executionRef||
        prior.reviewRef!==p.reviewRef||prior.outcome!==p.outcome))
      throw new ServiceError("撤回须保留原落实事实，修改事实应另行确认",409);
    return tx.teachingWorkRecord.create({data:{...data,revision:expectedRevision+1,actualStart:start,actualEnd:end,
      dueAt:p.dueAt?new Date(p.dueAt):null,recordedAt:now,actorKind:actor.role,actorId:actor.actorId}});
  });
}
export async function listTeachingWork(db:DB,semesterId:string,studentId:string,classId?:string) {
  await studentScope(db,semesterId,studentId,classId);
  const history=await db.teachingWorkRecord.findMany({where:{semesterId,studentId},orderBy:[{recordedAt:"desc"},{revision:"desc"}]});
  const latest=new Map<string,TeachingWorkRecord>();
  for(const r of history)if(!latest.has(r.workKey)||latest.get(r.workKey)!.revision<r.revision)latest.set(r.workKey,r);
  const communications=await db.communication.findMany({where:{studentId,session:{semesterId,semester:{deletedAt:null},
    OR:[{classId:null},{class:{deletedAt:null}}]}},select:{id:true,target:true,summary:true,occurredAt:true,
    session:{select:{id:true,date:true,code:true}}},orderBy:[{occurredAt:"desc"},{createdAt:"desc"}],take:30});
  return {current:[...latest.values()],history,communications};
}

export async function readClassBusinessOverview(db:PrismaClient,semesterId:string,classId:string) {
  const [klass]=await scope(db,semesterId,[classId]);
  const asOf=Date.now();
  const roster=await db.studentClassEnrollment.findMany({where:{semesterId,classId,rosterStatus:"ACTIVE"},
    select:{studentId:true,student:{select:{name:true}}},orderBy:{studentId:"asc"}});
  const activeRule=await db.scoringRuleActivation.findUnique({where:{scopeKey:"global"},select:{rulesId:true,activatedAt:true,rules:{select:{version:true}}}});
  const students:Array<{studentId:string;name:string;dimensions:DimensionEntry[];credit:number|null;overdueDebt:number|null}>=[];
  // A single as-of and rule version across the whole cohort; bound concurrency.
  for(let i=0;i<roster.length;i+=8){
    const rows=await Promise.all(roster.slice(i,i+8).map(async r=>{
      const dims=activeRule&&+activeRule.activatedAt<=asOf?await queryEffectiveStudentDimensions(db,{studentId:r.studentId,rulesId:activeRule.rulesId,asOfMs:asOf}):null;
      const credit=await queryStudentCreditSummary(db,{studentId:r.studentId,asOf:new Date(asOf)});
      return {studentId:r.studentId,name:r.student.name,dimensions:dims?.dimensions??[],credit:credit.current,
        overdueDebt:credit.overdueDebt};
    }));
    students.push(...rows);
  }
  const dimensions=(["initiative","ability","compliance","external","internal","relationship"] as const).map(key=>{
    const values=students.flatMap(s=>s.dimensions.filter(d=>d.key===key&&d.status==="published"&&d.score!==null).map(d=>d.score!)).sort((a,b)=>a-b);
    const quantile=(p:number)=>{if(!values.length)return null;const pos=(values.length-1)*p,lo=Math.floor(pos),hi=Math.ceil(pos);return values[lo]!+(values[hi]!-values[lo]!)*(pos-lo);};
    return {key,eligible:roster.length,covered:values.length,mean:values.length?values.reduce((a,b)=>a+b,0)/values.length:null,
      median:quantile(.5),q1:quantile(.25),q3:quantile(.75),distribution:[0,20,40,60,80].map(lo=>({lo,count:values.filter(v=>v>=lo&&v<lo+20).length}))};
  });
  const sessions=await db.classSession.findMany({where:{semesterId,classId},select:{id:true,code:true,date:true,type:true,displayLabel:true,
    _count:{select:{events:true,questionResponses:true,recordings:true}}},orderBy:[{date:"desc"},{id:"desc"}],take:30});
  return {klass,asOf,ruleVersion:activeRule?.rules.version??null,rosterCount:roster.length,students,dimensions,sessions};
}
