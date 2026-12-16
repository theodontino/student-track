import type {ResearchInput} from "@/lib/contracts/research";
import {prisma} from "@/lib/prisma";
import {ApiError} from "@/lib/api-errors";
import {resolveSemester} from "./semester-service";
import {queryQuestions} from "./question-response-service";

const fields=["independentCorrect","submitted","assigned","promptedCorrect","ungraded","missingOriginal","notAssigned","unknown","missing"];
function counts(){return fields.map(()=>0)}
type Fact={classification:string;submissionStatus:string;outcome:string;initialAnswerText:string|null;initialImageAssetId:string|null};
function add(row:number[],f:Fact){
  if(f.submissionStatus==="not_assigned"){row[6]++;return}
  if(f.submissionStatus==="not_collected")return;
  row[2]++;
  if(f.submissionStatus==="missing"){row[8]++;return}
  if(f.submissionStatus!=="submitted")return;
  row[1]++;
  if(f.outcome==="ungraded")row[4]++;
  else if(f.classification==="independent_correct")row[0]++;
  else if(f.classification==="prompted_correct")row[3]++;
  else if(f.classification==="unknown")row[7]++;
  if(!f.initialAnswerText?.trim()&&!f.initialImageAssetId)row[5]++;
}

const pageSize=12;
async function assets(topic:string,offset:number,detail:boolean){
  // Use the same prerequisite and content checks as the question picker.
  const q=await queryQuestions({requiredTags:[topic],detailLevel:"L0",includeResponses:false,
    requireVerifiedPrerequisites:true,verificationMode:"teacher_only",limit:pageSize,offset});
  if(!detail)return {topic,eligible:q.total,reviewCount:q.unverifiedTotal,drill:"get_research_dataset/assets",scope:"当前标签匹配，教师先备核验；待查可能含相近题，非可用题"};
  const ids=q.items.map(i=>String(i.questionId));
  const used=await prisma.question.findMany({where:{id:{in:ids}},select:{id:true,_count:{select:{usageRecords:true,responses:true}}}});
  const rows=q.items.map(i=>{
    const counts=used.find(r=>r.id===i.questionId)?._count;
    return [i.questionId,i.currentVersionId,counts?.usageRecords,counts?.responses];
  });
  return {topic,scope:"当前题库标签匹配，先备按教师核验。待核查项可能包含相近题，不能视为可用。",
    eligible:q.total,reviewCount:q.unverifiedTotal,
    review:q.unverifiedQuestions.slice(0,4).map(i=>[i.questionId,i.reason,i.contentGaps]),
    reviewTruncated:q.unverifiedTotal>4,
    columns:["questionId","versionId","usageRecords","responses"],rows,
      nextOffset:offset+rows.length<q.total?offset+rows.length:null};
}

async function classResearch(input:ResearchInput,semesterId:string,code:string,classId:string,startDate:string,asOf:string){
  const roster=await prisma.studentClassEnrollment.findMany({where:{classId,semesterId,rosterStatus:"ACTIVE"},select:{studentId:true}});
  const studentId={in:roster.map(r=>r.studentId)};
  const sessions=await prisma.classSession.findMany({
    where:{semesterId,classId,type:"REGULAR"},orderBy:[{date:"asc"},{code:"asc"}],
    select:{id:true,date:true,lessonNumber:true,displayLabel:true,
      _count:{select:{attendances:true,events:true,sessionMetrics:true,recordings:true,
        questionUsageRecords:{where:{usageKind:"taught",occurredAt:{lte:asOf+"T23:59:59.999Z"}}},questionResponses:{where:{submissionStatus:"submitted",occurredAt:{lte:asOf+"T23:59:59.999Z"}}},observationSources:true,
        stepElementEncounters:{where:{deletedAt:null}},questionShortlistItems:true}}}
  });
  type Session=typeof sessions[number];
  const evidence=(s:Session)=>s.date<=asOf&&Object.entries(s._count).some(([key,v])=>key!=="questionShortlistItems"&&v>0);
  const matching=sessions.filter(s=>input.targetLesson!==undefined?s.lessonNumber===input.targetLesson:
    !input.topic||s.displayLabel?.includes(input.topic));
  const last=sessions.filter(s=>s.date<=asOf&&evidence(s)).at(-1);
  const pending=matching.filter(s=>!evidence(s)&&(!last||s.date>last.date));
  // Never infer delivery from the calendar. Ambiguous scope must not fall back to all history.
  const targeted=input.targetLesson!==undefined||!!input.topic;
  const target=targeted&&matching.length===1 ? matching[0]
    : !targeted||pending.length===1 ? pending[0] : undefined;
  const base={classId,code,active:roster.length};
  const ref=(s:Session)=>({id:s.id,lesson:s.lessonNumber,date:s.date,title:s.displayLabel});
  if(!target)return {...base,stage:"needs_target",candidates:(matching.length?matching:sessions).slice(-5).map(ref)};
  const before=sessions.filter(s=>s.date<target.date&&s.date<=asOf);
  const history=before.filter(evidence).slice(-(input.recent??4));
  const sessionIds=history.map(s=>s.id);
  const job=await prisma.agentCheckpoint.findFirst({where:{jobId:"lesson:"+target.id},orderBy:{revision:"desc"},select:{revision:true}});
  const header={...base,target:ref(target),stage:evidence(target)?"target_has_records":job?"prepared":"scheduled",
    targetEvidence:evidence(target)?target._count:null,
    delivery:target.date<=asOf&&target._count.questionUsageRecords?"taught_question_recorded":"unknown",shortlist:target._count.questionShortlistItems,planCheckpoint:job?.revision??null,
    lastEvidence:history.at(-1)?.date??null,emptyBeforeTarget:before.filter(s=>!evidence(s)).length,
    sessionIds};
  const responses=await prisma.studentQuestionResponse.findMany({
    where:{classId,studentId,sessionId:{in:sessionIds},occurredAt:{lt:target.date},AND:{occurredAt:{lte:asOf+"T23:59:59.999Z"}}},
    orderBy:[{occurredAt:"asc"},{createdAt:"asc"},{id:"asc"}],
    select:{sessionId:true,studentId:true,questionId:true,questionVersionId:true,classification:true,
      outcome:true,submissionStatus:true,initialAnswerText:true,initialImageAssetId:true}});
  const latest=new Map(responses.map(f=>[JSON.stringify([f.sessionId,f.studentId,f.questionId]),f]));
  const tags=await prisma.questionAnnotation.findMany({where:{questionId:{in:[...new Set(responses.map(r=>r.questionId))]},
    dimension:"capability",isActive:true},select:{questionId:true,questionVersionId:true,tag:true}});
  const totals=counts(),byTag=new Map<string,number[]>(),bySession=new Map(history.map(s=>[s.id,counts()]));
  const byQuestion=new Map<string,typeof tags>();
  for(const tag of tags){
    const list=byQuestion.get(tag.questionId)??[];
    list.push(tag);
    byQuestion.set(tag.questionId,list);
  }
  for(const f of latest.values()){
    add(totals,f);
    add(bySession.get(f.sessionId!)!,f);
    const names=new Set((byQuestion.get(f.questionId)??[]).filter(t=>(!t.questionVersionId||t.questionVersionId===f.questionVersionId)).map(t=>t.tag));
    if(!names.size)names.add("未标注");
    for(const name of names){
      const row=byTag.get(name)??counts();
      add(row,f);
      byTag.set(name,row);
    }
  }
  const offset=input.operation==="get_research_dataset"?input.offset??0:0;
  const groups=[...byTag].sort(([a],[b])=>a.localeCompare(b,"zh"));
  if(input.operation==="get_research_dataset"&&input.dataset==="sessions"){
    return {...header,rows:history.slice(offset).map(s=>[s.lessonNumber,s.date,...bySession.get(s.id)!]),nextOffset:null};
  }
  const rows=groups.slice(offset,offset+pageSize).map(([name,row])=>[name,...row]);
  const result={...header,totals,rows,nextOffset:offset+rows.length<groups.length?offset+rows.length:null};
  if(input.operation==="get_research_dataset")return result;
  const where={sessionId:{in:sessionIds},studentId};
  const [events,attendance,step,observations,exams]=await Promise.all([
    prisma.event.count({where}),prisma.attendance.count({where}),
    prisma.stepElementEncounter.findMany({where:{...where,deletedAt:null},distinct:["studentId"],select:{studentId:true}}),
    prisma.teacherObservationSource.findMany({where:{relatedSessionId:{in:sessionIds},observation:{studentId}},select:{observation:{select:{studentId:true}}}}),
    prisma.schoolExamResult.findMany({where:{studentId},orderBy:{revision:"desc"},select:{studentId:true,examKey:true,status:true,examDate:true,subject:true}}),
  ]);
  const confirmed=[...new Map(exams.reverse().map(x=>[JSON.stringify([x.studentId,x.examKey]),x])).values()]
    .filter(x=>x.status==="confirmed"&&x.examDate>=startDate&&x.examDate<target.date&&x.examDate<=asOf&&x.subject==="化学");
  return {...result,events,attendanceRecords:attendance,stepStudents:step.length,
    observationSourceStudents:new Set(observations.map(o=>o.observation.studentId)).size,
    chemistryExams:{records:confirmed.length,students:new Set(confirmed.map(x=>x.studentId)).size}};
}

export async function researchContext(input:ResearchInput){
  const topic=input.topic;
  if(input.operation==="get_research_dataset"&&input.dataset==="assets"){
    if(!topic)throw new ApiError("题库索引需要 topic 标签",400);
    return assets(topic,input.offset??0,true);
  }
  const asOf=input.asOf??new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
  const term=await resolveSemester(prisma,{semesterId:input.semesterId,now:new Date(asOf+"T12:00:00+08:00")});
  if(!term)throw new ApiError("未找到学期",404);
  const classes=await prisma.class.findMany({where:{semesterId:term.id,deletedAt:null,
    ...(input.classIds?{id:{in:input.classIds}}:{enrollments:{some:{rosterStatus:"ACTIVE"}}})},
    select:{id:true,code:true},orderBy:{code:"asc"},take:7});
  if(classes.length>6||!classes.length||input.classIds&&classes.length!==input.classIds.length)
    throw new ApiError("请指定本学期一至六个不同的有效班级",400);
  const data=await Promise.all(classes.map(c=>classResearch(input,term.id,c.code,c.id,term.startDate,asOf)));
  const sessions=input.operation==="get_research_dataset"&&input.dataset==="sessions";
  return {semesterId:term.id,asOf,classes:data,
    totalColumns:fields,columns:[...(sessions?["lesson","date"]:["capability"]),...fields],
    basis:"当前在读，目标日前且不晚于 asOf，最近有记录的常规课。每人每课每题末次作答，按实答版本。独立正确/已交，分母为0时未知。多标签可重叠，缺记录不推算未交。scheduled=仅排课，prepared=有教案检查点，均不证明已授课。asOf 按业务日，非历史快照。不自动顺延。考试按学期内最新确认修订，跨班仅供参考。",
    ...(input.operation==="get_research_context"&&topic?{assets:await assets(topic,0,false)}:{})};
}
