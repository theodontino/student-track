import {requireB5Actor} from "@/lib/b5-teacher-access";
import {questionBankRouteError} from "@/lib/question-bank/route-helpers";
import {listSkillRuns,reviewRun} from "@/services/skill-runs";

export const dynamic="force-dynamic";
export async function GET(request:Request){
  try{
    const params=new URL(request.url).searchParams;
    return Response.json(await listSkillRuns(params.get("semesterId")??"",params.get("classId")??""),{headers:{"Cache-Control":"no-store"}});
  }catch(e){return questionBankRouteError(e,"无法读取技能执行记录")}
}
export async function POST(request:Request){
  try{
    await requireB5Actor(request.headers);
    return Response.json(await reviewRun(await request.json().catch(()=>null)),{headers:{"Cache-Control":"no-store"}});
  }catch(e){return questionBankRouteError(e,"无法保存教师评价")}
}
