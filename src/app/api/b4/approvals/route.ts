import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  decideApprovalBatch,
  executeApprovedBatch,
  freezePersistedApprovalBatch,
  listApprovalBatches,
  type ApprovalActor,
} from "@/services/evaluation/formal-approval-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveActor(request: NextRequest): ApprovalActor {
  const callerKind = request.headers.get("x-st-caller-kind")?.trim();
  if (callerKind === "agent") {
    return { role: "agent", actorId: request.headers.get("x-st-actor-id")?.trim() || "agent" };
  }
  return { role: "teacher", actorId: "local_teacher" };
}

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
    return NextResponse.json({ batches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "获取审批批次列表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = resolveActor(request);
    const body = await request.json().catch(() => ({}));
    const parsed = approvalActionSchema.parse(body);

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
  } catch (error) {
    return questionBankRouteError(error, "处理审批批次失败");
  }
}
