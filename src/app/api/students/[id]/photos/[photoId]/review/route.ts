import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";
import { reviewStudentPhoto } from "@/services/student-media-service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; photoId: string }> },
) {
  try {
    const { id, photoId } = await params;
    const body = await request.json().catch(() => null) as { action?: unknown; expectedUpdatedAt?: unknown } | null;
    if ((body?.action !== "confirm" && body?.action !== "reject") || typeof body.expectedUpdatedAt !== "string") {
      throw new ServiceError("请提供复核动作和当前照片版本", 400);
    }
    const { relativeLocator: _, avatarRelativeLocator: __, ...photo } = await reviewStudentPhoto({
      studentId: id,
      photoId,
      action: body.action,
      expectedUpdatedAt: body.expectedUpdatedAt,
    });
    return NextResponse.json(photo, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
    const safe = safeApiError(error, "复核学生照片失败");
    return NextResponse.json(apiErrorBody(safe), { status: safe.status });
  }
}
