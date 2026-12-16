import { z } from "zod";
import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";
import { validEvidenceDay, evidenceTimeAtOrBefore } from "@/services/evidence/time";
import { ServiceError } from "@/services/service-error";
import { canonicalSha256 } from "./canonical-hash";
import { replay } from "./replay";
import { readIdentityFact } from "./episode-identity";
import { rulesSchema } from "@/config/evaluation";

const id = z.string().trim().min(1).max(200);
const day = z.string().refine(validEvidenceDay, "日期无效");
const evidenceRef = z.string().trim().min(1).max(500);
const revision = z.int().nonnegative();
const levelDimension = z.enum(["ability","relationship"]);
const teacher = (actor:{role:string;actorId:string}) => {
  if(actor.role!=="teacher" || !actor.actorId.trim()) throw new ServiceError("仅教师可确认评价事实",403);
};
type Actor = {role:"teacher"|"agent";actorId:string};
type Access = {studentIds:string[];classIds:string[];semesterId:string};
type Database = PrismaClient | Prisma.TransactionClient;
type Rules = z.output<typeof rulesSchema>;

async function assertStudent(db:Database,studentId:string,access:Access,classId?:string) {
  if(!access.studentIds.includes(studentId) || (classId && !access.classIds.includes(classId)))
    throw new ServiceError("学生或班级超出授权范围",403);
  const enrollment=await db.studentClassEnrollment.findFirst({where:{
    studentId,semesterId:access.semesterId,classId:{in:classId?[classId]:access.classIds},
    semester:{deletedAt:null},class:{deletedAt:null},
  },select:{id:true}});
  if(!enrollment) throw new ServiceError("学生缺少当前授权学期班级记录",403);
}

const identitySchema=z.strictObject({
  studentId:id,schoolName:id,region:id,grade:id,administrativeClass:id,
  effectiveFrom:day,effectiveThrough:day,evidenceRef,
}).refine(p=>p.effectiveFrom<=p.effectiveThrough,"校内身份有效期无效");

export async function confirmSchoolIdentity(db:PrismaClient,raw:unknown,access:Access,actor:Actor) {
  teacher(actor);
  const input=identitySchema.parse(raw);
  return db.$transaction(async tx=>{
    await assertStudent(tx,input.studentId,access);
    const school=await tx.school.upsert({
      where:{region_name:{region:input.region,name:input.schoolName}},
      update:{},create:{region:input.region,name:input.schoolName},
    });
    const overlap=await tx.studentSchoolIdentity.findFirst({where:{
      studentId:input.studentId,effectiveFrom:{lte:input.effectiveThrough},effectiveThrough:{gte:input.effectiveFrom},
    }});
    if(overlap) {
      if(overlap.schoolId===school.id && overlap.grade===input.grade &&
         overlap.administrativeClass===input.administrativeClass &&
         overlap.effectiveFrom===input.effectiveFrom && overlap.effectiveThrough===input.effectiveThrough &&
         overlap.evidenceRef===input.evidenceRef) return overlap;
      throw new ServiceError("校内身份有效期重叠，不能混用不同学校或年级",409);
    }
    return tx.studentSchoolIdentity.create({data:{
      studentId:input.studentId,schoolId:school.id,grade:input.grade,administrativeClass:input.administrativeClass,
      effectiveFrom:input.effectiveFrom,effectiveThrough:input.effectiveThrough,
      evidenceRef:input.evidenceRef,confirmedBy:actor.actorId,confirmedAt:new Date(),
    }});
  });
}

const score=z.number().finite().nonnegative().nullable().default(null);
const examSchema=z.strictObject({
  studentId:id,identityId:id,examKey:id,expectedRevision:revision,
  examDate:day,examType:id,subject:id,evidenceRef,
  cohortScope:z.enum(["school_grade","administrative_class","documented_external_cohort"]).nullable().default(null),
  cohortKey:id.nullable().default(null),rankConvention:id.nullable().default(null),
  rank:z.int().positive().nullable().default(null),participantCount:z.int().min(2).nullable().default(null),
  rawScore:score,rawMaxScore:score,assignedScore:score,assignedMaxScore:score,
}).superRefine((p,ctx)=>{
  const rankFields=[p.rank,p.participantCount,p.cohortScope,p.cohortKey,p.rankConvention];
  if(rankFields.some(v=>v!==null) && (rankFields.some(v=>v===null)||p.rank!>p.participantCount!))
    ctx.addIssue({code:"custom",message:"排名须同时提供合法名次、参考人数、可比范围及原始名次口径"});
  for(const [value,max] of [[p.rawScore,p.rawMaxScore],[p.assignedScore,p.assignedMaxScore]])
    if((value===null)!==(max===null) || (max!==null&&(max<=0||value!>max)))
      ctx.addIssue({code:"custom",message:"成绩与满分须成对且合法"});
  if(p.rank===null && p.rawScore===null && p.assignedScore===null)
    ctx.addIssue({code:"custom",message:"至少需要一项真实考试事实"});
});

export async function confirmSchoolExam(db:PrismaClient,raw:unknown,access:Access,actor:Actor) {
  teacher(actor);
  const {expectedRevision,...input}=examSchema.parse(raw);
  if(!evidenceTimeAtOrBefore(input.examDate,new Date())) throw new ServiceError("考试日期尚未完整经过",409);
  return db.$transaction(async tx=>{
    await assertStudent(tx,input.studentId,access);
    const identity=await tx.studentSchoolIdentity.findFirst({where:{
      id:input.identityId,studentId:input.studentId,effectiveFrom:{lte:input.examDate},
      effectiveThrough:{gte:input.examDate},confirmedAt:{lte:new Date()},
    }});
    if(!identity) throw new ServiceError("考试与校内身份的学生或有效期不匹配",409);
    const latest=await tx.schoolExamResult.findFirst({where:{studentId:input.studentId,examKey:input.examKey},
      orderBy:{revision:"desc"}});
    if((latest?.revision??0)!==expectedRevision) throw new ServiceError("考试修订已变化，请重新核对",409);
    if(latest && (latest.examDate!==input.examDate||latest.subject!==input.subject||latest.identityId!==input.identityId))
      throw new ServiceError("考试身份、日期和学科不可改写；撤回旧事实后另建正确考试编号",409);
    return tx.schoolExamResult.create({data:{...input,revision:expectedRevision+1,status:"confirmed",confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}

export async function revokeSchoolExam(db:PrismaClient,raw:unknown,access:Access,actor:Actor) {
  teacher(actor);
  const input=z.strictObject({studentId:id,examKey:id,expectedRevision:z.int().positive(),evidenceRef}).parse(raw);
  return db.$transaction(async tx=>{
    await assertStudent(tx,input.studentId,access);
    const latest=await tx.schoolExamResult.findFirst({where:{studentId:input.studentId,examKey:input.examKey},
      orderBy:{revision:"desc"}});
    if(!latest||latest.revision!==input.expectedRevision||latest.status!=="confirmed")
      throw new ServiceError("仅可撤回当前已确认考试修订",409);
    const {id:_id,confirmedAt:_at,...prior}=latest;
    void _id;void _at;
    return tx.schoolExamResult.create({data:{...prior,revision:latest.revision+1,status:"revoked",
      confirmedBy:actor.actorId,evidenceRef:input.evidenceRef,confirmedAt:new Date()}});
  });
}

export async function listConfirmedSchoolFacts(db:Database,studentId:string,asOf=new Date()) {
  const [identities,rows]=await Promise.all([
    db.studentSchoolIdentity.findMany({where:{studentId,confirmedAt:{lte:asOf}},
      include:{school:true},orderBy:{effectiveFrom:"desc"}}),
    db.schoolExamResult.findMany({where:{studentId,confirmedAt:{lte:asOf}},
      include:{identity:{include:{school:true}}},orderBy:[{revision:"desc"},{id:"asc"}]}),
  ]);
  const latest=new Map<string,typeof rows[number]>();
  for(const row of rows) if(!latest.has(row.examKey)) latest.set(row.examKey,row);
  const exams=[...latest.values()].sort((a,b)=>b.examDate.localeCompare(a.examDate)||+b.confirmedAt-+a.confirmedAt||a.id.localeCompare(b.id));
  return {identities,exams};
}

export async function comparableChemistryExams(db:Database,studentId:string,asOf:Date){
  const facts=await listConfirmedSchoolFacts(db,studentId,asOf);
  const rows=facts.exams.filter(r=>r.status==="confirmed"&&evidenceTimeAtOrBefore(r.examDate,asOf)&&
    +r.identity.confirmedAt<=+asOf&&r.identity.studentId===studentId&&
    r.identity.effectiveFrom<=r.examDate&&r.identity.effectiveThrough>=r.examDate);
  // Only an explicitly identified subject is comparable. ST is a chemistry
  // product; other subject results remain available facts but are not chemistry ranks.
  const latest=rows.find(r=>r.subject==="化学");
  if(!latest||latest.rank===null||latest.participantCount===null)return {latest,comparable:[],cohortKey:""};
  const cohort=(r:typeof latest)=>JSON.stringify([
    r.identity.schoolId,r.identity.grade,r.subject,r.examType,r.cohortScope,r.cohortKey,r.rankConvention,
    r.cohortScope==="administrative_class"?r.identity.administrativeClass:null,
  ]);
  const cohortKey=cohort(latest);
  const comparable=rows.filter(r=>r.rank!==null&&r.participantCount!==null&&cohort(r)===cohortKey);
  return {latest,comparable,cohortKey};
}

export async function projectExternalEvidence(db:Database,studentId:string,asOf:Date,rules:Rules,onReplay?:(input:unknown,roster:unknown,result:ReturnType<typeof replay>|null)=>void):Promise<DimensionEntry> {
  const meta={key:"external" as const,label:"外部表现",group:"lower" as const};
  const {latest,comparable,cohortKey}=await comparableChemistryExams(db,studentId,asOf);
  const unavailable=(reason:string,status:"unknown"|"provisional"="unknown")=>({...meta,score:null,status,
    evidenceCount:0,explanation:reason});
  if(!latest) return unavailable("缺少教师确认的学校化学考试事实");
  if(latest.rank===null||latest.participantCount===null) return unavailable("最近化学考试无可靠排名，仅展示原始/赋分成绩");
  const events=comparable.map(r=>({
    key:r.id,studentId,time:Date.parse(r.examDate+"T23:59:59.999Z"),score:null,
    rank:r.rank!,size:r.participantCount!,cohort:cohortKey,sessionId:"school_exam:"+r.examKey,
    source:"school_exam",type:"ranked_exam",verification:"teacher_confirmed",
  }));
  const input={studentId,dimension:"external",asOf:+asOf,cohort:cohortKey,opportunities:null,events};
  const p=rules.policies.external;
  if(!Object.hasOwn(p.sourceWeights,"school_exam")||!Object.hasOwn(p.typeWeights,"ranked_exam")||
    !Object.hasOwn(p.verificationWeights,"teacher_confirmed"))
    {onReplay?.(input,undefined,null);return unavailable("当前评分规则没有学校排名权重映射","provisional");}
  const result=replay(input,rules);onReplay?.(input,undefined,result);
  const status:DimensionEntry["status"]=result.status==="available"?"published":result.status==="stale"?"stale":
    result.status==="provisional"?"provisional":"unknown";
  return {...meta,status,score:result.value,evidenceCount:result.episodes,
    explanation:`${latest.identity.school.name} · ${latest.identity.grade} · ${latest.examType} · 同口径 ${result.episodes} 次考试；最近排名 ${latest.rank}/${latest.participantCount}（${latest.examDate}）。${result.reason}`};
}

// Opportunities are captured independently of the grades. Teacher explicitly
// classifies ALL sessions in the reviewed date range; attendance's default boolean
// is not treated as observation evidence. No missing row means zero.
const opportunityScope=z.strictObject({studentId:id,classId:id,dimension:levelDimension,from:day,through:day})
  .refine(p=>p.from<=p.through,"观察时间窗口无效");
type OpportunityScope=z.output<typeof opportunityScope>;
const specialTask=z.strictObject({taskKey:id,criteria:evidenceRef,dueOn:day,state:z.enum(["fulfilled","unfulfilled","unknown","not_applicable"]),
  episodeKeys:z.array(id).max(20).default([]),evidenceRef}).refine(t=>t.state!=="fulfilled"||t.episodeKeys.length>0,"专项落实须有原始观察依据");
const entryFields={
  sessionId:id,state:z.enum(["observed","unobserved","not_assigned","excused"]),
  episodeKeys:z.array(id).max(200).default([]),
  basicFulfilled:z.boolean().nullable().optional(),basicCriteriaRef:evidenceRef.optional(),
  specialReviewComplete:z.boolean().optional(),specialTasks:z.array(specialTask).max(20).optional(),
};
function validEntry(e:{state:string;episodeKeys:string[];basicFulfilled?:boolean|null;basicCriteriaRef?:string;specialReviewComplete?:boolean;specialTasks?:Array<z.output<typeof specialTask>>}){
  return new Set(e.episodeKeys).size===e.episodeKeys.length&&(e.state==="observed"?e.episodeKeys.length>0:e.episodeKeys.length===0)&&
    (e.basicFulfilled==null||Boolean(e.basicCriteriaRef)&&["observed","unobserved"].includes(e.state))&&
    (e.basicFulfilled!==true||e.state==="observed")&&
    (!e.specialTasks?.length||e.specialReviewComplete===true)&&
    (e.specialTasks??[]).every(t=>t.episodeKeys.every(k=>e.episodeKeys.includes(k)));
}
const opportunityEntry=z.strictObject(entryFields).refine(validEntry,"已观察及落实须有明确来源；无机会不可填写落实；专项任务须逐项核对");
const manifestEntry=z.strictObject({...entryFields,sessionDate:day,sourceSeals:z.record(id,z.string().regex(/^[a-f0-9]{64}$/))}).refine(validEntry);
type ManifestEntry=z.output<typeof manifestEntry>;
type SourceOption={key:string;label:string;seal:string;occurredAt?:string};
function factSeal(value:unknown) {return canonicalSha256(JSON.parse(JSON.stringify(value)));}
async function readOpportunitySources(db:Database,scope:OpportunityScope,semesterId:string,asOf:Date) {
  const sessions=await db.classSession.findMany({where:{
    semesterId,classId:scope.classId,date:{gte:scope.from,lte:scope.through},
    semester:{deletedAt:null},class:{deletedAt:null},
  },select:{id:true,date:true,code:true,type:true,displayLabel:true,classId:true,semesterId:true},
  orderBy:[{date:"asc"},{id:"asc"}]});
  if(sessions.length>150) throw new ServiceError("单次核对最多150个课次，请缩短窗口",400);
  const sessionIds=sessions.map(s=>s.id);
  const [events,responses,communications]=await Promise.all([
    db.event.findMany({where:{studentId:scope.studentId,sessionId:{in:sessionIds},createdAt:{lte:asOf}}}),
    db.studentQuestionResponse.findMany({where:{studentId:scope.studentId,classId:scope.classId,
      sessionId:{in:sessionIds},submissionStatus:"submitted",createdAt:{lte:asOf},updatedAt:{lte:asOf}}}),
    scope.dimension==="relationship"?db.communication.findMany({where:{studentId:scope.studentId,sessionId:{in:sessionIds},
      createdAt:{lte:asOf}}}):Promise.resolve([]),
  ]);
  const sources=new Map<string,SourceOption[]>();
  const add=(sessionId:string,source:SourceOption)=>{
    const items=sources.get(sessionId)??[];items.push(source);sources.set(sessionId,items);
  };
  for(const e of events) add(e.sessionId,{key:"event:"+e.id,label:e.type+" · "+e.description,seal:factSeal(e)});
  for(const r of responses) if(r.sessionId&&evidenceTimeAtOrBefore(r.occurredAt,asOf))
    add(r.sessionId,{key:"question_response:"+r.id,label:"作答 · "+r.classification+" · "+r.occurredAt,seal:factSeal(r),occurredAt:r.occurredAt});
  for(const c of communications){
    const fact=await readIdentityFact(db,{kind:"communication",id:c.id},asOf);
    if(fact&&fact.occurredAt.slice(0,10)>=scope.from&&fact.occurredAt.slice(0,10)<=scope.through)
      add(c.sessionId,{key:fact.key,label:"真实沟通 · "+c.target+" · "+c.occurredAt+" · "+c.summary,seal:fact.hash,occurredAt:fact.occurredAt});
  }
  const withSources=sessions.map(s=>({...s,sources:(sources.get(s.id)??[]).sort((a,b)=>a.key.localeCompare(b.key))}));
  const scopeFingerprint=canonicalSha256(sessions);
  return {sessions:withSources,scopeFingerprint,
    previewFingerprint:canonicalSha256({scopeFingerprint,sources:withSources.map(s=>({id:s.id,
      refs:s.sources.map(src=>({key:src.key,seal:src.seal}))}))})};

}
export async function previewOpportunityWindow(db:Database,raw:unknown,access:Access,asOf=new Date()) {
  const scope=opportunityScope.parse(raw);
  await assertStudent(db,scope.studentId,access,scope.classId);
  if(!evidenceTimeAtOrBefore(scope.through,asOf))
    throw new ServiceError("请核对已结束的观察日期窗口",409);
  const live=await readOpportunitySources(db,scope,access.semesterId,asOf);
  const latest=await db.evaluationOpportunityWindow.findFirst({where:{studentId:scope.studentId,dimension:scope.dimension},
    orderBy:{revision:"desc"}});
  return {...live,expectedRevision:latest?.revision??0};
}
const confirmWindowSchema=z.strictObject({
  studentId:id,classId:id,dimension:levelDimension,from:day,through:day,
  expectedRevision:revision,scopeFingerprint:z.string().regex(/^[a-f0-9]{64}$/),
  previewFingerprint:z.string().regex(/^[a-f0-9]{64}$/),evidenceRef,
  entries:z.array(opportunityEntry).min(1).max(150),
  complete:z.literal(true),
});
const windowKey=(w:{semesterId:string;classId:string;from:string;through:string;dimension:string})=>JSON.stringify([w.semesterId,w.classId,w.from,w.through,w.dimension]);
async function currentWindows(db:Database,studentId:string,dimension:"ability"|"relationship"|undefined,asOf:Date){
  const rows=await db.evaluationOpportunityWindow.findMany({where:{studentId,...(dimension?{dimension}:{}),confirmedAt:{lte:asOf}},orderBy:{revision:"desc"},include:{invalidation:true}});
  const latest=new Map<string,typeof rows[number]>();
  for(const row of rows)if(!latest.has(windowKey(row)))latest.set(windowKey(row),row);
  return [...latest.values()];
}
export async function confirmOpportunityWindow(db:PrismaClient,raw:unknown,access:Access,actor:Actor) {
  teacher(actor);
  const p=confirmWindowSchema.parse(raw);
  const scope=opportunityScope.parse({studentId:p.studentId,classId:p.classId,dimension:p.dimension,from:p.from,through:p.through});
  return db.$transaction(async tx=>{
    const live=await previewOpportunityWindow(tx,scope,access);
    if(live.expectedRevision!==p.expectedRevision||live.scopeFingerprint!==p.scopeFingerprint||live.previewFingerprint!==p.previewFingerprint)
      throw new ServiceError("观察窗口或修订已变化，请重新核对",409);
    const windows=await currentWindows(tx,p.studentId,p.dimension,new Date());
    if(windows.some(w=>w.status==="confirmed"&&windowKey(w)!==windowKey({...scope,semesterId:access.semesterId})&&w.from<=p.through&&w.through>=p.from))
      throw new ServiceError("观察窗口不得重叠；请按原窗口修订或先撤回旧窗口",409);
    const taskKeys=p.entries.flatMap(e=>e.specialTasks??[]).map(t=>t.taskKey);
    if(new Set(taskKeys).size!==taskKeys.length||p.entries.some(e=>(e.specialTasks??[]).some(t=>t.dueOn<p.from||t.dueOn>p.through)))
      throw new ServiceError("专项任务须唯一且到期日位于核对窗口",409);
    const bySession=new Map(p.entries.map(e=>[e.sessionId,e]));
    if(bySession.size!==p.entries.length||bySession.size!==live.sessions.length||live.sessions.some(s=>!bySession.has(s.id)))
      throw new ServiceError("必须逐项核对范围内所有课次，不能跳过未知分母",409);
    const manifest=live.sessions.map(s=>{
      const e=bySession.get(s.id)!;
      const sourceSeals:Record<string,string>={};
      for(const k of e.episodeKeys) {
        const source=s.sources.find(src=>src.key===k);
        if(!source) throw new ServiceError("观察来源与课次/学生不匹配",409);
        sourceSeals[k]=source.seal;
      }
      return {...e,sessionDate:s.date,sourceSeals};
    });
    return tx.evaluationOpportunityWindow.create({data:{
      ...scope,semesterId:access.semesterId,revision:p.expectedRevision+1,status:"confirmed",
      manifestJson:JSON.stringify(manifest),scopeFingerprint:p.scopeFingerprint,
      evidenceRef:p.evidenceRef,confirmedBy:actor.actorId,confirmedAt:new Date(),
    }});
  });
}
export async function revokeOpportunityWindow(db:PrismaClient,raw:unknown,access:Access,actor:Actor) {
  teacher(actor);
  const p=z.strictObject({studentId:id,dimension:levelDimension,expectedRevision:z.int().positive(),windowId:id.optional(),evidenceRef}).parse(raw);
  return db.$transaction(async tx=>{
    await assertStudent(tx,p.studentId,access);
    const latest=await tx.evaluationOpportunityWindow.findFirst({where:{studentId:p.studentId,dimension:p.dimension},
      orderBy:{revision:"desc"}});
    const target=p.windowId?(await currentWindows(tx,p.studentId,p.dimension,new Date())).find(w=>w.id===p.windowId):latest;
    if(!latest||!target||target.status!=="confirmed"||target.revision!==p.expectedRevision)
      throw new ServiceError("观察窗口当前修订已变化",409);
    const {id:_id,confirmedAt:_at,...prior}=target;void _id;void _at;
    const {invalidation:_invalidation,...data}=prior as typeof prior & {invalidation?:unknown};void _invalidation;
    return tx.evaluationOpportunityWindow.create({data:{...data,revision:latest.revision+1,status:"revoked",
      evidenceRef:p.evidenceRef,confirmedBy:actor.actorId,confirmedAt:new Date()}});
  });
}

export async function loadOpportunityRoster(db:Database,studentId:string,dimension:"ability"|"relationship",asOf:Date) {
  const windows=(await currentWindows(db,studentId,dimension,asOf)).filter(w=>w.status==="confirmed").sort((a,b)=>a.from.localeCompare(b.from));
  if(!windows.length||windows.some(w=>w.invalidation))return null;
  // Legacy overlapping manifests cannot prove a unique denominator.
  if(windows.some((w,i)=>i>0&&windows[i-1]!.through>=w.from))return null;
  const roster:Array<{id:string;studentId:string;dimension:"ability"|"relationship";sessionId:string;start:number;end:number;state:ManifestEntry["state"]}>=[];
  const links=new Map<string,string>(),manifest:ManifestEntry[]=[],sessionsSeen=new Set<string>(),taskKeys=new Set<string>();
  for(const window of windows){
    const scope=opportunityScope.parse({studentId,classId:window.classId,dimension,from:window.from,through:window.through});
    const live=await readOpportunitySources(db,scope,window.semesterId,asOf);
    const parsed=z.array(manifestEntry).safeParse(JSON.parse(window.manifestJson));
    if(!parsed.success||live.scopeFingerprint!==window.scopeFingerprint||live.sessions.length!==parsed.data.length)return null;
    if(new Set(parsed.data.map(e=>e.sessionId)).size!==parsed.data.length||
      parsed.data.some(e=>Object.keys(e.sourceSeals).length!==e.episodeKeys.length))return null;
    for(const e of parsed.data){
      const session=live.sessions.find(s=>s.id===e.sessionId);
      if(!session||session.date!==e.sessionDate||sessionsSeen.has(e.sessionId))return null;
      sessionsSeen.add(e.sessionId);
      let start=Date.parse(e.sessionDate+"T00:00:00Z"),end=start+86400000;
      const opportunityId=window.id+":"+e.sessionId;
      for(const key of e.episodeKeys){
        const source=session.sources.find(src=>src.key===key&&src.seal===e.sourceSeals[key]);
        if(links.has(key)||!source)return null;
        // Actual communication time, not the provenance session date, determines decay.
        // Only a teacher-selected, sealed fact within this reviewed window extends the opportunity.
        if(source.occurredAt&&key.startsWith("communication:")){
          const t=Date.parse(source.occurredAt.length===10?source.occurredAt+"T23:59:59.999Z":source.occurredAt);
          start=Math.min(start,t);end=Math.max(end,t+1);
        }
        links.set(key,opportunityId);
      }
      for(const task of e.specialTasks??[]){if(taskKeys.has(task.taskKey))return null;taskKeys.add(task.taskKey);}
      roster.push({id:opportunityId,studentId,dimension,sessionId:e.sessionId,start,end,state:e.state});
      manifest.push(e);
    }
  }
  const applicable=manifest.filter(e=>e.state==="observed"||e.state==="unobserved");
  const basicKnown=applicable.filter(e=>e.basicFulfilled!=null);
  const special=manifest.flatMap(e=>e.specialTasks??[]).filter(t=>t.state!=="not_applicable");
  const specialComplete=manifest.every(e=>e.specialReviewComplete===true);
  const metrics={
    observation:{numerator:applicable.filter(e=>e.state==="observed").length,denominator:applicable.length,known:applicable.length,
      value:applicable.length?applicable.filter(e=>e.state==="observed").length/applicable.length:null},
    basicFulfillment:{numerator:basicKnown.filter(e=>e.basicFulfilled===true).length,denominator:applicable.length,known:basicKnown.length,
      value:applicable.length&&basicKnown.length===applicable.length?basicKnown.filter(e=>e.basicFulfilled===true).length/applicable.length:null},
    special:{numerator:special.filter(t=>t.state==="fulfilled").length,denominator:specialComplete?special.length:null,
      known:special.filter(t=>t.state!=="unknown").length,
      value:specialComplete&&special.length&&special.every(t=>t.state!=="unknown")?special.filter(t=>t.state==="fulfilled").length/special.length:null},
  };
  return {roster,links,metrics,windows:windows.map(w=>({id:w.id,revision:w.revision,semesterId:w.semesterId,classId:w.classId,from:w.from,through:w.through})),
    window:{id:windows.at(-1)!.id,revision:Math.max(...windows.map(w=>w.revision)),from:windows[0]!.from,through:windows.at(-1)!.through}};
}
export async function listConfirmedEvaluationFacts(db:Database,studentId:string,access:Access) {
  await assertStudent(db,studentId,access);
  const school=await listConfirmedSchoolFacts(db,studentId);
  const windows=await currentWindows(db,studentId,undefined,new Date());
  const [ability,relationship]=await Promise.all([loadOpportunityRoster(db,studentId,"ability",new Date()),loadOpportunityRoster(db,studentId,"relationship",new Date())]);
  return {...school,windows:windows.map(w=>({...w,manifest:JSON.parse(w.manifestJson) as ManifestEntry[]})),
    metrics:{ability:ability?.metrics??null,relationship:relationship?.metrics??null}};
}
