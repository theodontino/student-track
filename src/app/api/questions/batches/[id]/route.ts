import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/lib/api-errors";
import {
  ArchiveBatchResponsesInputSchema,
  BatchCorrectSplitQuestionsInputSchema,
  SplitPaperBatchInputSchema,
  UpdatePaperIntakeReceiptsInputSchema,
} from "@/lib/contracts/paper-intake";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  archiveBatchStudentResponses,
  batchCorrectSplitQuestions,
  getPaperIntakeLedger,
  splitPaperIntakeBatch,
  updatePaperIntakeReceipts,
} from "@/services/paper-batch-intake-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BatchActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_receipts"),
  }).merge(UpdatePaperIntakeReceiptsInputSchema),
  z.object({
    action: z.literal("split"),
  }).merge(SplitPaperBatchInputSchema),
  z.object({
    action: z.literal("resume"),
  }).merge(SplitPaperBatchInputSchema),
  z.object({
    action: z.literal("correct"),
  }).merge(BatchCorrectSplitQuestionsInputSchema),
  z.object({
    action: z.literal("archive_responses"),
  }).merge(ArchiveBatchResponsesInputSchema),
]);

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const ledger = await getPaperIntakeLedger(id.trim());
    return NextResponse.json({ ledger }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取收卷批次台账失败");
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const batchId = id.trim();
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError("请求体必须为 JSON 对象", 400, "invalid_request", false);
    }

    const parsed = BatchActionSchema.parse(raw);
    switch (parsed.action) {
      case "update_receipts": {
        const result = await updatePaperIntakeReceipts(batchId, {
          updates: parsed.updates,
        });
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      case "split":
      case "resume": {
        const result = await splitPaperIntakeBatch(batchId, {
          subject: parsed.subject,
          level: parsed.level,
          createdBy: parsed.createdBy,
          maxScoreByQuestionNo: parsed.maxScoreByQuestionNo,
        });
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      case "correct": {
        const result = await batchCorrectSplitQuestions(batchId, {
          corrections: parsed.corrections,
          createdBy: parsed.createdBy,
        });
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      case "archive_responses": {
        const result = await archiveBatchStudentResponses(batchId, {
          occurredAt: parsed.occurredAt,
          sessionId: parsed.sessionId,
          items: parsed.items,
        });
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
      }
    }
  } catch (error) {
    return questionBankRouteError(error, "执行收卷批次操作失败");
  }
}
