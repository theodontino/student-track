import { NextRequest, NextResponse } from "next/server";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { readDashboardReports } from "@/services/b4-ui/dashboard-reports";
import { ServiceError } from "@/services/service-error";

export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    const semesterId = request.nextUrl.searchParams.get("semesterId")?.trim();
    if (!semesterId) throw new ServiceError("请选择学期", 400);
    return NextResponse.json(await readDashboardReports(semesterId), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取首页报表失败");
  }
}
