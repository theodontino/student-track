import {z} from "zod";
import type {PrismaClient} from "@/generated/prisma/client";
import {changeSchema,presets,revisionSchema} from "@/lib/contracts/teaching-skills";
import {ServiceError} from "@/services/service-error";

const prefix="local_teacher:skill:";
const historySchema=z.array(revisionSchema).nonempty();

export async function listWorkflows(db:PrismaClient){
  const rows=await db.workspaceOutlinerPreference.findMany({where:{ownerKey:{startsWith:prefix}},orderBy:{updatedAt:"desc"}});
  return rows.map(row=>({id:row.ownerKey.slice(prefix.length),history:historySchema.parse(JSON.parse(row.prefsJson))}));
}

export async function saveWorkflow(db:PrismaClient,raw:unknown){
  const {id,expectedRevision,workflow}=changeSchema.parse(raw);
  const ownerKey=prefix+id;
  if(workflow.baseVersion!==presets[workflow.base].version)throw new ServiceError("基础技能已有新版本，请重新核对。",409);
  const existing=await db.workspaceOutlinerPreference.findUnique({where:{ownerKey}});
  const history=existing?historySchema.parse(JSON.parse(existing.prefsJson)):[];
  const conflict=()=>new ServiceError("该流程已有新版本。请保留编辑内容，刷新后对比。",409);
  if((history[0]?.revision??0)!==expectedRevision)throw conflict();
  const next=[{...workflow,revision:expectedRevision+1,at:new Date().toISOString()},...history];
  const prefsJson=JSON.stringify(next);
  if(existing){
    const result=await db.workspaceOutlinerPreference.updateMany({where:{ownerKey,prefsJson:existing.prefsJson},data:{prefsJson}});
    if(result.count!==1)throw conflict();
  }else{
    try{await db.workspaceOutlinerPreference.create({data:{ownerKey,prefsJson}})}
    catch(e){if(e && typeof e==="object" && "code" in e && e.code==="P2002")throw conflict();throw e}
  }
  return {id,history:next};
}
