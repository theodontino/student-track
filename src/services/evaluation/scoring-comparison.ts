import { z } from "zod";
import { createHash } from "node:crypto";
import type { PrismaClient,Prisma } from "@/generated/prisma/client";
import { dimensions,rulesSchema } from "@/config/evaluation";
import { queryEffectiveStudentDimensions,type ReplayTrace,type FormalAssessmentAccess } from "./formal-assessment-service";
import { replay,compareParticipation } from "./replay";
import { canonicalSha256 } from "./canonical-hash";
import { ServiceError } from "@/services/service-error";
type Rules=z.output<typeof rulesSchema>;
const id=z.string().trim().min(1).max(200);
const comparisonSchema=z.strictObject({baselineRulesId:id,experimentRulesId:id,studentId:id,
  classId:id.optional(),scope:z.enum(["student","current_class"]),asOfMs:z.int().positive(),previousAsOfMs:z.int().positive().optional()})
  .refine(p=>!p.previousAsOfMs||p.previousAsOfMs<p.asOfMs,"对照起点须早于数据截止");
function stable(v:unknown){return JSON.parse(JSON.stringify(v));}
type Output={score:number|null;status:string;reason:string;raw:number|null;positive:number|null;negative:number|null;weight:number|null;
  episodes:number;opportunities:number|null;covered:number|null};
function project(trace:ReplayTrace|undefined,rules:Rules,asOfMs?:number):Output{
  const missing=(reason:string):Output=>({score:null,status:"unknown",reason,raw:null,positive:null,negative:null,weight:null,
    episodes:0,opportunities:null,covered:null});
  if(!trace)return missing("无已冻结的适用证据");
  if(trace.excluded?.length)return missing("来源冲突或时间异常，先教师复核");
  try{
    const input=asOfMs?{...(trace.input as object),asOf:asOfMs}:trace.input;
    const result=replay(input,rules,trace.roster);
    return {score:result.value,status:result.status,reason:result.reason,raw:result.raw,positive:result.positive,negative:result.negative,
      weight:result.weight,episodes:result.episodes,opportunities:result.opportunities,covered:result.coveredOpportunities};
  }catch{return missing("实验规则与冻结证据的权重映射不兼容");}
}
function difference(a:number|null,b:number|null){return a===null||b===null?null:a-b;}
function distribution(values:Output[],rules:Rules){
  const v=values.filter(r=>r.status==="available"&&r.score!==null).map(r=>r.score!).sort((a,b)=>a-b);
  const q=(p:number)=>{if(!v.length)return null;const x=(v.length-1)*p,l=Math.floor(x),h=Math.ceil(x);return v[l]!+(v[h]!-v[l]!)*(x-l);};
  return {eligible:values.length,covered:v.length,mean:v.length?v.reduce((a,b)=>a+b,0)/v.length:null,median:q(.5),q1:q(.25),q3:q(.75),
    min:v[0]??null,max:v.at(-1)??null,saturated:v.filter(x=>x>=rules.curve.threshold).length,nearFloor:v.filter(x=>x<=rules.floor).length,
    bins:[0,20,40,60,80].map(lo=>({lo,count:v.filter(x=>x>=lo&&x<lo+20).length}))};
}
async function loadRules(tx:Prisma.TransactionClient,rulesId:string){
  const row=await tx.scoringRuleVersion.findUnique({where:{id:rulesId}});
  if(!row)throw new ServiceError("对照规则不存在",404);
  const config=rulesSchema.parse(JSON.parse(row.configJson));
  if(row.algorithmVersion!=="b4-replay-v2"||createHash("sha256").update(row.algorithmVersion+"\n"+row.configJson).digest("hex")!==row.contentHash)
    throw new ServiceError("回测规则摘要不匹配",409);
  return {id:row.id,hash:row.contentHash,algorithm:row.algorithmVersion,config};
}
/** Read-only transaction freezes the current explicitly selected cohort and one
 * dataset; both versions replay these exact grades, overrides, times and opportunities. */
export async function runScoringComparison(db:PrismaClient,raw:unknown,access:FormalAssessmentAccess){
  const p=comparisonSchema.parse(raw);
  if(p.asOfMs>Date.now())throw new ServiceError("不能回测未来数据",400);
  if(!access.studentIds.includes(p.studentId)||p.classId&&!access.classIds.includes(p.classId))
    throw new ServiceError("回测超出授权范围",403);
  return db.$transaction(async tx=>{
    if(p.scope==="current_class"&&!p.classId)throw new ServiceError("请选择明确当前班级名单",400);
    const [baseline,experiment,roster]=await Promise.all([loadRules(tx,p.baselineRulesId),loadRules(tx,p.experimentRulesId),
      tx.studentClassEnrollment.findMany({where:{semesterId:access.semesterId,classId:p.scope==="current_class"?p.classId:{in:access.classIds},
        rosterStatus:"ACTIVE",studentId:{in:p.scope==="student"?[p.studentId]:access.studentIds}},
        select:{studentId:true,classId:true,semesterId:true,statusEffectiveAt:true,student:{select:{name:true}}},orderBy:{studentId:"asc"}})]);
    if(!roster.length||roster.length>100)throw new ServiceError("回测仅允许明确的1–100位当前在籍学生",400);
    const cohort=roster.map(({student:_student,...r})=>{void _student;return {...r,statusEffectiveAt:r.statusEffectiveAt.toISOString()};});
    const records:Array<{studentId:string;name:string;comparisons:Array<{dimension:typeof dimensions[number];baseline:Output;experiment:Output;
      ruleDelta:number|null;previous:Output|null;timeOnly:Output|null;timeDecayDelta:number|null;evidenceOrRevisionDelta:number|null}>;
      participation:{factor:number|null;participation:number|null;adjustedExposure:number|null;reason:string}}>=[];
    const data=[];
    for(const r of roster){
      const now=await queryEffectiveStudentDimensions(tx,{studentId:r.studentId,rulesId:baseline.id,asOfMs:p.asOfMs,includeTrace:true});
      const previous=p.previousAsOfMs?await queryEffectiveStudentDimensions(tx,{studentId:r.studentId,rulesId:baseline.id,asOfMs:p.previousAsOfMs,includeTrace:true}):null;
      const traces=now.traces??{},prior=previous?.traces??{};
      const frozen=Object.fromEntries(Object.entries(traces).map(([dim,t])=>[dim,{input:t.input,roster:t.roster,facts:t.facts,excluded:t.excluded??[]}]));
      const frozenPrior=Object.fromEntries(Object.entries(prior).map(([dim,t])=>[dim,{input:t.input,roster:t.roster,facts:t.facts,excluded:t.excluded??[]}]));
      data.push({studentId:r.studentId,traces:stable(frozen),previous:p.previousAsOfMs?stable(frozenPrior):null});
      const comparisons=dimensions.map(dim=>{
        const a=project(traces[dim],baseline.config),b=project(traces[dim],experiment.config);
        const old=p.previousAsOfMs?project(prior[dim],baseline.config):null;
        const decay=p.previousAsOfMs?project(prior[dim],baseline.config,p.asOfMs):null;
        return {dimension:dim,baseline:a,experiment:b,ruleDelta:difference(b.score,a.score),previous:old,
          timeOnly:decay,timeDecayDelta:old&&decay?difference(decay.score,old.score):null,
          evidenceOrRevisionDelta:decay?difference(a.score,decay.score):null};
      });
      // Existing submitted/missing assignments are better opportunity evidence
      // than a participation proxy; don't layer the two on top of each other.
      const actual=await tx.studentQuestionResponse.count({where:{studentId:r.studentId,classId:{in:access.classIds},
        createdAt:{lte:new Date(p.asOfMs)},updatedAt:{lte:new Date(p.asOfMs)},occurredAt:{lte:new Date(p.asOfMs).toISOString()},
        submissionStatus:{in:["submitted","missing"]}}});
      let participation:{factor:number|null;participation:number|null;adjustedExposure:number|null;reason:string}={
        factor:null,participation:null,adjustedExposure:null,reason:actual?"存在真实作答机会记录，优先实际机会，不叠加参与修正":"缺少完整三维证据"};
      if(!actual&&traces.internal?.input&&traces.initiative?.input&&traces.compliance?.input&&
          ![traces.internal,traces.initiative,traces.compliance].some(t=>t.excluded?.length)){
        try{const c=compareParticipation(traces.internal.input,traces.compliance.input,traces.initiative.input,experiment.config);
          participation={factor:c.factor,participation:c.participation,adjustedExposure:c.adjustedExposure,reason:c.reason};}
        catch{participation.reason="实验规则缺少适用权重，不能修正";}
      }
      records.push({studentId:r.studentId,name:r.student.name,comparisons,participation});
    }
    const input={scope:p.scope,semesterId:access.semesterId,cohort,asOfMs:p.asOfMs,previousAsOfMs:p.previousAsOfMs??null,
      baseline,experiment,data};
    return {inputFingerprint:canonicalSha256(stable(input)),input:stable(input),records,
      aggregates:dimensions.map(d=>({dimension:d,baseline:distribution(records.map(r=>r.comparisons.find(c=>c.dimension===d)!.baseline),baseline.config),
        experiment:distribution(records.map(r=>r.comparisons.find(c=>c.dimension===d)!.experiment),experiment.config)})),
      historyBoundary:"当前明确名单的保留证据回放，不是历史在籍名单。已删除、失效或缺少原始修订的证据不重建；过去实际发布结果可能不可恢复。",
      participationMode:"实验对照，不修改正式分数、评价、积分或 Credit。时间项仅冻结旧证据后重放；剩余差异包含新证据、撤回及人工修订。"};
  },{timeout:60000});
}
