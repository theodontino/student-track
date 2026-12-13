import { NextRequest, NextResponse } from "next/server";
import { ApiError, apiErrorBody, safeApiError } from "@/lib/api-errors";
import {
  QuestionAssetFileMissingError,
  QuestionAssetNotFoundError,
  readQuestionAsset,
} from "@/services/question-asset-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const trimmedId = id.trim();
    if (!trimmedId) {
      return NextResponse.json(
        apiErrorBody(new ApiError("资源 ID 不能为空", 400, "invalid_request", false)),
        { status: 400 },
      );
    }

    const { asset, buffer } = await readQuestionAsset(trimmedId);
    const headers: Record<string, string> = {
      "Content-Type": asset.mimeType,
      "Content-Length": String(buffer.byteLength),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    };
    if (asset.mimeType.toLowerCase().includes("svg")) {
      headers["Content-Security-Policy"] = "sandbox";
    }

    return new NextResponse(new Uint8Array(buffer), { status: 200, headers });
  } catch (error) {
    if (error instanceof QuestionAssetNotFoundError || error instanceof QuestionAssetFileMissingError) {
      return NextResponse.json(
        apiErrorBody(new ApiError("题目资源不存在", 404, "not_found", false)),
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }
    const failure = safeApiError(error, "读取题目资源失败");
    return NextResponse.json(apiErrorBody(failure), {
      status: failure.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
