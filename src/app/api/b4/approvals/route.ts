import { traceOperation } from "@/services/b4-ui/operation-trace";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  decideApprovalBatch,
  executeApprovedBatch,
  freezePersistedApprovalBatch,
  listApprovalBatches,
} from "@/services/evaluation/formal-approval-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";



const approvalActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("freeze"),
    payload: z.unknown(),
  }),
  z.object({
    action: z.literal("approve"),
    batchId: z.string().min(1),
    expectedBatchHash: z.string().length(64),
  }),
  z.object({
    action: z.literal("reject"),
    batchId: z.string().min(1),
    expectedBatchHash: z.string().length(64),
    reason: z.string().optional(),
  }),
  z.object({
    action: z.literal("execute"),
    batchId: z.string().min(1),
    expectedBatchHash: z.string().length(64),
    executionKey: z.string().min(1),
  }),
]);

export async function GET(request: NextRequest) {
  try {
    const status = request.nextUrl.searchParams.get("status")?.trim() || undefined;
    const batchType = request.nextUrl.searchParams.get("batchType")?.trim() || undefined;
    const batches = await listApprovalBatches(prisma, { status, batchType });
    const schedules=await prisma.approvalBatch.findMany({where:{batchType:"scheduled_reset",status:"approved"}});
    const traces=await prisma.systemLog.findMany({where:{action:"rc.operation"},orderBy:{createdAt:"desc"},take:40,select:{id:true,createdAt:true,detail:true}});
    return NextResponse.json({ batches:status||batchType?batches:[...schedules.filter(s=>!batches.some(b=>b.id===s.id)),...batches],
      traces,scheduler:process.env.STUDENT_TRACK_RESET_SCHEDULER==="1",teacherConfigured:!!process.env.STUDENT_TRACK_TEACHER_CONFIRMATION_VERIFIER }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "获取审批批次列表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = approvalActionSchema.parse(body);
    return await traceOperation("approvals."+parsed.action,parsed,async()=>{
    const actor = await requireB5Actor(request.headers, parsed.action === "execute");

    switch (parsed.action) {
      case "freeze": {
        const batch = await freezePersistedApprovalBatch(prisma, parsed.payload, actor);
        return NextResponse.json({ batch }, { status: 201 });
      }
      case "approve": {
        const batch = await decideApprovalBatch(prisma, {
          batchId: parsed.batchId,
          decision: "approve",
          expectedBatchHash: parsed.expectedBatchHash,
          actor,
        });
        return NextResponse.json({ batch });
      }
      case "reject": {
        const batch = await decideApprovalBatch(prisma, {
          batchId: parsed.batchId,
          decision: "reject",
          expectedBatchHash: parsed.expectedBatchHash,
          reason: parsed.reason,
          actor,
        });
        return NextResponse.json({ batch });
      }
      case "execute": {
        const result = await executeApprovedBatch(prisma, {
          batchId: parsed.batchId,
          expectedBatchHash: parsed.expectedBatchHash,
          executionKey: parsed.executionKey,
          actor,
        });
        return NextResponse.json(result);
      }
    }
      });
  } catch (error) {
    return questionBankRouteError(error, "处理审批批次失败");
  }
}
