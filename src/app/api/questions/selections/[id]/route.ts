import { NextRequest, NextResponse } from "next/server";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { resolveReportSelectionSnapshot } from "@/services/question-matrix-service";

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
    const resolved = await resolveReportSelectionSnapshot(id.trim());

    return NextResponse.json(resolved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "解析选区引用失败");
  }
}
