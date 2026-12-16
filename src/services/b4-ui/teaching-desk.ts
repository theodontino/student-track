import type { PrismaClient } from "@/generated/prisma/client";
import { ServiceError } from "@/services/service-error";
import { comparableChemistryExams,loadOpportunityRoster } from "@/services/evaluation/confirmed-evidence";
import { currentPolicy } from "@/services/evaluation/teaching-decisions";

export async function teachingDesk(db:PrismaClient,semesterId:string,classId:string,studentId:string){
  const asOf=new Date();
  const scope={semesterId,classId};
  const member=await db.studentClassEnrollment.findFirst({where:{...scope,studentId,class:{deletedAt:null},semester:{deletedAt:null}},
    select:{student:{select:{name:true,studentId:true}},rosterStatus:true}});
  if(!member)throw new ServiceError("学生与学期班级不匹配",403);
  const [sessions,events,answers,feedback,traits,school,observation,relationship,commitments]=await Promise.all([
    db.classSession.findMany({where:scope,orderBy:[{date:"desc"},{code:"desc"}],select:{date:true,id:true,code:true,displayLabel:true,
      commonMaterialConfirmedAt:true,transcriptFactsSnapshot:true,_count:{select:{events:true,recordings:true,questionResponses:true,feedbackPlans:true}}}}),
    db.event.findMany({where:{studentId,session:scope},select:{id:true,sessionId:true,type:true,description:true,recordingId:true,audioOffsetMs:true,
      session:{select:{date:true,code:true}}},orderBy:[{session:{date:"desc"}},{id:"asc"}]}),
    db.studentQuestionResponse.findMany({where:{studentId,classId,session:scope},orderBy:[{occurredAt:"desc"},{createdAt:"desc"},{id:"desc"}],
      select:{id:true,sessionId:true,occurredAt:true,questionId:true,questionVersionId:true,submissionStatus:true,assistLevel:true,outcome:true,
        questionVersion:{select:{stemText:true,annotations:{where:{isActive:true},select:{dimension:true,tag:true,source:true}}}}}}),
    db.feedbackPlanItem.findMany({where:{plan:{semesterId,archivedAt:null},OR:[{classId},{classId:null,plan:{classId}}],studentId:{not:null},status:"needs_review",finalTextHash:{not:null}},
      select:{id:true,itemRevision:true,finalTextHash:true,finalText:true,student:{select:{name:true}},plan:{select:{displayName:true,id:true}}},orderBy:{updatedAt:"desc"}}),
    db.teachingDecision.findMany({where:{kind:"trait",scopeKey:{startsWith:JSON.stringify([studentId]).slice(0,-1)+","}},orderBy:{revision:"desc"}}),
    db.studentSchoolIdentity.findMany({where:{studentId},select:{grade:true,administrativeClass:true,effectiveFrom:true,effectiveThrough:true,school:{select:{name:true}}}}),
    loadOpportunityRoster(db,studentId,"ability",asOf),loadOpportunityRoster(db,studentId,"relationship",asOf),
    db.teachingCommitment.findMany({where:{student:{enrollments:{some:{...scope,rosterStatus:"ACTIVE"}}},status:{in:["active","overdue","partial_delivered"]}},
      select:{studentId:true,action:true,dueDate:true,id:true}}),
  ]);
  const [tasks,approved,roster]=await Promise.all([
    db.teacherTask.findMany({where:{classId,status:"pending"},select:{action:true,id:true,dueDate:true,studentId:true}}),
    db.feedbackPlanItem.findMany({where:{plan:{semesterId,archivedAt:null},OR:[{classId},{classId:null,plan:{classId}}],studentId:{not:null},
      status:{in:["approved","exported"]},approvedAt:{not:null}},select:{id:true,student:{select:{name:true}},planId:true,approvedAt:true,
      finalTextHash:true,finalText:true},orderBy:{approvedAt:"desc"},take:100}),
    db.studentClassEnrollment.findMany({where:{...scope,rosterStatus:"ACTIVE"},select:{studentId:true}}),
  ]);
  const changes=[];
  for(const r of roster){
    const {comparable}=await comparableChemistryExams(db,r.studentId,asOf);
    if(comparable.length>=2)changes.push({studentId:r.studentId,pair:comparable.slice(0,2).reverse().map(e=>({
      examDate:e.examDate,rank:e.rank,participants:e.participantCount,ref:e.evidenceRef,examType:e.examType}))});
  }
  const jobs=sessions.map(s=>"lesson:"+s.id);
  const [decisions,plans]=await Promise.all([
    db.teachingDecision.findMany({where:{OR:[{kind:"policy",scopeKey:classId},{kind:"lesson",scopeKey:{in:sessions.map(s=>s.id)}}]},orderBy:{revision:"desc"}}),
    db.agentCheckpoint.findMany({where:{jobId:{in:jobs}},select:{jobId:true,revision:true,snapshot:true},orderBy:{revision:"desc"}}),
  ]);
  const policies=decisions.filter(d=>d.kind==="policy").map(d=>({revision:d.revision,...JSON.parse(d.factsJson).request}));
  const seen=new Set<string>();
  const latest=answers.filter(a=>{const k=JSON.stringify([a.sessionId,a.questionId]);if(seen.has(k))return false;seen.add(k);return true;});
  return {asOf:asOf.toISOString(),tasks,approved,changes,member,school,policies,events,feedback,commitments,
    currentPolicy:await currentPolicy(db,classId,asOf.toISOString().slice(0,10)),
    traits:traits.map(t=>({revision:t.revision,...JSON.parse(t.factsJson).request})),
    observations:[observation,relationship].map(r=>r?{metrics:r.metrics,windows:r.windows}:null),
    answers:latest,submitted:latest.filter(a=>a.submissionStatus==="submitted").length,
    missing:latest.filter(a=>a.submissionStatus==="missing").length,
    independent:latest.filter(a=>a.submissionStatus==="submitted"&&a.assistLevel==="independent").length,
    prompted:latest.filter(a=>a.submissionStatus==="submitted"&&a.assistLevel==="prompted").length,
    sessions:sessions.map(({transcriptFactsSnapshot,...session})=>{
      const version=plans.find(p=>p.jobId==="lesson:"+session.id);
      const approved=decisions.find(d=>d.kind==="lesson"&&d.scopeKey===session.id);
      const saved=version?JSON.parse(version.snapshot).lesson:null;
      return {...session,actual:!!transcriptFactsSnapshot,minutes:saved?.brief?.minutes??null,walk:saved?.walkMinutes??null,
        revision:version?.revision??0,decision:approved?.revision??0,approved:approved?JSON.parse(approved.factsJson).request.revision:null};
    })};
}
