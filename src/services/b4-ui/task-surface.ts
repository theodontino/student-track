import type {PrismaClient} from "@/generated/prisma/client";
import {afterClassOps} from "@/lib/contracts/after-class-ops";

const schema = afterClassOps.find(op => op.shape.operation.value === "save_checkpoint")!;
function decode(value:string) {
  try {
    const result = schema.parse({operation:"save_checkpoint",jobId:"read",requestKey:"read",expectedRevision:0,snapshot:JSON.parse(value)});
    return result.operation === "save_checkpoint" ? result.snapshot : null;
  } catch { return null; }
}

export async function checkpointIndex(db:PrismaClient,limit=50) {
  const groups=await db.agentCheckpoint.groupBy({
    by:["jobId"], where:{NOT:[{jobId:{startsWith:"lesson:"}},{jobId:{startsWith:"lesson-review:"}}]},
    _max:{revision:true,createdAt:true},orderBy:[{_max:{createdAt:"desc"}},{jobId:"asc"}],take:limit,
  });
  if(!groups.length)return [];
  const rows=await db.agentCheckpoint.findMany({where:{OR:groups.map(g=>({jobId:g.jobId,revision:g._max.revision!}))},orderBy:{createdAt:"desc"}});
  return rows.map(row=>{
    const snap=decode(row.snapshot);
    const done=snap?.results.filter(i=>i.status==="completed").length??0;
    const meta=!snap?"记录不可读":snap.results.some(i=>i.status==="verify_receipt")?"核对回执":snap.questions.length?"待指导":snap.results.some(i=>i.status==="failed")?"有失败项":snap.results.length?`已记录 ${done}/${snap.results.length}`:"已交接";
    return {id:row.jobId,title:snap?.goal??"任务记录",meta,revision:row.revision,at:row.createdAt.getTime(),blocked:!snap||!!snap.questions.length||snap.results.some(i=>i.status==="failed"||i.status==="verify_receipt")};
  });
}

export async function readTask(db:PrismaClient,id:string,revision?:number) {
  if(!id||/^lesson(-review)?:/i.test(id))return null;
  const row=await db.agentCheckpoint.findFirst({where:{jobId:id,revision},orderBy:{revision:"desc"}});
  if(!row)return null;
  const snapshot=decode(row.snapshot);
  if(!snapshot)return null;
  const [sessions,plans,latest,feedback]=await Promise.all([
    db.classSession.findMany({where:{id:{in:snapshot.sessionIds},semester:{deletedAt:null},OR:[{classId:null},{class:{deletedAt:null}}]},select:{id:true,classId:true,semesterId:true,date:true,code:true,displayLabel:true,class:{select:{name:true}},_count:{select:{events:true,recordings:true,questionResponses:true,stepBridgeTransfers:{where:{direction:"from_step"}},feedbackIntakeRuns:true}}}}),
    db.feedbackPlan.findMany({where:{id:{in:snapshot.planIds},semester:{deletedAt:null},archivedAt:null,OR:[{classId:null},{class:{deletedAt:null}}]},select:{id:true,displayName:true,semesterId:true,classId:true}}),
    db.agentCheckpoint.findFirst({where:{jobId:id},orderBy:{revision:"desc"},select:{revision:true}}),
    db.feedbackPlanItem.findMany({where:{id:{in:snapshot.results.filter(i=>i.kind==="feedback_item").map(i=>i.ref)},planId:{in:snapshot.planIds},plan:{archivedAt:null,semester:{deletedAt:null},OR:[{classId:null},{class:{deletedAt:null}}]}},select:{id:true,student:{select:{name:true}},planId:true,itemRevision:true,approvedAt:true}})
  ]);
  return {id,revision:row.revision,latest:latest?.revision,at:row.createdAt.getTime(),snapshot,sessions,plans,feedback};
}
