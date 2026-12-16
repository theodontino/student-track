import { traceOperation } from "@/services/b4-ui/operation-trace";
import { teachingDesk } from "@/services/b4-ui/teaching-desk";
import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { previewRenewalCycle,createRenewalCycle,reviseRenewalRecord,reviseRenewalTarget,reviseTeachingWork,
  readClassBusinessOverview,readRenewalCycles,listTeachingWork } from "@/services/evaluation/business-workflows";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const id=z.string().trim().min(1);
const noStore={"Cache-Control":"no-store"};
const actions=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("create_renewal_cycle"),payload:z.unknown()}),
  z.strictObject({action:z.literal("revise_renewal"),payload:z.unknown()}),
  z.strictObject({action:z.literal("revise_renewal_target"),payload:z.unknown()}),
  z.strictObject({action:z.literal("revise_teaching_work"),payload:z.unknown()}),
]);
export async function GET(request:NextRequest) {
  try {
    const p=z.object({semesterId:id,classId:id,studentId:id.optional(),mode:z.enum(["overview","renewal_preview"]).default("overview")})
      .parse(Object.fromEntries(request.nextUrl.searchParams));
    if(p.mode==="renewal_preview")return NextResponse.json(await previewRenewalCycle(prisma,{semesterId:p.semesterId,classIds:[p.classId]}),{headers:noStore});
    const [overview,renewal,work,desk]=await Promise.all([readClassBusinessOverview(prisma,p.semesterId,p.classId),
      readRenewalCycles(prisma,p.semesterId,p.classId),p.studentId?listTeachingWork(prisma,p.semesterId,p.studentId,p.classId):null,p.studentId?teachingDesk(prisma,p.semesterId,p.classId,p.studentId):null]);
    return NextResponse.json({overview,renewal,work,desk},{headers:noStore});
  }catch(error){return questionBankRouteError(error,"读取业务工作台失败");}
}
export async function POST(request:NextRequest) {
  try{
    const p=actions.parse(await request.json().catch(()=>({})));
    return await traceOperation("business."+p.action,p,async()=>{
    const actor=await requireB5Actor(request.headers);
    const result=p.action==="create_renewal_cycle"?await createRenewalCycle(prisma,p.payload,actor):
      p.action==="revise_renewal"?await reviseRenewalRecord(prisma,p.payload,actor):p.action==="revise_renewal_target"?await reviseRenewalTarget(prisma,p.payload,actor):await reviseTeachingWork(prisma,p.payload,actor);
    return NextResponse.json({result},{status:201,headers:noStore});
      });
  }catch(error){return questionBankRouteError(error,"业务工作台写入失败");}
}
