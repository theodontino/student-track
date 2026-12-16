import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";

function digest(value:unknown){
  return createHash("sha256").update(JSON.stringify(value,(_,v)=>typeof v==="bigint"?String(v):v)??"null").digest("hex");
}
export async function traceOperation<T>(operation:string,input:unknown,run:()=>Promise<T>):Promise<T>{
  const attempt=randomUUID(), start=Date.now();
  const source=input as Record<string,unknown>;
  const refs:Record<string,string>={};
  for(const field of ["semesterId","classId","studentId","batchId","requestKey","executionKey","rulesId","expectedBatchHash","targetSessionId"]){
    if(typeof source[field]==="string")refs[field]=digest(source[field]);
  }
  const inputHash=digest(input);
  async function log(stage:string,output?:unknown,errorCode?:number){
    try{
      const payload=output instanceof Response && output.headers.get("content-type")?.includes("application/json")
        ? await output.clone().json() : output;
      const detail={attempt,operation,stage,refs,inputHash,elapsedMs:Date.now()-start,errorCode,
        outputHash:output===undefined?undefined:digest(payload),usage:null,cost:null};
      await prisma.systemLog.create({data:{action:"rc.operation",targetType:"Operation",targetId:attempt,detail:JSON.stringify(detail)}});
    }catch{/* Diagnostics cannot change a completed operation. */}
  }
  await log("started");
  try{
    const result=await run();
    const state=(result as {state?:unknown}|null)?.state;
    if(result instanceof Response && !result.ok)await log("failed",result,result.status);
    else await log(state==="needs_attention"||state==="blocked"?state:"completed",result);
    return result;
  }catch(e){
    await log("failed",undefined,e instanceof ServiceError?e.status:500);
    throw e;
  }
}
