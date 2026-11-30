import { NextRequest, NextResponse } from "next/server";
import { analyzeClassroomTranscript, getTranscriptWorkspace, saveTranscriptEdits } from "@/services/classroom-transcript-service";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";

const json = (value: unknown) => NextResponse.json(value, { headers: { "Cache-Control": "no-store" } });
function failure(error: unknown) {
  if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  const safe = safeApiError(error, "处理逐字稿失败，请稍后重试");
  return NextResponse.json(apiErrorBody(safe), { status: safe.status, headers: { "Cache-Control": "no-store" } });
}
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, { params }: Context) {
  try { return json(await getTranscriptWorkspace((await params).id, request.nextUrl.searchParams.get("draftId") ?? undefined)); }
  catch (error) { return failure(error); }
}
export async function POST(request: NextRequest, { params }: Context) {
  try {
    const body = await request.json();
    return json(await analyzeClassroomTranscript((await params).id, body?.rawText));
  } catch (error) { return failure(error); }
}
export async function PATCH(request: NextRequest, { params }: Context) {
  try {
    const body = await request.json();
    if (typeof body?.draftId !== "string") throw new ServiceError("请指定逐字稿草案", 400);
    return json(await saveTranscriptEdits((await params).id, body.draftId, body.edits));
  } catch (error) { return failure(error); }
}
