import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { saveIndependentBasket,publishIndependentPaper,readIndependentBasket,readIndependentPaper,listIndependentPapers,exportIndependentPaper } from "@/services/independent-paper-service";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store"};
export async function GET(req:NextRequest){
  try{
    const p=z.object({basketRevisionId:z.string().min(1).optional(),paperRevisionId:z.string().min(1).optional()})
      .parse(Object.fromEntries(req.nextUrl.searchParams));
    const data=p.basketRevisionId?await readIndependentBasket(prisma,p.basketRevisionId):
      p.paperRevisionId?await readIndependentPaper(prisma,p.paperRevisionId):await listIndependentPapers(prisma);
    return NextResponse.json(data,{headers});
  }catch(err){return questionBankRouteError(err,"独立组卷读取失败");}
}
export async function POST(req:NextRequest){
  try{
    const p=z.strictObject({action:z.enum(["save_basket","publish_paper","export_paper"]),payload:z.unknown()}).parse(await req.json());
    const actor=await requireB5Actor(req.headers);
    if(p.action==="export_paper")return new Response(new Uint8Array(await exportIndependentPaper(p.payload,actor)),{headers:{
      ...headers,"Content-Type":"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition":"attachment; filename=paper.docx",
    }});
    const result=p.action==="save_basket"?await saveIndependentBasket(prisma,p.payload,actor):await publishIndependentPaper(prisma,p.payload,actor);
    return NextResponse.json(result,{status:201,headers});
  }catch(err){return questionBankRouteError(err,"独立组卷操作失败");}
}
