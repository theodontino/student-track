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
    // Class research also covers groups without an assessed lesson.
    const groups = await prisma.class.findMany({
      where: { semesterId: data.semester.id, deletedAt: null, semester: { deletedAt: null } },
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true },
    });
    const ids = groups.map(group => group.id);
    const profiles = await readClassProfiles(prisma, data.semester.id, ids).catch(() => null);
    return NextResponse.json({
      ...data,
      classProfiles: groups.map(group => ({
        classId: group.id, name: group.name || group.code,
        profile: profiles?.get(group.id) ?? null,
      })),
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
