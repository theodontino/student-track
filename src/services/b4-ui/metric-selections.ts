import {randomUUID} from "node:crypto";
import {z} from "zod";
import {prisma} from "@/lib/prisma";
import {ServiceError} from "@/services/service-error";
import {resolveLocalTeacherB4Authorization,runRegisteredB4ReportQuery} from "./report-query-registry";

const id=z.string().min(1).max(200);
const scope=z.strictObject({semesterId:id,classIds:z.array(id).min(1),studentIds:z.array(id).optional()});
const ids=z.array(id).min(1).max(32);
const kind="b4.metrics.overview";
async function query(params:z.output<typeof scope>,selected:string[]){
  const auth=await resolveLocalTeacherB4Authorization(params.semesterId);
  if(params.classIds.some(c=>!auth.classIds.includes(c))||params.studentIds?.some(i=>!auth.studentIds.includes(i)))throw new ServiceError("选区范围不可用",403);
  const report=await runRegisteredB4ReportQuery({queryId:kind,params},auth);
  if(report.queryId!==kind)throw new ServiceError("指标来源不匹配",409);
  const metrics=report.metrics.filter(m=>selected.includes(m.metricId));
  if(metrics.length!==selected.length)throw new ServiceError("指标重复或已失效",409);
  return {metrics,liveMeta:report.liveMeta};
}
export async function saveMetricSelection(raw:unknown){
  const p=z.strictObject({params:scope,selected:ids,fingerprint:z.string().length(64)}).parse(raw);
  const live=await query(p.params,p.selected);
  if(live.liveMeta.dataFingerprint!==p.fingerprint)throw new ServiceError("数据已变更，请刷新后圈选",409);
  const record=await prisma.reportSelectionSnapshot.create({data:{id:"metrics-"+randomUUID(),reportKind:kind,
    filtersJson:JSON.stringify(p.params),selectedIdsJson:JSON.stringify(p.selected),denominatorMode:"per_metric",
    dataFingerprint:p.fingerprint,snapshotSummaryJson:JSON.stringify({...live,metrics:live.metrics.map(m=>({
      metricId:m.metricId,value:m.value,numerator:m.numerator,denominator:m.denominator,coverage:m.coverage,status:m.status,
    }))})}});
  return {selectionId:record.id};
}
export async function resolveMetricSelection(selectionId:string){
  const row=await prisma.reportSelectionSnapshot.findFirst({where:{id:selectionId,reportKind:kind}});
  if(!row)throw new ServiceError("指标选区不存在",404);
  const params=scope.parse(JSON.parse(row.filtersJson));
  const live=await query(params,ids.parse(JSON.parse(row.selectedIdsJson)));
  const frozen=JSON.parse(row.snapshotSummaryJson);
  return {selectionId,params,frozen,live,stale:row.dataFingerprint!==live.liveMeta.dataFingerprint||
    frozen.liveMeta.ruleVersion!==live.liveMeta.ruleVersion};
}

export async function analyzeSelection(selectionId:string){
  const {live}=await resolveMetricSelection(selectionId);
  const {getLLMModel,createLLMClient,getLLMCompletionOptions}=await import("@/lib/llm");
  const model=getLLMModel();
  const aggregate=live.metrics.map(({metricId,status,value,numerator,denominator,missingPolicy})=>
    ({metricId,status,value,numerator,denominator,missingPolicy}));
  const result=await createLLMClient().chat.completions.create({model,...getLLMCompletionOptions(undefined,900),messages:[
    {role:"system",content:"仅解释给出的课堂汇总指标，说明证据缺失与需要教师核实的问题。不得自行计算、推断因果、预测学生或执行操作。"},
    {role:"user",content:JSON.stringify(aggregate)},
  ]});
  const text=result.choices[0]?.message.content?.trim();
  if(!text)throw new ServiceError("未取得分析内容，原选区保留",502);
  return {text,model:result.model||model,usage:result.usage?.total_tokens??null,...live.liveMeta};
}
