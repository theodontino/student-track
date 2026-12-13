import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { CreateReportSelectionOpSchema } from "@/lib/contracts/question-bank-agent-ops";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  createReportSelectionSnapshot,
  resolveReportSelectionSnapshot,
} from "@/services/question-matrix-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CreateSelectionPayloadSchema = CreateReportSelectionOpSchema.omit({ operation: true }).strict();

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const selectionId = sp.get("selectionId")?.trim();
    if (!selectionId) {
      throw new ApiError("请提供 selectionId 参数", 400, "invalid_request", false);
    }

    if (sp.has("authorizedStudentIds") || sp.has("authorizedClassIds")) {
      return NextResponse.json({ error: "授权范围由服务端确定" }, { status: 400 });
    }
    const resolved = await resolveReportSelectionSnapshot(selectionId);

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
