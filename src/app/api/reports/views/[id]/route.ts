import { NextRequest, NextResponse } from "next/server";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  deleteSavedReportView,
  resolveSavedReportView,
} from "@/services/fixed-reports-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const sp = request.nextUrl.searchParams;
    if (sp.has("authorizedStudentIds") || sp.has("authorizedClassIds")) {
      return NextResponse.json({ error: "授权范围由服务端确定" }, { status: 400 });
    }
    const resolved = await resolveSavedReportView(id.trim());
    return NextResponse.json(resolved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "解析收藏视图失败");
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = await deleteSavedReportView(id.trim());
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "删除收藏视图失败");
  }
}
