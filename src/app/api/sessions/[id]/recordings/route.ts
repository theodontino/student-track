import { NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";
import { listSessionRecordings } from "@/services/student-media-service";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const recordings = await listSessionRecordings((await params).id);
    return NextResponse.json(recordings.map(({ segments, ...recording }) => ({
      ...recording,
      segments: segments.map(({ relativeLocator: _, ...segment }) => segment),
    })), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
    const safe = safeApiError(error, "获取课次录音失败");
    return NextResponse.json(apiErrorBody(safe), { status: safe.status });
  }
}
