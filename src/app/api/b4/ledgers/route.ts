import { traceOperation } from "@/services/b4-ui/operation-trace";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { prisma } from "@/lib/prisma";
import { prepareReset } from "@/services/evaluation/persisted-reset";
import { ServiceError } from "@/services/service-error";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";
import {
  cancelCommitment,
  confirmCommitmentDeliveryAndSettleCredit,
  createFormalCommitment,
  queryStudentCreditSummary,
  queryStudentElementPointsSummary,
  renegotiateCommitment,
  reverseCreditLedgerEntry,
  reverseElementResetStudentEntry,
} from "@/services/evaluation/formal-ledger-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";



const ledgerActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_commitment"),
    payload: z.unknown(),
  }),
  z.object({
    action: z.literal("renegotiate_commitment"),
    commitmentId: z.string().min(1),
    newDueAt: z.string().datetime(),
    reason: z.string().min(1),
  }),
  z.object({
    action: z.literal("cancel_commitment"),
    commitmentId: z.string().min(1),
    reason: z.string().min(1),
  }),
  z.object({
    action: z.literal("confirm_delivery_settle"),
    commitmentId: z.string().min(1),
    deliveredAt: z.string().datetime(),
    deliveryEvidenceRef: z.string().trim().min(1),
    idempotencyKey: z.string().min(1),
    note: z.string().optional(),
  }),
  z.object({
    action: z.literal("reverse_credit"),
    entryId: z.string().min(1),
    reason: z.string().min(1),
    idempotencyKey: z.string().min(1),
  }),
  z.object({ action: z.literal("preview_element_reset"), payload: z.unknown() }),
  z.object({
    action: z.literal("execute_element_reset"),
    quarterKey: z.string().min(1),
    nodeId: z.string().min(1),
    scopeKey: z.string().min(1),
    studentIds: z.array(z.string().min(1)).min(1),
    mode: z.enum(["manual_confirm", "preauthorized_auto"]),
    cutoffAt: z.string().datetime(),
    completedAt: z.string().datetime().optional(),
    configHash: z.string().length(64),
    previewHash: z.string().length(64),
    idempotencyKey: z.string().min(1),
    authorizedAt: z.string().datetime(),
    approvalBatchId: z.string().optional(),
  }),
  z.object({
    action: z.literal("reverse_element_reset"),
    entryId: z.string().min(1),
    idempotencyKey: z.string().min(1),
  }),
]);

export async function GET(request: NextRequest) {
  try {
    const studentId = request.nextUrl.searchParams.get("studentId")?.trim();
    const semesterId = request.nextUrl.searchParams.get("semesterId")?.trim();
    if (!studentId || !semesterId) {
      throw new ServiceError("缺少必填查询参数 studentId 或 semesterId", 400);
    }
    const auth = await resolveLocalTeacherB4Authorization(semesterId);
    if (!auth.studentIds.includes(studentId)) {
      throw new ServiceError("无权查询该学生账本", 403);
    }
    const [credit, elementPoints, commitments, creditEntries, resetEntries] = await Promise.all([
      queryStudentCreditSummary(prisma, { studentId }),
      queryStudentElementPointsSummary(prisma, { studentId }),
      prisma.teachingCommitment.findMany({
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.creditLedgerEntry.findMany({
        where: { studentId },
        orderBy: { occurredAt: "desc" },
        take: 30,
      }),
      prisma.elementResetStudentEntry.findMany({
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: 30,
        include: { execution: true },
      }),
    ]);
    return NextResponse.json(
      { credit, elementPoints, commitments, creditEntries, resetEntries },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return questionBankRouteError(error, "查询学生正式账本失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = ledgerActionSchema.parse(body);
    return await traceOperation("ledgers."+parsed.action,parsed,async()=>{
    const actor = await requireB5Actor(request.headers);

    switch (parsed.action) {
      case "create_commitment": {
        const commitment = await createFormalCommitment(prisma, parsed.payload, actor);
        return NextResponse.json({ commitment }, { status: 201 });
      }
      case "renegotiate_commitment": {
        const commitment = await renegotiateCommitment(prisma, {
          commitmentId: parsed.commitmentId,
          newDueAt: new Date(parsed.newDueAt),
          reason: parsed.reason,
          actor,
        });
        return NextResponse.json({ commitment });
      }
      case "cancel_commitment": {
        const commitment = await cancelCommitment(prisma, {
          commitmentId: parsed.commitmentId,
          reason: parsed.reason,
          actor,
        });
        return NextResponse.json({ commitment });
      }
      case "confirm_delivery_settle": {
        const result = await confirmCommitmentDeliveryAndSettleCredit(prisma, {
          commitmentId: parsed.commitmentId,
          deliveredAt: new Date(parsed.deliveredAt),
          deliveryEvidenceRef: parsed.deliveryEvidenceRef,
          idempotencyKey: parsed.idempotencyKey,
          note: parsed.note,
          actor,
        });
        return NextResponse.json(result);
      }
      case "reverse_credit": {
        const result = await reverseCreditLedgerEntry(prisma, {
          entryId: parsed.entryId,
          reason: parsed.reason,
          idempotencyKey: parsed.idempotencyKey,
          actor,
        });
        return NextResponse.json(result);
      }
      case "preview_element_reset": {
        const preview = await prisma.$transaction(tx => prepareReset(tx, parsed.payload));
        return NextResponse.json({ payload: preview.payload });
      }
      case "execute_element_reset":
        throw new ServiceError("直接清算入口已关闭，须通过服务端冻结计划和教师审批执行", 409);
      case "reverse_element_reset": {
        const result = await reverseElementResetStudentEntry(prisma, {
          entryId: parsed.entryId,
          idempotencyKey: parsed.idempotencyKey,
          actor,
        });
        return NextResponse.json(result);
      }
    }
      });
  } catch (error) {
    return questionBankRouteError(error, "处理正式账本操作失败");
  }
}
