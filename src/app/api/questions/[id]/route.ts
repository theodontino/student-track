import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { getQuestionDetail } from "@/services/question-response-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const trimmedId = id.trim();
    if (!trimmedId) {
      throw new ApiError("题目 ID 不能为空", 400, "invalid_request", false);
    }
    const detail = await getQuestionDetail(trimmedId);
    return NextResponse.json(detail, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取题目详情失败");
  }
}
