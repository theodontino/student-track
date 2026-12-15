import type { PrismaClient } from "@/generated/prisma/client";
import { elementResetScheduleSchema } from "@/config/element-reset-rules";
import { ServiceError } from "@/services/service-error";
import { prepareReset,settleFrozenReset } from "./persisted-reset";
import { verifyFrozen } from "./formal-approval-service";
import { canonicalSha256 } from "./canonical-hash";

async function runDueNode(db:PrismaClient,id:string) {
  return db.$transaction(async tx=>{
    const batch=await tx.approvalBatch.findUnique({where:{id},include:{elementResets:{select:{nodeId:true,id:true}}}});
    if(!batch||batch.batchType!=="scheduled_reset"||batch.status!=="approved"||!batch.approvedBy||!batch.approvedAt)return false;
    const p=verifyFrozen(batch)[0]!.payload;
    const schedule=elementResetScheduleSchema.parse(p.schedule);
    const start=schedule.nodes.findIndex(n=>n.nodeId===p.nodeId);
    const index=start+batch.elementResets.length;
    const node=schedule.nodes[index];
    if(start<0||!node||schedule.mode!=="preauthorized_auto"||+batch.approvedAt>node.cutoffAt)
      throw new ServiceError("自动节点授权不匹配",409);
    if(node.cutoffAt>Date.now())return false;
    const live=await prepareReset(tx,{schedule,nodeId:node.nodeId,balancePolicy:p.balancePolicy});
    const approvedIds=(p.items as {studentId:string}[]).map(i=>i.studentId);
    if(canonicalSha256(live.payload.schedule)!==canonicalSha256(schedule)||
      canonicalSha256(live.payload.items.map(i=>i.studentId))!==canonicalSha256(approvedIds))
      throw new ServiceError("清算名单已变化，需教师复核",409);
    const execution=await settleFrozenReset(tx,live.payload,{id,approvedAt:batch.approvedAt,approvedBy:batch.approvedBy,scheduled:true});
    const complete=index===schedule.nodes.length-1;
    await tx.approvalBatch.update({where:{id,status:"approved",batchHash:batch.batchHash},data:{
      ...(complete?{status:"executed",executionKey:"schedule:"+id,executedBy:"reset_scheduler",executedAt:new Date()}:{}),
      executionResultJson:JSON.stringify([...batch.elementResets,{id:execution.id,nodeId:node.nodeId,students:execution.entries.length,
        sourceFingerprint:live.payload.sourceFingerprint,previewHash:execution.previewHash,completedAt:execution.completedAt}]),
    }});
    return true;
  },{timeout:30000});
}

export async function runDueResets(db:PrismaClient){
  const pending=await db.approvalBatch.findMany({where:{batchType:"scheduled_reset",status:"approved"},select:{id:true}});
  let executed=0,blocked=0;
  for(const {id} of pending){
    try{
      for(let n=0;n<2;n++){
        if(!await runDueNode(db,id))break;
        executed++;
      }
    }catch(e){
      blocked++;
      const detail=e instanceof ServiceError&&e.message.includes("名单")?"名单或范围变化，请撤回并复核":
        "节点未完成，请核对配置、授权窗口与历史流水。服务将重试。";
      const warning=JSON.stringify({blocked:detail});
      await db.approvalBatch.updateMany({where:{id,status:"approved",OR:[{executionResultJson:null},{executionResultJson:{not:warning}}]},
        data:{executionResultJson:warning}}).catch(()=>undefined);
    }
  }
  return {executed,blocked};
}
