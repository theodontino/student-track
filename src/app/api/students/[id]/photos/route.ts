import { NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";
import { listStudentPhotos } from "@/services/student-media-service";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const photos = await listStudentPhotos((await params).id);
    return NextResponse.json(photos.map(({ relativeLocator: _, avatarRelativeLocator: __, ...photo }) => photo), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
    const safe = safeApiError(error, "获取学生照片失败");
    return NextResponse.json(apiErrorBody(safe), { status: safe.status });
  }
}
