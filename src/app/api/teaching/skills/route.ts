import {prisma} from "@/lib/prisma";
import {requireB5Actor} from "@/lib/b5-teacher-access";
import {questionBankRouteError} from "@/lib/question-bank/route-helpers";
import {listWorkflows,saveWorkflow} from "@/services/teaching-skills";

export const dynamic="force-dynamic";
export async function GET(){
  try{return Response.json(await listWorkflows(prisma),{headers:{"Cache-Control":"no-store"}})}
  catch(e){return questionBankRouteError(e,"无法读取教师流程")}
}
export async function POST(request:Request){
  try{
    await requireB5Actor(request.headers);
    const result=await saveWorkflow(prisma,await request.json().catch(()=>null));
    return Response.json(result,{headers:{"Cache-Control":"no-store"}});
  }catch(e){return questionBankRouteError(e,"保存教师流程失败")}
}
