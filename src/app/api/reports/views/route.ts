import { NextRequest, NextResponse } from "next/server";
import {
  CreateSavedReportViewInputSchema,
  SavedReportKindSchema,
} from "@/lib/contracts/fixed-reports";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  createSavedReportView,
  listSavedReportViews,
} from "@/services/fixed-reports-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const rawKind = request.nextUrl.searchParams.get("reportKind")?.trim();
    const reportKind = rawKind ? SavedReportKindSchema.parse(rawKind) : undefined;
    const items = await listSavedReportViews(reportKind);
    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "获取收藏视图列表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = CreateSavedReportViewInputSchema.parse(body ?? {});
    const created = await createSavedReportView(parsed);
    return NextResponse.json(created, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "保存收藏视图失败");
  }
}
