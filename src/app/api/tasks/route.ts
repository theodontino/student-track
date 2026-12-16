import {prisma} from "@/lib/prisma";
import {checkpointIndex,readTask} from "@/services/b4-ui/task-surface";
export const dynamic="force-dynamic";
export async function GET(request:Request){
  const q=new URL(request.url).searchParams;
  const revision=Number(q.get("revision"))||undefined;
  if(revision!==undefined&&(!Number.isSafeInteger(revision)||revision<1))return Response.json({error:"无效版本"},{status:400});
  const jobs=await checkpointIndex(prisma);
  const id=q.get("jobId")||jobs[0]?.id;
  const task=id?await readTask(prisma,id,revision):null;
  return Response.json({jobs,task},{headers:{"Cache-Control":"no-store"}});
}
