import { NextRequest, NextResponse } from "next/server";
import { parseQueryStringList, questionBankRouteError } from "@/lib/question-bank/route-helpers";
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
    const authorizedStudentIds = parseQueryStringList(sp, "authorizedStudentIds");
    const authorizedClassIds = parseQueryStringList(sp, "authorizedClassIds");

    const resolved = await resolveReportSelectionSnapshot(
      id.trim(),
      authorizedStudentIds || authorizedClassIds
        ? { authorizedStudentIds, authorizedClassIds }
        : undefined,
    );

    return NextResponse.json(resolved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "解析选区引用失败");
  }
}
