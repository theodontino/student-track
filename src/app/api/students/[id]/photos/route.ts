import { NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";
import { createHash } from "node:crypto";
import { readStudentMedia } from "@/services/student-media-storage";
import { createStudentPhotoCandidate, listStudentPhotos } from "@/services/student-media-service";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const photos = await listStudentPhotos((await params).id);
    const avatar = new URL(request.url).searchParams.get("avatar");
    if (avatar !== null) {
      const photo = photos.find(row => row.id === avatar && ["pending", "current", "superseded"].includes(row.status));
      if (!photo) throw new ServiceError("照片不存在", 404);
      const bytes = await readStudentMedia(photo.avatarRelativeLocator);
      if (createHash("sha256").update(bytes).digest("hex") !== photo.avatarSha256) {
        throw new ServiceError("头像完整性校验失败", 500);
      }
      return new NextResponse(new Uint8Array(bytes), { headers: {
        "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      } });
    }
    return NextResponse.json(photos.map(({ relativeLocator: _, avatarRelativeLocator: __, ...photo }) => photo), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
    const safe = safeApiError(error, "获取学生照片失败");
    return NextResponse.json(apiErrorBody(safe), { status: safe.status });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const max = 20 * 1024 * 1024;
  try {
    if (request.headers.get("content-type") !== "application/octet-stream")
      throw new ServiceError("请上传图片", 415);
    const length = Number(request.headers.get("content-length"));
    if (!length || length > max) throw new ServiceError("照片大小需在 1B 到 20MB 之间", 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength !== length) throw new ServiceError("照片数据不完整", 400);
    const photo = await createStudentPhotoCandidate({ studentId:(await params).id, sourceType:"teacher", bytes });
    return NextResponse.json({ id:photo.id, status:photo.status }, { headers: { "Cache-Control":"no-store" } });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error:error.message }, { status:error.status });
    return NextResponse.json({error:"照片未能导入，请检查图片格式与本地存储。"}, {status:400});
  }
}
