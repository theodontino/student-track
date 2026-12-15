import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import {
  ExportStampedReportInputSchema,
  ReportDenominatorModeSchema,
  SavedReportKindSchema,
} from "@/lib/contracts/fixed-reports";
import {
  parseQueryStringList,
  questionBankRouteError,
} from "@/lib/question-bank/route-helpers";
import {
  exportStampedReport,
  runFixedReportByKind,
} from "@/services/fixed-reports-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const rawKind = sp.get("reportKind")?.trim();
    if (!rawKind) {
      throw new ApiError("请提供 reportKind 参数", 400, "invalid_request", false);
    }
    const reportKind = SavedReportKindSchema.parse(rawKind);
    const rawDenominator = sp.get("denominatorMode")?.trim();
    const denominatorMode = rawDenominator ? ReportDenominatorModeSchema.parse(rawDenominator) : undefined;

    const report = await runFixedReportByKind(reportKind, {
      semesterId: sp.get("semesterId")?.trim() || undefined,
      classIds: parseQueryStringList(sp, "classIds", "classId"),
      studentIds: parseQueryStringList(sp, "studentIds", "studentId"),
      questionIds: parseQueryStringList(sp, "questionIds", "questionId"),
      sessionIds: parseQueryStringList(sp, "sessionIds", "sessionId"),
      dateFrom: sp.get("dateFrom")?.trim() || undefined,
      dateTo: sp.get("dateTo")?.trim() || undefined,
      denominatorMode,
    });

    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "生成固定统计报表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = ExportStampedReportInputSchema.parse(body ?? {});
    const exported = await exportStampedReport(parsed);
    return NextResponse.json(exported, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "导出带印章报表失败");
  }
}
