import { prisma } from "@/lib/prisma";
import { readClassProfiles } from "@/services/evaluation/profile-summary";
import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { getAlertDashboard } from "@/services/alert-service";
import { ServiceError } from "@/services/service-error";

export async function GET(request: NextRequest) {
  try {
    const params = new URL(request.url).searchParams;
    const data = await getAlertDashboard({ semesterId: params.get("semesterId") ?? undefined });
    if (!data.semester || params.get("dimensions") !== "true") return NextResponse.json(data);
    const ids = data.classOverview.map(row => row.classId).filter(id => id !== "__school__");
    const profiles = await readClassProfiles(prisma, data.semester.id, ids).catch(() => null);
    return NextResponse.json({
      ...data,
      classOverview: data.classOverview.map(row => ({ ...row, profile: profiles?.get(row.classId) ?? null })),
    });
  } catch (error) {
    console.error("[/api/alerts] error:", error);
    if (error instanceof ServiceError && error.status < 500) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const failure = safeApiError(error, "获取数据失败");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}
