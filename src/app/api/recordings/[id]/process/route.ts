import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { processSessionRecording } from "@/services/session-recording-processing-service";
import { ServiceError } from "@/services/service-error";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = await request.json().catch(() => null) as { transcribeOnly?:boolean;teacherAcknowledgedExternalProcessing?: unknown } | null;
    if (body?.transcribeOnly!==true && body?.teacherAcknowledgedExternalProcessing !== true) {
      throw new ServiceError("处理录音前须向教师说明音频可能交给已配置的外部转写或模型服务", 400);
    }
    const { segments, ...recording } = await processSessionRecording((await params).id,{transcribeOnly:body?.transcribeOnly===true});
    return NextResponse.json({
      ...recording,
      segments: segments.map(({ relativeLocator: _, ...segment }) => segment),
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
    const safe = safeApiError(error, "处理课次录音失败");
    return NextResponse.json(apiErrorBody(safe), { status: safe.status });
  }
}
