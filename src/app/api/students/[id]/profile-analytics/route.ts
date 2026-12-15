import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import {
  ProfileMemoryTierSchema,
  UpsertStudentProfileMemoryInputSchema,
} from "@/lib/contracts/student-profile-analytics";
import {
  parseQueryStringList,
  questionBankRouteError,
} from "@/lib/question-bank/route-helpers";
import {
  getStudentLongitudinalProfile,
  getStudentProfileMemory,
  upsertStudentProfileMemory,
} from "@/services/student-profile-analytics-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const studentId = id.trim();
    const sp = request.nextUrl.searchParams;

    const semesterId = sp.get("semesterId")?.trim() || undefined;
    const dateFrom = sp.get("dateFrom")?.trim() || undefined;
    const dateTo = sp.get("dateTo")?.trim() || undefined;
    const semesterKey = sp.get("semesterKey")?.trim() || "current";
    const memoryTierRaw = sp.get("memoryTier")?.trim();
    const memoryTier = memoryTierRaw
      ? ProfileMemoryTierSchema.parse(memoryTierRaw)
      : "semester";
    const includeComparabilityRaw = sp.get("includeComparability")?.trim();
    const includeComparability = includeComparabilityRaw === "false"
      ? false
      : includeComparabilityRaw === "true"
        ? true
        : undefined;

    const [profile, memory] = await Promise.all([
      getStudentLongitudinalProfile(studentId, {
        semesterId,
        sessionIds: parseQueryStringList(sp, "sessionIds", "sessionId"),
        materialIds: parseQueryStringList(sp, "materialIds", "materialId"),
        dateFrom,
        dateTo,
        includeComparability,
      }),
      getStudentProfileMemory(studentId, semesterKey, memoryTier),
    ]);

    return NextResponse.json(
      { profile, memory },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return questionBankRouteError(
      error,
      "读取学生纵向画像与档案记忆失败",
      "api.students.profile_analytics",
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const studentId = id.trim();
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError("请求体必须为 JSON 对象", 400, "invalid_request", false);
    }

    const bodyRecord = raw as Record<string, unknown>;
    if (typeof bodyRecord.studentId === "string" && bodyRecord.studentId.trim() !== studentId) {
      throw new ApiError("路径学生 ID 与请求体 studentId 不一致", 400, "invalid_request", false);
    }

    const parsed = UpsertStudentProfileMemoryInputSchema.parse({
      ...bodyRecord,
      studentId,
    });

    const result = await upsertStudentProfileMemory(parsed, "teacher");
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(
      error,
      "更新学生档案记忆失败",
      "api.students.profile_analytics",
    );
  }
}
