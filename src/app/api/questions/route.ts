import { NextRequest, NextResponse } from "next/server";
import { ResponseClassificationSchema } from "@/lib/contracts/question-bank";
import {
  parseClassificationList,
  parseQueryStringList,
  questionBankRouteError,
} from "@/lib/question-bank/route-helpers";
import { queryQuestions } from "@/services/question-response-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const classificationRaw = sp.get("classification")?.trim();
    const limitRaw = sp.get("limit");
    const offsetRaw = sp.get("offset");
    const hasPromptedRaw = sp.get("hasPromptedCorrect");

    const result = await queryQuestions({
      questionId: sp.get("questionId")?.trim() || undefined,
      classId: sp.get("classId")?.trim() || undefined,
      classIds: parseQueryStringList(sp, "classIds", "classIdList"),
      studentId: sp.get("studentId")?.trim() || undefined,
      studentIds: parseQueryStringList(sp, "studentIds"),
      sessionId: sp.get("sessionId")?.trim() || undefined,
      sessionIds: parseQueryStringList(sp, "sessionIds"),
      classification: classificationRaw ? ResponseClassificationSchema.parse(classificationRaw) : undefined,
      classifications: parseClassificationList(sp, "classifications"),
      hasPromptedCorrect: hasPromptedRaw === "true" ? true : hasPromptedRaw === "false" ? false : undefined,
      dateFrom: sp.get("dateFrom")?.trim() || undefined,
      dateTo: sp.get("dateTo")?.trim() || undefined,
      subject: sp.get("subject")?.trim() || undefined,
      level: sp.get("level")?.trim() || undefined,
      searchText: sp.get("searchText")?.trim() || undefined,
      excludeUsedForStudentIds: parseQueryStringList(sp, "excludeUsedForStudentIds"),
      excludeSessionIds: parseQueryStringList(sp, "excludeSessionIds"),
      limit: limitRaw ? Number.parseInt(limitRaw, 10) : undefined,
      offset: offsetRaw ? Number.parseInt(offsetRaw, 10) : undefined,
    });

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "查询题库失败");
  }
}
