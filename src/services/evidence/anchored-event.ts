import type { PrismaClient,Prisma } from "@/generated/prisma/client";
type DB=PrismaClient|Prisma.TransactionClient;
export type EventAnchor={sessionId:string;stepBridgeSessionId:string|null;stepBridgeRevision:number|null;recordingId:string|null;audioOffsetMs:number|null};
export type AnchorReference={type:"step_transfer"|"recording";id:string;revision?:number;offsetMs?:number;segmentIndex?:number;sha256?:string};
export async function readEventAnchors(db:DB,event:EventAnchor,asOf:Date){
  const refs:AnchorReference[]=[];
  let valid=true;
  if(event.stepBridgeSessionId!==null||event.stepBridgeRevision!==null){
    const matches=event.stepBridgeSessionId!==null&&event.stepBridgeRevision!==null?await db.stepBridgeTransfer.findMany({where:{
      direction:"from_step",sessionId:event.sessionId,stepSessionId:event.stepBridgeSessionId,revision:event.stepBridgeRevision,
      status:"committed",committedAt:{lte:asOf},updatedAt:{lte:asOf},
    },select:{id:true,revision:true,bundleSha256:true}}):[];
    if(matches.length!==1)valid=false;
    else refs.push({type:"step_transfer",id:matches[0]!.id,revision:matches[0]!.revision,
      ...(matches[0]!.bundleSha256?{sha256:matches[0]!.bundleSha256}:{})});
  }
  if(event.recordingId!==null||event.audioOffsetMs!==null){
    const r=event.recordingId&&event.audioOffsetMs!==null&&event.audioOffsetMs>=0?
      await db.sessionRecording.findFirst({where:{id:event.recordingId,sessionId:event.sessionId,createdAt:{lte:asOf}},
        select:{id:true,segments:{where:{createdAt:{lte:asOf}},select:{segmentIndex:true,startedOffsetMs:true,durationMs:true,sha256:true}}}}):null;
    const offset=event.audioOffsetMs;
    const segments=r&&offset!==null?r.segments.filter(s=>s.startedOffsetMs>=0&&offset>=s.startedOffsetMs&&offset<s.startedOffsetMs+s.durationMs):[];
    if(!r||offset===null||segments.length!==1||!/^[a-f0-9]{64}$/i.test(segments[0]!.sha256))valid=false;
    else refs.push({type:"recording",id:r.id,offsetMs:offset,segmentIndex:segments[0]!.segmentIndex,sha256:segments[0]!.sha256});
  }
  return {valid,refs};
}
