import { requireB5Actor } from "@/lib/b5-teacher-access";
import {analyzeSelection,saveMetricSelection,resolveMetricSelection} from "@/services/b4-ui/metric-selections";
import { NextRequest, NextResponse } from "next/server";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  b4ReportQueryInputSchema,
  resolveLocalTeacherB4Authorization,
  runRegisteredB4ReportQuery,
} from "@/services/b4-ui/report-query-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    if(body?.action==="analyze_selection"&&body.confirmAggregateProcessing===true&&typeof body.selectionId==="string"){
      await requireB5Actor(request.headers);
      return NextResponse.json(await analyzeSelection(body.selectionId),{headers:{"Cache-Control":"no-store"}});
    }
    if(body?.action==="save_metric_selection")return NextResponse.json(await saveMetricSelection(body.payload),{headers:{"Cache-Control":"no-store"}});
    if(body?.action==="read_metric_selection"&&typeof body.selectionId==="string")return NextResponse.json(await resolveMetricSelection(body.selectionId),{headers:{"Cache-Control":"no-store"}});
    const input = b4ReportQueryInputSchema.parse(body ?? {});
    const semesterId = "semesterId" in input.params ? input.params.semesterId : undefined;
    const authorization = await resolveLocalTeacherB4Authorization(semesterId);
    const result = await runRegisteredB4ReportQuery(input, authorization);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "执行 Beta 4 只读报表查询失败", "api.b4.reports.query");
  }
}
