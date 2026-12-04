import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";
import {
  importWcgStudentPhotoCandidate,
  listWcgStudentPhotoCandidates,
} from "@/services/wcg-student-photo-service";

function failure(error: unknown, fallback: string) {
  if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
  const safe = safeApiError(error, fallback);
  return NextResponse.json(apiErrorBody(safe), { status: safe.status });
}

export async function GET() {
  try {
    return NextResponse.json(await listWcgStudentPhotoCandidates(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) { return failure(error, "读取 WCG 学生照片候选失败"); }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.handoffId !== "string" || typeof body.studentId !== "string"
      || typeof body.expectedSha256 !== "string") {
      throw new ServiceError("请指定 WCG 照片候选、学生和当前内容校验值", 400);
    }
    const imported = await importWcgStudentPhotoCandidate({
      handoffId: body.handoffId,
      studentId: body.studentId,
      expectedSha256: body.expectedSha256,
    });
    const { relativeLocator: _, avatarRelativeLocator: __, ...photo } = imported.photo;
    return NextResponse.json({ handoff: imported.handoff, photo }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) { return failure(error, "导入 WCG 学生照片失败"); }
}
