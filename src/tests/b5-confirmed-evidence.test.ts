import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { teacherCalibrationCandidate } from "@/config/evaluation";
import {
  confirmSchoolIdentity,confirmSchoolExam,revokeSchoolExam,listConfirmedSchoolFacts,
  confirmOpportunityWindow,previewOpportunityWindow,loadOpportunityRoster,revokeOpportunityWindow,
} from "@/services/evaluation/confirmed-evidence";
import { registerFormalScoringRules,activateScoringRule,submitFormalAssessmentCandidate,
  approveAssessmentCandidate,queryEffectiveStudentDimensions } from "@/services/evaluation/formal-assessment-service";
import { previewCandidate } from "@/services/evaluation/candidates";
import { runRegisteredB4ReportQuery } from "@/services/b4-ui/report-query-registry";
import { parseReportDefinition } from "@/lib/b4-ui/catalog";

const P="test-b5-evidence-";
const TEACHER={role:"teacher" as const,actorId:"example-teacher"};
const AGENT={role:"agent" as const,actorId:"example-agent"};
const NOW=new Date("2030-12-15T10:00:00Z");
const rules={...teacherCalibrationCandidate,version:"example-b5-confirmed-evidence-v1"};
async function seed() {
  const sem=await prisma.semester.create({data:{id:P+"sem",name:"合成学期",startDate:"2030-09-01",endDate:"2031-01-31"}});
  const cls=await prisma.class.create({data:{id:P+"class",semesterId:sem.id,code:P+"CLASS"}});
  const student=await prisma.student.create({data:{id:P+"s1",studentId:P+"S1",name:"张三",gender:"男"}});
  const other=await prisma.student.create({data:{id:P+"s2",studentId:P+"S2",name:"李四",gender:"女"}});
  await prisma.studentClassEnrollment.createMany({data:[student,other].map(s=>({studentId:s.id,semesterId:sem.id,classId:cls.id}))});
  const access={semesterId:sem.id,classIds:[cls.id],studentIds:[student.id]};
  return {sem,cls,student,other,access};
}
afterEach(async()=>{
  vi.useRealTimers();
  await prisma.scoringRuleActivation.deleteMany({where:{scopeKey:{in:["global",P+"scope"]}}});
  await prisma.eventAssessment.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.schoolExamResult.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.evaluationOpportunityWindow.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.studentSchoolIdentity.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.school.deleteMany({where:{region:{startsWith:P}}});
  await prisma.event.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.classSession.deleteMany({where:{id:{startsWith:P}}});
  await prisma.studentClassEnrollment.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.student.deleteMany({where:{id:{startsWith:P}}});
  await prisma.class.deleteMany({where:{id:{startsWith:P}}});
  await prisma.semester.deleteMany({where:{id:{startsWith:P}}});
});

describe("B5 confirmed school and independent observation facts",()=>{
  it("projects only verified comparable chemistry ranks, preserves unranked scores and corrections, enforces identity and actor scope",async()=>{
    vi.setSystemTime(NOW);
    const {student,other,access}=await seed();
    const identityInput={studentId:student.id,schoolName:"合成学校",region:P+"region",grade:"高二",
      administrativeClass:"合成行政班",effectiveFrom:"2030-09-01",effectiveThrough:"2031-07-01",evidenceRef:"example-roster"};
    await expect(confirmSchoolIdentity(prisma,identityInput,access,AGENT)).rejects.toThrow("仅教师");
    await expect(confirmSchoolIdentity(prisma,{...identityInput,studentId:other.id},access,TEACHER)).rejects.toThrow("超出授权");
    const identity=await confirmSchoolIdentity(prisma,identityInput,access,TEACHER);
    expect((await confirmSchoolIdentity(prisma,identityInput,access,TEACHER)).id).toBe(identity.id);
    await expect(confirmSchoolIdentity(prisma,{...identityInput,grade:"高三"},access,TEACHER)).rejects.toThrow("重叠");
    const rule=await registerFormalScoringRules(prisma,rules);
    const rank={studentId:student.id,identityId:identity.id,examKey:P+"rank1",expectedRevision:0,
      examDate:"2030-12-01",examType:"月考",subject:"化学",rank:10,participantCount:100,
      cohortScope:"school_grade",cohortKey:"example-same-grade",rankConvention:"原榜并列同名次",
      rawScore:80,rawMaxScore:100,evidenceRef:"example-rank-list"};
    await expect(confirmSchoolExam(prisma,{...rank,participantCount:1},access,TEACHER)).rejects.toThrow();
    await expect(confirmSchoolExam(prisma,{...rank,examDate:"2030-08-01"},access,TEACHER)).rejects.toThrow("有效期");
    await expect(confirmSchoolExam(prisma,rank,access,AGENT)).rejects.toThrow("仅教师");
    await confirmSchoolExam(prisma,rank,access,TEACHER);
    const query=()=>queryEffectiveStudentDimensions(prisma,{studentId:student.id,rulesId:rule.id,asOfMs:+NOW});
    const ext=async()=> (await query()).dimensions.find(d=>d.key==="external")!;
    expect((await ext()).status).toBe("published");
    const expected=rules.floor+(rules.curve.max-rules.floor)*(100-10)/(100-1);
    expect((await ext()).score).toBeCloseTo(expected,10);
    expect((await ext()).evidenceCount).toBe(1);
    await expect(confirmSchoolExam(prisma,rank,access,TEACHER)).rejects.toThrow("修订");
    await confirmSchoolExam(prisma,{...rank,expectedRevision:1,rank:20},access,TEACHER);
    expect((await ext()).score).toBeCloseTo(rules.floor+(rules.curve.max-rules.floor)*80/99,10);
    expect((await ext()).evidenceCount).toBe(1);
    // Different subject is preserved without contaminating chemistry.
    await confirmSchoolExam(prisma,{...rank,examKey:P+"other-subject",examDate:"2030-12-03",subject:"物理",rank:1},access,TEACHER);
    expect((await ext()).evidenceCount).toBe(1);
    // Incomparable cohort does not average into older school-grade ranks.
    await confirmSchoolExam(prisma,{...rank,examKey:P+"other-cohort",examDate:"2030-12-04",cohortScope:"administrative_class",
      cohortKey:"example-class",rank:2,participantCount:20},access,TEACHER);
    expect((await ext()).score).toBeCloseTo(rules.floor+(rules.curve.max-rules.floor)*18/19,10);
    expect((await ext()).evidenceCount).toBe(1);
    // Newest unranked result shows actual marks only, not an invented rank or stale earlier value.
    await confirmSchoolExam(prisma,{...rank,examKey:P+"unranked",examDate:"2030-12-06",
      rank:null,participantCount:null,cohortScope:null,cohortKey:null,rankConvention:null},access,TEACHER);
    expect((await ext()).score).toBeNull();
    expect((await ext()).explanation).toContain("无可靠排名");
    const facts=await listConfirmedSchoolFacts(prisma,student.id,NOW);
    expect(facts.exams.find(e=>e.examKey===P+"unranked")).toMatchObject({rawScore:80,rank:null});
    await revokeSchoolExam(prisma,{studentId:student.id,examKey:P+"unranked",expectedRevision:1,evidenceRef:"example-correction"},access,TEACHER);
    expect((await ext()).score).toBeCloseTo(rules.floor+(rules.curve.max-rules.floor)*18/19,10);
    const beforeMutation=await prisma.schoolExamResult.findMany({where:{studentId:student.id},orderBy:{id:"asc"}});
    // The SQLite adapter may translate trigger aborts to generic constraint errors.
    await expect(prisma.schoolExamResult.updateMany({where:{studentId:student.id},data:{rank:1}})).rejects.toThrow();
    expect(await prisma.schoolExamResult.findMany({where:{studentId:student.id},orderBy:{id:"asc"}})).toEqual(beforeMutation);
    const triggers=await prisma.$queryRaw<Array<{sql:string}>>`SELECT sql FROM sqlite_master WHERE type='trigger' AND name='school_exam_immutable'`;
    expect(triggers[0]?.sql).toContain("immutable school exam revision");
  });
  it("requires a complete independent opportunity window, counts observations once, blocks changed facts and revocation",async()=>{
    vi.setSystemTime(NOW);
    const {sem,cls,student,access}=await seed();
    const rule=await registerFormalScoringRules(prisma,rules);
    const sessions=await Promise.all(["2030-11-01","2030-11-08","2030-11-15","2030-11-22","2030-11-29"].map((date,i)=>
      prisma.classSession.create({data:{id:P+"session"+i,code:P+"SESSION"+i,semesterId:sem.id,classId:cls.id,semesterNumber:i+1,date}})));
    const events: Array<{id: string; sessionId: string}> = [];
    for(let i=0;i<3;i++) {
      const session=sessions[i===2?1:0]!;
      const e=await prisma.event.create({data:{id:P+"event"+i,studentId:student.id,sessionId:session.id,
        type:"课堂表现",description:"合成观察"+i,rawText:"合成事实",createdAt:new Date(session.date+"T09:00:00Z")}});
      events.push(e);
      const source={kind:"event" as const,id:e.id};
      const basis=await previewCandidate(prisma,{source,rulesId:rule.id,dimension:"ability"},access);
      const candidate=await submitFormalAssessmentCandidate(prisma,{source,rulesId:rule.id,dimension:"ability",
        expectedRevision:basis.expectedRevision,expectedSourceHash:basis.expectedSourceHash,signedGrade:4},access);
      await approveAssessmentCandidate(prisma,{assessmentId:candidate.id,approvalRef:"example-assessment"+i,actor:TEACHER});
    }
    // The existing attendance table's default true does not establish a complete opportunity.
    const query=()=>queryEffectiveStudentDimensions(prisma,{studentId:student.id,rulesId:rule.id,asOfMs:+NOW});
    const ability=async()=> (await query()).dimensions.find(d=>d.key==="ability")!;
    expect((await ability()).score).toBeNull();
    const scope={studentId:student.id,classId:cls.id,dimension:"ability",from:"2030-11-01",through:"2030-11-30"};
    const preview=await previewOpportunityWindow(prisma,scope,access,NOW);
    const entries=sessions.map((s,i)=>({sessionId:s.id,state:i<2?"observed":i===2?"unobserved":i===3?"excused":"not_assigned",
      episodeKeys:events.filter(e=>e.sessionId===s.id).map(e=>"event:"+e.id)}));
    const payload={...scope,expectedRevision:preview.expectedRevision,scopeFingerprint:preview.scopeFingerprint,
      previewFingerprint:preview.previewFingerprint,evidenceRef:"example-observation-notebook",complete:true,entries};
    await expect(confirmOpportunityWindow(prisma,payload,access,AGENT)).rejects.toThrow("仅教师");
    await expect(confirmOpportunityWindow(prisma,{...payload,entries:entries.slice(0,-1)},access,TEACHER)).rejects.toThrow("所有课次");
    await expect(confirmOpportunityWindow(prisma,{...payload,entries:entries.map((e,i)=>i===0?{...e,episodeKeys:["event:foreign"]}:e)},access,TEACHER)).rejects.toThrow("不匹配");
    const window=await confirmOpportunityWindow(prisma,payload,access,TEACHER);
    const roster=await loadOpportunityRoster(prisma,student.id,"ability",NOW);
    expect(roster?.roster).toHaveLength(5);
    expect(roster?.links.size).toBe(3);
    expect((await ability()).status).toBe("published");
    expect((await ability()).evidenceCount).toBe(3);
    expect((await ability()).explanation).toContain("2/3");
    expect((await ability()).score).toBeGreaterThan(0);
    // Relationship is a separate observation window, not a copy of learning ability.
    expect((await query()).dimensions.find(d=>d.key==="relationship")?.score).toBeNull();
    await activateScoringRule(prisma,{rulesId:rule.id,actor:TEACHER});
    const pop=await runRegisteredB4ReportQuery({queryId:"b4.pop.student_live",params:{
      semesterId:sem.id,classId:cls.id,studentId:student.id,from:"2030-11-01",through:"2030-11-30",
    }},access);
    expect(pop.queryId).toBe("b4.pop.student_live");
    expect(parseReportDefinition(pop.definition).ok).toBe(true);
    await prisma.event.update({where:{id:events[0]!.id},data:{description:"合成纠正"}});
    expect(await loadOpportunityRoster(prisma,student.id,"ability",NOW)).toBeNull();
    expect((await ability()).score).toBeNull();
    await expect(confirmOpportunityWindow(prisma,{...payload,expectedRevision:window.revision},access,TEACHER)).rejects.toThrow("已变化");
    await revokeOpportunityWindow(prisma,{studentId:student.id,dimension:"ability",expectedRevision:window.revision,evidenceRef:"example-revoke"},access,TEACHER);
    expect(await loadOpportunityRoster(prisma,student.id,"ability",NOW)).toBeNull();
  });
});
