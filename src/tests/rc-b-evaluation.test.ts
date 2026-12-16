import { compareContributions, readProfiles, readClassProfiles, readProfileResearch } from "@/services/evaluation/profile-summary";
import { afterEach,describe,expect,it,vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { productionCalibrationCandidate,dimensions } from "@/config/evaluation";
import { previewCandidate } from "@/services/evaluation/candidates";
import { registerFormalScoringRules,activateScoringRule,queryEffectiveStudentDimensions,submitFormalAssessmentCandidate,
  evaluateFormalSource,approveAssessmentCandidate } from "@/services/evaluation/formal-assessment-service";
import { confirmEpisodeIdentity,readIdentityFact,confirmCommunicationAssessment,filterEpisodeCandidates } from "@/services/evaluation/episode-identity";
import { previewOpportunityWindow,confirmOpportunityWindow,loadOpportunityRoster,revokeOpportunityWindow } from "@/services/evaluation/confirmed-evidence";
import { runScoringComparison } from "@/services/evaluation/scoring-comparison";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";
const P="test-rc-b-";
const teacher={role:"teacher" as const,actorId:"example-teacher"};
const agent={role:"agent" as const,actorId:"example-agent"};
const T=new Date("2030-12-15T10:00:00Z");
const RULE={...productionCalibrationCandidate,version:P+"baseline",production:{...productionCalibrationCandidate.production!,enabled:true,
  policies:productionCalibrationCandidate.production!.policies.map(p=>({...p,maxExtraWeightPerSession:.5}))}};
async function seed(){
  const sem=await prisma.semester.create({data:{id:P+"sem",name:"合成学期",startDate:"2030-09-01",endDate:"2031-01-31"}});
  const cls=await prisma.class.create({data:{id:P+"class",code:P+"CLASS",semesterId:sem.id}});
  const stu=await prisma.student.create({data:{id:P+"s",studentId:P+"S",name:"张三",gender:"男"}});
  await prisma.studentClassEnrollment.create({data:{studentId:stu.id,semesterId:sem.id,classId:cls.id}});
  const sessions=await Promise.all(["2030-12-01","2030-12-05","2030-12-09"].map((date,i)=>prisma.classSession.create({data:{
    id:P+"session"+i,code:P+"SESSION"+i,semesterId:sem.id,classId:cls.id,semesterNumber:i+1,date,
  }})));
  const q=await prisma.question.create({data:{id:P+"q",currentVersionId:P+"v",subject:"chemistry"}});
  const v=await prisma.questionVersion.create({data:{id:P+"v",questionId:q.id,versionNumber:1,changeKind:"initial_capture",
    stemText:"合成化学题",answerText:"合成答案",createdBy:"teacher"}});
  const access={semesterId:sem.id,classIds:[cls.id],studentIds:[stu.id]};
  const event=async(n:number,session=sessions[1]!)=>prisma.event.create({data:{id:P+"event"+n,studentId:stu.id,sessionId:session.id,
    type:"积极回答",description:"合成自主行为"+n,rawText:"合成事实"+n,createdAt:new Date(session.date+"T10:00:00Z")}});
  const response=async(n:number,session=sessions[0]!)=>prisma.studentQuestionResponse.create({data:{id:P+"response"+n,
    idempotencyKey:P+"attempt"+n,questionId:q.id,questionVersionId:v.id,studentId:stu.id,classId:cls.id,sessionId:session.id,
    occurredAt:session.date,submissionStatus:"submitted",assistLevel:"independent",outcome:"correct",classification:"independent_correct",
    createdAt:new Date(session.date+"T10:00:00Z"),updatedAt:new Date(session.date+"T10:00:00Z")}});
  return {sem,cls,stu,sessions,access,event,response};
}
afterEach(async()=>{
  vi.useRealTimers();
  await prisma.scoringRuleActivation.deleteMany({where:{rules:{version:{startsWith:P}}}});
  await prisma.scoringRuleActivationHistory.deleteMany({where:{rules:{version:{startsWith:P}}}});
  await prisma.eventAssessment.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.communicationAssessment.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.evaluationEpisodeLink.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.evaluationOpportunityWindow.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.communication.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.studentQuestionResponse.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.event.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.classSession.deleteMany({where:{id:{startsWith:P}}});
  await prisma.studentClassEnrollment.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.student.deleteMany({where:{id:{startsWith:P}}});
  await prisma.class.deleteMany({where:{id:{startsWith:P}}});
  await prisma.semester.deleteMany({where:{id:{startsWith:P}}});
  await prisma.questionVersion.deleteMany({where:{questionId:{startsWith:P}}});
  await prisma.question.deleteMany({where:{id:{startsWith:P}}});
});
describe("RC B1-B4 real evaluation production",()=>{
  it("auto-posts only authorized routine facts; exact provenance, bounded override, risk and cumulative gates",async()=>{
    vi.setSystemTime(T);
    const s=await seed(),rule=await registerFormalScoringRules(prisma,RULE);
    const r=await s.response(1),r2=await s.response(2);
    const selector=async(kind:"event"|"question_response",id:string,dimension:typeof dimensions[number])=>{
      const key={source:{kind,id},rulesId:rule.id,dimension};return {...key,...await previewCandidate(prisma,key,s.access)};
    };
    const first={...await selector("question_response",r.id,"internal"),method:"deterministic"};
    await expect(evaluateFormalSource(prisma,first,s.access,agent)).rejects.toThrow("未开启");
    await activateScoringRule(prisma,{rulesId:rule.id,actor:teacher});
    const a=await evaluateFormalSource(prisma,first,s.access,agent);
    expect(a.status).toBe("effective");expect(a.signedGrade).toBe(2);expect(a.approvalRef).toContain("rule-authorization:");
    const b=await evaluateFormalSource(prisma,{...await selector("question_response",r2.id,"internal"),method:"deterministic"},s.access,agent);
    expect(b.status).toBe("effective"); // distinct stable attempts may both count
    await expect(evaluateFormalSource(prisma,first,s.access,agent)).rejects.toThrow("修订");
    const llm=async(n:number,more:Record<string,unknown>={})=>{
      const e=await s.event(n),payload={...await selector("event",e.id,"initiative"),method:"llm",teacherAcknowledgedExternalProcessing:true};
      return evaluateFormalSource(prisma,payload,s.access,teacher,async()=>({model:"example-local-model",result:{
        grade:2,multiplier:1.4,confidence:.99,reason:"合成规则明确行为",quote:e.description,conflict:false,...more}}));
    };
    const x=await llm(1);
    expect(x.status).toBe("effective");expect(x.effectiveMultiplier).toBe(1.4);
    expect(JSON.parse(x.productionJson!)).toMatchObject({method:"llm",model:"example-local-model",evidenceMatched:true,quoteLocator:{offset:0}});
    const projection=await queryEffectiveStudentDimensions(prisma,{studentId:s.stu.id,asOfMs:+T,includeTrace:true});
    const profile = (await readProfiles(prisma, [s.stu.id])).get(s.stu.id)!;
    expect(profile).toEqual({ ruleVersion: projection.ruleVersion, dimensions: projection.dimensions });
    const cohort = (await readClassProfiles(prisma, s.sem.id, [s.cls.id])).get(s.cls.id)!;
    expect(cohort.ruleVersion).toBe(profile.ruleVersion);
    expect(cohort.dimensions).toHaveLength(6);
    for (const d of profile.dimensions) {
      const valid = d.status === "published";
      expect(cohort.dimensions.find(row => row.key === d.key)).toMatchObject({
        eligible: 1, covered: valid ? 1 : 0, mean: valid ? d.score : null,
      });
    }
    const research = await readProfileResearch(prisma, s.stu.id, +T);
    expect(research).toMatchObject({ ruleVersion: rule.version, beforeRuleVersion: null, beforeReadFailed: false });
    const initiative = research.dimensions.find(row => row.key === "initiative");
    expect(initiative?.replay?.rows[0]?.assessment).toMatchObject({
      event: { description: "合成自主行为1", rawText: "合成事实1" },
      rationale: "合成规则明确行为",
      effectiveMultiplier: 1.4,
    });
    expect(initiative?.difference).toBeNull();
    const internal = research.dimensions.find(row => row.key === "internal");
    expect(internal?.replay?.rows.map(row => row.assessment?.response?.id)).toEqual(expect.arrayContaining([r.id, r2.id]));
    expect(projection.traces?.initiative?.result?.contributions[0]?.weight).toBeCloseTo(1.4*2**(-((+T-Date.parse("2030-12-05T23:59:59.999Z"))/86400000)/28),10);
    const over=await llm(2);expect(over.status).toBe("pending");
    await expect(approveAssessmentCandidate(prisma,{assessmentId:over.id,approvalRef:"example",actor:teacher})).rejects.toThrow("累计");
    await expect(approveAssessmentCandidate(prisma,{assessmentId:over.id,approvalRef:"example",effectiveMultiplier:1,actor:agent})).rejects.toThrow("仅教师");
    await approveAssessmentCandidate(prisma,{assessmentId:over.id,approvalRef:"example",effectiveMultiplier:1,effectiveReason:"改回默认",actor:teacher});
    expect((await llm(3,{grade:-2,multiplier:1})).status).toBe("pending");
    expect((await llm(4,{confidence:.5,multiplier:1})).status).toBe("pending");
    expect((await llm(5,{quote:"不存在的引文",multiplier:1})).status).toBe("pending");
    const invalid=await llm(6,{multiplier:2});expect(invalid.status).toBe("pending");
    await expect(approveAssessmentCandidate(prisma,{assessmentId:invalid.id,approvalRef:"example",actor:teacher})).rejects.toThrow("倍率");
    await approveAssessmentCandidate(prisma,{assessmentId:invalid.id,approvalRef:"example",effectiveMultiplier:1,actor:teacher});
    const e=await s.event(7),candidate=await submitFormalAssessmentCandidate(prisma,{...await selector("event",e.id,"initiative"),
      signedGrade:2,proposedMultiplier:1.2,overrideRationale:"合成候选"},s.access);
    expect(candidate.status).toBe("pending");
    await prisma.event.update({where:{id:e.id},data:{description:"合成来源更正"}});
    await expect(approveAssessmentCandidate(prisma,{assessmentId:candidate.id,approvalRef:"example",actor:teacher})).rejects.toThrow("失效");
    const stale=await s.event(8);
    const request={...await selector("event",stale.id,"initiative"),method:"llm"};
    const evaluator=vi.fn(async()=>{throw new Error("unexpected model call");});
    await expect(evaluateFormalSource(prisma,request,s.access,teacher,evaluator)).rejects.toThrow("外发");
    await expect(evaluateFormalSource(prisma,{...request,teacherAcknowledgedExternalProcessing:true},
      s.access,agent,evaluator)).rejects.toThrow("仅教师本人");
    expect(evaluator).not.toHaveBeenCalled();
  });
  it("freezes same-data comparison and records actual activation history/rollback without rewriting grades",async()=>{
    vi.setSystemTime(T);
    const s=await seed(),base=await registerFormalScoringRules(prisma,RULE);
    const exp=await registerFormalScoringRules(prisma,{...RULE,version:P+"experiment",policies:{...RULE.policies,
      initiative:{...RULE.policies.initiative,gain:2}}});
    const e=await s.event(1);
    for(const dimension of ["initiative","internal","compliance"] as const){
      const key={source:{kind:"event" as const,id:e.id},rulesId:base.id,dimension};
      const c=await submitFormalAssessmentCandidate(prisma,{...key,...await previewCandidate(prisma,key,s.access),signedGrade:2},s.access);
      await approveAssessmentCandidate(prisma,{assessmentId:c.id,approvalRef:"example",actor:teacher});
    }
    const start=await activateScoringRule(prisma,{rulesId:base.id,actor:teacher});
    vi.setSystemTime(new Date(+T+86400000));
    const second=await activateScoringRule(prisma,{rulesId:exp.id,actor:teacher});
    expect((await queryEffectiveStudentDimensions(prisma,{studentId:s.stu.id,asOfMs:+start.activatedAt})).rulesId).toBe(base.id);
    const req={baselineRulesId:base.id,experimentRulesId:exp.id,studentId:s.stu.id,classId:s.cls.id,scope:"current_class",
      asOfMs:+second.activatedAt,previousAsOfMs:+start.activatedAt};
    const before=await prisma.eventAssessment.findMany({where:{studentId:s.stu.id},orderBy:{id:"asc"}});
    const result=await runScoringComparison(prisma,req,s.access);
    expect(result.inputFingerprint).toBe(canonicalSha256(result.input));
    const comparison=result.records[0]!.comparisons.find(c=>c.dimension==="initiative")!;
    expect(comparison.ruleDelta).toBeGreaterThan(0);expect(comparison.timeDecayDelta).toBeLessThan(0);
    expect(comparison.evidenceOrRevisionDelta).toBeCloseTo(0,10);
    expect(result.records[0]!.participation.factor).not.toBeNull();
    expect(await prisma.eventAssessment.findMany({where:{studentId:s.stu.id},orderBy:{id:"asc"}})).toEqual(before);
    expect(await prisma.eventAssessment.count({where:{rulesId:exp.id,studentId:s.stu.id}})).toBe(0);
    vi.setSystemTime(new Date(+T+2*86400000));
    await activateScoringRule(prisma,{rulesId:base.id,actor:teacher,note:"合成回滚"});
    expect((await queryEffectiveStudentDimensions(prisma,{studentId:s.stu.id})).rulesId).toBe(base.id);
    expect(await prisma.scoringRuleActivationHistory.count({where:{rulesId:{in:[base.id,exp.id]}}})).toBe(3);
  });
  it("holds ambiguous cross-source facts, deduplicates confirmed behavior, seals multi-window coverage and actual communication time",async()=>{
    vi.setSystemTime(T);
    const s=await seed(),rule=await registerFormalScoringRules(prisma,RULE);
    const event=await s.event(1,s.sessions[0]!),response=await s.response(1,s.sessions[0]!);
    for(const source of [{kind:"event" as const,id:event.id},{kind:"question_response" as const,id:response.id}]){
      const key={source,rulesId:rule.id,dimension:"initiative" as const};
      const c=await submitFormalAssessmentCandidate(prisma,{...key,...await previewCandidate(prisma,key,s.access),signedGrade:2},s.access);
      await approveAssessmentCandidate(prisma,{assessmentId:c.id,approvalRef:"example",actor:teacher});
    }
    const dim=async()=> (await queryEffectiveStudentDimensions(prisma,{studentId:s.stu.id,rulesId:rule.id,includeTrace:true})).dimensions.find(d=>d.key==="initiative")!;
    expect((await dim()).status).toBe("provisional");
    const members=await Promise.all([{kind:"event" as const,id:event.id},{kind:"question_response" as const,id:response.id}]
      .map(async source=>{const f=(await readIdentityFact(prisma,source,T))!;return {key:f.key,hash:f.hash};}));
    const link={studentId:s.stu.id,groupKey:P+"group",expectedRevision:0,status:"confirmed",canonicalKey:"question_response:"+response.id,members,evidenceRef:"example-reviewed"};
    await expect(confirmEpisodeIdentity(prisma,link,s.access,agent)).rejects.toThrow("仅教师");
    await confirmEpisodeIdentity(prisma,link,s.access,teacher);
    expect((await dim()).evidenceCount).toBe(1);
    await prisma.event.update({where:{id:event.id},data:{description:"合成来源变化"}});
    expect((await dim()).status).toBe("provisional");
    expect(filterEpisodeCandidates([{key:"a",source:"event",sessionId:"s",anchor:"same"},{key:"b",source:"event",sessionId:"s",anchor:"same"}],
      {blocked:new Set(),canonical:new Map(),distinct:new Map()}).uncertain).toEqual(["a","b"]);
    const windows:Array<{id:string;revision:number}>=[];
    for(let i=0;i<2;i++){
      const session=s.sessions[i+1]!,actualDay=i===0?"2030-12-06":"2030-12-10";
      const c=await prisma.communication.create({data:{id:P+"comm"+i,studentId:s.stu.id,sessionId:session.id,target:"家长",
        summary:"合成真实沟通"+i,occurredAt:actualDay,createdAt:new Date(actualDay+"T09:00:00Z")}});
      const f=(await readIdentityFact(prisma,{kind:"communication",id:c.id},T))!;
      await confirmCommunicationAssessment(prisma,{studentId:s.stu.id,communicationId:c.id,rulesId:rule.id,expectedRevision:0,
        expectedSourceHash:f.hash,grade:3,status:"confirmed",evidenceRef:"example-communication"},s.access,teacher);
      const scope={studentId:s.stu.id,classId:s.cls.id,dimension:"relationship",from:session.date,through:actualDay};
      const preview=await previewOpportunityWindow(prisma,scope,s.access,T);
      const w=await confirmOpportunityWindow(prisma,{...scope,expectedRevision:preview.expectedRevision,scopeFingerprint:preview.scopeFingerprint,
        previewFingerprint:preview.previewFingerprint,evidenceRef:"example-window",complete:true,
        entries:[{sessionId:session.id,state:"observed",episodeKeys:[f.key],basicFulfilled:i===0,basicCriteriaRef:"example-standard",
          specialReviewComplete:true,specialTasks:[{taskKey:P+"task"+i,criteria:"核对合成专项问题",dueOn:actualDay,
            state:i===0?"fulfilled":"unfulfilled",episodeKeys:i===0?[f.key]:[],evidenceRef:"example-special"}]}]},s.access,teacher);
      windows.push(w);
    }
    const roster=await loadOpportunityRoster(prisma,s.stu.id,"relationship",T);
    expect(roster?.roster).toHaveLength(2);expect(roster?.metrics.observation.value).toBe(1);
    expect(roster?.metrics.basicFulfillment.value).toBe(.5);expect(roster?.metrics.special.value).toBe(.5);
    const projected=await queryEffectiveStudentDimensions(prisma,{studentId:s.stu.id,rulesId:rule.id,includeTrace:true});
    const trace=projected.traces?.relationship?.result;
    if(!trace)throw new Error("missing relationship replay trace");
    expect(trace.episodes).toBe(2);
    expect(trace.contributions.map(c=>c.time).sort()).toEqual(["2030-12-06","2030-12-10"].map(d=>Date.parse(d+"T23:59:59.999Z")));
    await revokeOpportunityWindow(prisma,{studentId:s.stu.id,dimension:"relationship",windowId:windows[0]!.id,
      expectedRevision:windows[0]!.revision,evidenceRef:"example-withdraw"},s.access,teacher);
    expect((await loadOpportunityRoster(prisma,s.stu.id,"relationship",T))?.roster).toHaveLength(1);
    await prisma.communication.update({where:{id:P+"comm1"},data:{summary:"合成纠正"}});
    expect(await loadOpportunityRoster(prisma,s.stu.id,"relationship",T)).toBeNull();
  });
});

it("七日贡献分解包含新增、同源变化和已退出负向证据", () => {
  const delta = compareContributions(
    [{key:"old", contribution:2}, {key:"new", contribution:5}],
    [{key:"old", contribution:3}, {key:"gone", contribution:-2}],
  );
  expect(delta).toEqual({added:5, retained:-1, removed:2});
});
