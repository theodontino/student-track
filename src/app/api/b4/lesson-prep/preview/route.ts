import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  listB4LessonPrepSources,
  previewB4LessonPrepSlice,
} from "@/services/b4-ui/lesson-prep-slice-service";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const semesterId = sp.get("semesterId")?.trim();
    if (!semesterId) {
      throw new ApiError("请提供 semesterId 参数", 400, "invalid_request", false);
    }
    const classId = sp.get("classId")?.trim() || undefined;
    const authorization = await resolveLocalTeacherB4Authorization(semesterId);
    const result = await listB4LessonPrepSources(semesterId, classId, authorization);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取备课来源列表失败", "api.b4.lesson-prep.preview");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const authorization = await resolveLocalTeacherB4Authorization();
    const result = await previewB4LessonPrepSlice(body ?? {}, authorization);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "生成备课预览失败", "api.b4.lesson-prep.preview");
  }
}
