import {network} from "./question-network";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { PaperCatalogFilterSchema,type CatalogItemStatus,type PaperCatalogSummary,type TagCount } from "@/lib/contracts/paper-catalog";
import { hasExcludedTag,verifyPinnedLessonActivities } from "./lesson-plan-service";
import { libraryList } from "./bank-library";

const norm=(s:string)=>s.normalize("NFKC").trim().toLowerCase();
const byTag=(a:TagCount,b:TagCount)=>a.tag.localeCompare(b.tag,"zh-CN");
const visibleResponses:Prisma.StudentQuestionResponseWhereInput={AND:[
  {OR:[{classId:null},{class:{deletedAt:null,semester:{deletedAt:null}}}]},
  {OR:[{sessionId:null},{session:{semester:{deletedAt:null},OR:[{classId:null},{class:{deletedAt:null}}]}}]},
]};
const liveUsage:Prisma.QuestionUsageRecordWhereInput={OR:[{sessionId:null},{session:{
  semester:{deletedAt:null},OR:[{classId:null},{class:{deletedAt:null}}]}}]};
type A={dimension:string;tag:string;source:string;questionVersionId:string|null};
function accumulate(map:Map<string,TagCount>,annotations:A[],dimension:string){
  const tags=new Map<string,boolean>();
  for(const a of annotations.filter(a=>a.dimension===dimension))
    tags.set(a.tag,(tags.get(a.tag)??false)||a.source==="teacher");
  for(const [tag,teacher] of tags){
    const c=map.get(tag)??{tag,count:0,teacherCount:0};
    c.count++;if(teacher)c.teacherCount++;map.set(tag,c);
  }
  return tags;
}
async function collectPaperCatalog(raw:unknown){
  const scope=PaperCatalogFilterSchema.parse(raw);
  const rank=scope.network?new Map((await network(scope.network,0,0,scope.subject)).ids.map((id,i)=>[id,i])):null;
  const now=new Date(),since=new Date(+now-30*86400000);
  const [questions,submittedResponses,actualUsage,pending,paperKeys,paperRevisions,materials]=await Promise.all([
    prisma.question.findMany({orderBy:[{updatedAt:"desc"},{id:"asc"}],select:{id:true,subject:true,level:true,currentVersionId:true,createdAt:true,
      appearances:{select:{materialId:true,questionNo:true,sectionTitle:true,material:{select:{title:true,usageScope:true}}}}}}),
    prisma.studentQuestionResponse.count({where:{...visibleResponses,submissionStatus:"submitted"}}),
    prisma.questionUsageRecord.count({where:liveUsage}),
    prisma.bankIntake.count({where:{questionId:null}}),
    prisma.paperSetRevision.groupBy({by:["paperKey"],where:{ownerKey:"local_teacher"}}),
    prisma.paperSetRevision.count({where:{ownerKey:"local_teacher"}}),
    prisma.sourceMaterial.findMany({select:{id:true,title:true,usageScope:true},orderBy:[{title:"asc"},{id:"asc"}]}),
  ]);
  const summary:PaperCatalogSummary={nominal:questions.length,scopeMatched:0,verified:0,usable:0,annotated:0,teacherAnnotated:0,pending,
    analysisComplete:0,newLast30Days:questions.filter(q=>q.createdAt>=since).length,papers:paperKeys.length,paperRevisions,
    submittedResponses,actualUsage,asOf:now.toISOString(),knowledge:[],capability:[],coverage:[],materials,levels:[...new Set(questions.map(q=>q.level))].sort()};
  const knowledge=new Map<string,TagCount>(),capability=new Map<string,TagCount>();
  const coverage=new Map<string,PaperCatalogSummary["coverage"][number]>();
  const matching:Array<{id:string;status:CatalogItemStatus}>=[];
  // Reuse the same pinned-version gate used to publish a paper. Batch reads
  // rather than per-question DB calls; never load student answer text here.
  // A research drilldown should never materialize version bodies outside the selected IDs.
  const candidates=rank?questions.filter(q=>rank.has(q.id)):questions;
  for(let i=0;i<candidates.length;i+=100){
    const batch=candidates.slice(i,i+100);
    const pins=batch.flatMap(q=>q.currentVersionId?[{questionId:q.id,versionId:q.currentVersionId}]:[]);
    const checked=await verifyPinnedLessonActivities(pins,{verificationMode:"teacher_only",excludedKnowledgeTags:[]},prisma);
    const conflicts=new Map(checked.slotConflicts.map(c=>[c.questionId,c.reason]));
    for(const q of batch){
      const key=q.id+":"+q.currentVersionId;
      const v=checked.versionMap.get(key);
      const anns=(v?.question.annotations??[]).filter(a=>!a.questionVersionId||a.questionVersionId===q.currentVersionId);
      const semantic=anns.filter(a=>!["prerequisite_check","image_semantics"].includes(a.dimension));
      if(semantic.length)summary.annotated++;
      if(semantic.some(a=>a.source==="teacher"))summary.teacherAnnotated++;
      if(v?.analysisStatus==="complete"&&v.analysisText?.trim())summary.analysisComplete++;
      const prereqs=checked.verifiedPrerequisitesByKey.get(key)??[];
      const verified=Boolean(v)&&checked.verifiedPrerequisitesByKey.has(key);
      if(verified)summary.verified++;
      const kTags=accumulate(knowledge,anns,"knowledge_point"),cTags=accumulate(capability,anns,"capability");
      for(const [k,kt] of kTags)for(const [c,ct] of cTags){
        const id=JSON.stringify([k,c]);const row=coverage.get(id)??{knowledge:k,capability:c,count:0,teacherCount:0};
        row.count++;if(kt&&ct)row.teacherCount++;coverage.set(id,row);
      }
      const matchesTag=(dimension:string,tags:string[])=>tags.every(tag=>anns.some(a=>a.dimension===dimension&&norm(a.tag)===norm(tag)));
      const text=[v?.sharedStemText,v?.stemText,v?.optionsJson,v?.answerText,v?.analysisText,
        ...anns.flatMap(a=>[a.tag,a.description]),...q.appearances.flatMap(a=>[a.material.title,a.questionNo,a.sectionTitle])];
      if(rank&&!rank.has(q.id)||q.subject!==scope.subject||scope.level&&q.level!==scope.level||
        scope.materialIds&&!q.appearances.some(a=>scope.materialIds!.includes(a.materialId))||
        !matchesTag("knowledge_point",scope.focusTags)||!matchesTag("capability",scope.capabilityTags)||
        scope.searchText&&!text.some(t=>t&&norm(t).includes(norm(scope.searchText))))continue;
      summary.scopeMatched++;
      const reasons:string[]=[];
      if(!verified)reasons.push(conflicts.get(q.id)??"version_missing");
      if(v&&!v.answerText?.trim())reasons.push("missing_answer");
      if(v&&hasExcludedTag(anns,v.id,scope.excludedKnowledgeTags))reasons.push("excluded_knowledge_tag");
      if(verified&&scope.coveredPrerequisites!==undefined&&prereqs.some(t=>!scope.coveredPrerequisites!.includes(t)))
        reasons.push("beyond_covered_prerequisites");
      if(verified&&scope.lessonMode==="sync"&&scope.coveredPrerequisites===undefined&&prereqs.length)
        reasons.push("prerequisite_scope_unconfirmed");
      if(scope.focusTags.some(t=>!anns.some(a=>a.source==="teacher"&&a.dimension==="knowledge_point"&&norm(a.tag)===norm(t)))||
        scope.capabilityTags.some(t=>!anns.some(a=>a.source==="teacher"&&a.dimension==="capability"&&norm(a.tag)===norm(t))))
        reasons.push("selected_tag_unverified");
      const usable=reasons.length===0;if(usable)summary.usable++;
      if(!scope.usableOnly||usable)matching.push({id:q.id,status:{verified,usable,reasons,prerequisites:prereqs,submitted:0,graded:0,
        independentCorrect:0,promptedCorrect:0,actualUsage:0,sourceScopes:[...new Set(q.appearances.map(a=>a.material.usageScope))],level:q.level}});
    }
  }
  summary.knowledge=[...knowledge.values()].sort(byTag);
  summary.capability=[...capability.values()].sort(byTag);
  summary.coverage=[...coverage.values()].sort((a,b)=>b.count-a.count||a.knowledge.localeCompare(b.knowledge,"zh-CN")||a.capability.localeCompare(b.capability,"zh-CN"));
  if(rank)matching.sort((a,b)=>rank.get(a.id)!-rank.get(b.id)!);
  return {summary,scope,matching};
}

// The dashboard needs the same current-version checks without loading a page of question bodies.
export async function readPaperCatalogSummary(){
  return (await collectPaperCatalog({})).summary;
}
export async function readPaperCatalog(raw:unknown,offset:number){
  const {summary,scope,matching}=await collectPaperCatalog(raw);
  const skip=Number.isSafeInteger(offset)&&offset>=0?offset:0;
  const page=matching.slice(skip,skip+30),ids=page.map(x=>x.id);
  const [list,responses,usage]=await Promise.all([
    libraryList("ready","",0,ids),
    prisma.studentQuestionResponse.groupBy({by:["questionId","classification","outcome"],where:{...visibleResponses,
      questionId:{in:ids},submissionStatus:"submitted"},_count:{_all:true}}),
    prisma.questionUsageRecord.groupBy({by:["questionId"],where:{...liveUsage,questionId:{in:ids}},_count:{_all:true}}),
  ]);
  const status=new Map(page.map(p=>[p.id,p.status]));
  for(const r of responses){
    const s=status.get(r.questionId)!;s.submitted+=r._count._all;
    if(r.outcome!=="ungraded"){s.graded+=r._count._all;
      if(r.classification==="independent_correct")s.independentCorrect+=r._count._all;
      if(r.classification==="prompted_correct")s.promptedCorrect+=r._count._all;}
  }
  for(const u of usage)status.get(u.questionId)!.actualUsage=u._count._all;
  return {...list,total:matching.length,summary,scope,items:list.items.map(item=>({...item,catalog:status.get(item.id)}))};
}
