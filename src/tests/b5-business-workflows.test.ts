import { afterEach,describe,expect,it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createRenewalCycle,previewRenewalCycle,readRenewalCycles,reviseRenewalRecord,reviseRenewalTarget,
  reviseTeachingWork,listTeachingWork,readClassBusinessOverview } from "@/services/evaluation/business-workflows";
import { queryOutlinerLiveFeed } from "@/services/b4-ui/workspace-state-service";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { runAgentOperation } from "@/services/agent-workflow-service";
const P="test-b5-business-";
const teacher={role:"teacher" as const,actorId:"example-teacher"};
const agent={role:"agent" as const,actorId:"example-agent"};
async function seed(){
  const semester=await prisma.semester.create({data:{id:P+"sem",name:"合成学期",startDate:"2026-09-01",endDate:"2027-01-31"}});
  const classes=await Promise.all(["a","b"].map(k=>prisma.class.create({data:{id:P+k,semesterId:semester.id,code:P+k}})));
  const students=await Promise.all(["s1","s2","s3"].map((k,i)=>prisma.student.create({data:{id:P+k,studentId:P+k,name:["张三","李四","王五"][i]!,gender:"未知"}})));
  await prisma.studentClassEnrollment.createMany({data:students.map((s,i)=>({studentId:s.id,semesterId:semester.id,classId:classes[i===2?1:0]!.id}))});
  return {semester,a:classes[0]!,b:classes[1]!,s1:students[0]!,s2:students[1]!,s3:students[2]!};
}
afterEach(async()=>{
  await prisma.renewalTargetRevision.deleteMany({where:{cycle:{semesterId:{startsWith:P}}}});
  await prisma.renewalRecord.deleteMany({where:{cycle:{semesterId:{startsWith:P}}}});
  await prisma.renewalCycle.deleteMany({where:{semesterId:{startsWith:P}}});
  await prisma.teachingWorkRecord.deleteMany({where:{studentId:{startsWith:P}}});
  await prisma.studentClassEnrollment.deleteMany({where:{semesterId:{startsWith:P}}});
  await prisma.student.deleteMany({where:{id:{startsWith:P}}});
  await prisma.class.deleteMany({where:{id:{startsWith:P}}});
  await prisma.semester.deleteMany({where:{id:{startsWith:P}}});
});
describe("B5 business workflows",()=>{
  it("freezes renewal membership, separates intent from payment and records denominator/target changes",async()=>{
    const {semester,a,b,s1,s2}=await seed();
    const preview=await previewRenewalCycle(prisma,{semesterId:semester.id,classIds:[a.id]});
    const input={semesterId:semester.id,classIds:[a.id],requestKey:P+"cycle",name:"合成续班",
      startsOn:"2026-12-01",endsOn:"2027-01-15",targetCount:2,rosterFingerprint:preview.rosterFingerprint};
    await expect(createRenewalCycle(prisma,input,agent)).rejects.toThrow("仅教师");
    const cycle=await createRenewalCycle(prisma,input,teacher);
    expect((await createRenewalCycle(prisma,input,teacher)).id).toBe(cycle.id);
    const revise=(studentId:string,expectedRevision:number,changes:Record<string,unknown>)=>reviseRenewalRecord(prisma,{
      cycleId:cycle.id,studentId,expectedRevision,changeReason:"合成事实核对",...changes},teacher);
    await revise(s1.id,1,{intent:"intends_to_renew",intentRef:"example-parent-intent"});
    const read=async()=> (await readRenewalCycles(prisma,semester.id,a.id))[0]!;
    expect((await read()).totals).toMatchObject({eligible:2,paid:0,intends:1,unknownPayment:2});
    await expect(revise(s1.id,2,{paymentStatus:"confirmed_paid"})).rejects.toThrow("依据");
    await revise(s1.id,2,{paymentStatus:"confirmed_paid",paymentRef:"example-payment-proof"});
    await expect(revise(s1.id,3,{included:false})).rejects.toThrow("成交");
    await prisma.studentClassEnrollment.update({where:{studentId_semesterId:{studentId:s1.id,semesterId:semester.id}},data:{classId:b.id}});
    expect((await read()).classTotals).toMatchObject({eligible:2,paid:1});
    const next=await previewRenewalCycle(prisma,{semesterId:semester.id,classIds:[b.id]});
    await expect(createRenewalCycle(prisma,{...input,requestKey:P+"other",classIds:[b.id],rosterFingerprint:next.rosterFingerprint},teacher)).rejects.toThrow("重叠周期");
    await revise(s2.id,1,{included:false});
    expect((await read()).totals).toMatchObject({eligible:1,paid:1});
    await reviseRenewalTarget(prisma,{cycleId:cycle.id,expectedRevision:0,targetCount:1,reason:"合成目标调整"},teacher);
    expect(await read()).toMatchObject({initialTargetCount:2,targetCount:1,targetRevision:1,remainingTarget:0});
    await expect(reviseRenewalTarget(prisma,{cycleId:cycle.id,expectedRevision:0,targetCount:1,reason:"过期修订"},teacher)).rejects.toThrow("修订");
    expect((await read()).history).toHaveLength(5);
  });
  it("keeps real independent tutoring separate from enrollment and confirms interventions in stages",async()=>{
    const {semester,a,s1}=await seed();
    const count=await prisma.classSession.count({where:{semesterId:semester.id}});
    const independent={workKey:P+"tutor",semesterId:semester.id,studentId:s1.id,kind:"independent_teaching",
      status:"closed",title:"合成一对一",plan:"真实独立辅导事实",expectedRevision:0,changeReason:"教师核对",
      actualStart:"2026-11-01T09:00:00Z",actualEnd:"2026-11-01T10:00:00Z",executionRef:"example-tutor-notes"};
    await expect(reviseTeachingWork(prisma,independent,agent)).rejects.toThrow("Agent");
    await reviseTeachingWork(prisma,independent,teacher);
    expect(await prisma.classSession.count({where:{semesterId:semester.id}})).toBe(count);
    expect(await prisma.studentClassEnrollment.count({where:{semesterId:semester.id,studentId:s1.id,classId:a.id}})).toBe(1);
    const proposal=AgentOperationSchema.parse({operation:"b5_propose_intervention",semesterId:semester.id,classId:a.id,
      studentId:s1.id,workKey:P+"work",title:"合成专项干预",plan:"练习并复查",dueAt:"2026-12-25T09:00:00Z"});
    const candidate=await runAgentOperation(proposal);
    expect(candidate.state).toBe("needs_attention");
    await runAgentOperation(proposal);
    const feed=await queryOutlinerLiveFeed(prisma,20);
    expect(feed.independent_interventions.some(w=>w.title.includes("合成专项干预")&&w.manualBlocked)).toBe(true);
    const base={semesterId:semester.id,studentId:s1.id,workKey:P+"work",kind:"intervention",title:"合成专项干预",
      plan:"练习并复查",changeReason:"教师复核",dueAt:"2026-12-25T09:00:00Z"};
    const revision=(n:number,status:string,more:Record<string,unknown>={})=>reviseTeachingWork(prisma,{...base,expectedRevision:n,status,...more},teacher);
    await expect(revision(1,"closed")).rejects.toThrow();
    await revision(1,"planned");
    await revision(2,"in_progress",{actualStart:"2026-11-02T09:00:00Z"});
    const execution={actualStart:"2026-11-02T09:00:00Z",actualEnd:"2026-11-02T10:00:00Z",executionRef:"example-intervention"};
    await revision(3,"awaiting_review",execution);
    await expect(revision(4,"closed",execution)).rejects.toThrow("评估");
    await revision(4,"closed",{...execution,reviewRef:"example-review",outcome:"合成复查结果"});
    expect((await queryOutlinerLiveFeed(prisma,20)).independent_interventions.some(w=>w.title.includes("合成专项干预"))).toBe(false);
    const work=await listTeachingWork(prisma,semester.id,s1.id,a.id);
    expect(work.current).toHaveLength(2);
    expect(work.history).toHaveLength(6);
    const overview=await readClassBusinessOverview(prisma,semester.id,a.id);
    expect(overview.rosterCount).toBe(2);
    expect(overview.dimensions.every(d=>d.eligible===2&&d.covered<=2)).toBe(true);
  });
});

it("limits class policy to the reviewed revision, effective dates and class",async()=>{
  const {semester,a,b}=await seed();
  const {freezePersistedApprovalBatch,decideApprovalBatch}=await import("@/services/evaluation/formal-approval-service");
  const {currentPolicy}=await import("@/services/evaluation/teaching-decisions");
  const payload={kind:"policy",semesterId:semester.id,classId:a.id,expectedRevision:0,
    goal:"独立完成",denominator:"在读全班",method:"分层练习",constraint:"先备核实",excluded:["示例"],
    start:"2026-10-01",end:"2026-11-30",review:"2026-11-01",enabled:true};
  const batch=await freezePersistedApprovalBatch(prisma,{batchType:"teaching_decision",title:"合成政策",
    items:[{itemId:P+"policy",summary:"合成政策",payload}]},teacher);
  const ref={batchId:batch.id,expectedBatchHash:batch.batchHash};
  await decideApprovalBatch(prisma,{...ref,decision:"approve",actor:teacher});
  expect(await currentPolicy(prisma,a.id,payload.start)).toBeNull();
  await runAgentOperation({operation:"rc_execute_approved",...ref,executionKey:P+"activate-policy"});
  expect(await currentPolicy(prisma,a.id,payload.start)).toMatchObject({goal:payload.goal,revision:1});
  expect(await currentPolicy(prisma,b.id,payload.start)).toBeNull();
  expect(await currentPolicy(prisma,a.id,"2026-12-01")).toBeNull();
  await prisma.teachingDecision.deleteMany({where:{batchId:batch.id}});
});
