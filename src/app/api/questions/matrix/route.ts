import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import {
  parseClassificationList,
  parseQueryStringList,
  questionBankRouteError,
} from "@/lib/question-bank/route-helpers";
import { buildQuestionResponseMatrix, type QuestionVersionMode } from "@/services/question-matrix-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const versionModeRaw = sp.get("questionVersionMode")?.trim();
    let questionVersionMode: QuestionVersionMode | undefined;
    if (versionModeRaw) {
      if (versionModeRaw !== "latest" && versionModeRaw !== "all") {
        throw new ApiError("questionVersionMode 必须为 latest 或 all", 400, "invalid_request", false);
      }
      questionVersionMode = versionModeRaw;
    }

    const matrix = await buildQuestionResponseMatrix({
      classIds: parseQueryStringList(sp, "classIds", "classId"),
      questionIds: parseQueryStringList(sp, "questionIds", "questionId"),
      studentIds: parseQueryStringList(sp, "studentIds", "studentId"),
      sessionIds: parseQueryStringList(sp, "sessionIds", "sessionId"),
      classifications: parseClassificationList(sp, "classifications", "classification"),
      questionVersionMode,
    });

    return NextResponse.json(matrix, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "生成逐题作答矩阵失败");
  }
}
