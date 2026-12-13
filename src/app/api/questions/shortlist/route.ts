import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import {
  RemoveShortlistItemOpSchema,
  ShortlistQuestionOpSchema,
} from "@/lib/contracts/question-bank-agent-ops";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  getSessionQuestionShortlist,
  removeShortlistedQuestion,
  shortlistQuestionForSession,
} from "@/services/question-response-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ShortlistPostSchema = ShortlistQuestionOpSchema.omit({ operation: true });
const ShortlistDeleteSchema = RemoveShortlistItemOpSchema.omit({ operation: true });

export async function GET(request: NextRequest) {
  try {
    const targetSessionId = request.nextUrl.searchParams.get("targetSessionId")?.trim();
    if (!targetSessionId) {
      throw new ApiError("请提供 targetSessionId 参数", 400, "invalid_request", false);
    }
    const shortlist = await getSessionQuestionShortlist(targetSessionId);
    return NextResponse.json(shortlist, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "获取备选清单失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const parsed = ShortlistPostSchema.parse(await request.json().catch(() => null));
    const result = await shortlistQuestionForSession({
      targetSessionId: parsed.targetSessionId,
      questionId: parsed.questionId,
      pinnedVersionId: parsed.pinnedVersionId,
      selectionReason: parsed.selectionReason,
      selectionSourceRef: parsed.selectionSourceRef,
      studentIds: parsed.studentIds,
    });
    return NextResponse.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "加入备选清单失败");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const fromQuery = {
      targetSessionId: sp.get("targetSessionId")?.trim() || undefined,
      questionId: sp.get("questionId")?.trim() || undefined,
    };
    const body = await request.json().catch(() => null);
    const merged = body && typeof body === "object" && !Array.isArray(body)
      ? { ...fromQuery, ...(body as Record<string, unknown>) }
      : fromQuery;
    const parsed = ShortlistDeleteSchema.parse(merged);
    const item = await removeShortlistedQuestion({
      targetSessionId: parsed.targetSessionId,
      questionId: parsed.questionId,
    });
    return NextResponse.json({ item }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "移除备选题目失败");
  }
}
