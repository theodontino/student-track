import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { CreateReportSelectionOpSchema } from "@/lib/contracts/question-bank-agent-ops";
import { parseQueryStringList, questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  createReportSelectionSnapshot,
  resolveReportSelectionSnapshot,
} from "@/services/question-matrix-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateSelectionPayloadSchema = CreateReportSelectionOpSchema.omit({ operation: true });

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const selectionId = sp.get("selectionId")?.trim();
    if (!selectionId) {
      throw new ApiError("请提供 selectionId 参数", 400, "invalid_request", false);
    }

    const authorizedStudentIds = parseQueryStringList(sp, "authorizedStudentIds");
    const authorizedClassIds = parseQueryStringList(sp, "authorizedClassIds");
    const resolved = await resolveReportSelectionSnapshot(
      selectionId,
      authorizedStudentIds || authorizedClassIds
        ? { authorizedStudentIds, authorizedClassIds }
        : undefined,
    );

    return NextResponse.json(resolved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "解析选区引用失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.json().catch(() => ({}));
    const parsed = CreateSelectionPayloadSchema.parse(raw ?? {});
    const created = await createReportSelectionSnapshot({
      reportKind: parsed.reportKind,
      filters: parsed.filters,
      selectedStudentIds: parsed.selectedStudentIds,
      selectedQuestionIds: parsed.selectedQuestionIds,
      denominatorMode: parsed.denominatorMode,
    });
    return NextResponse.json(created, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "创建选区引用失败");
  }
}
