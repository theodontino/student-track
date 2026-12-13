import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import {
  CaptureQuestionOpSchema,
  ConfirmCaptureRegionOpSchema,
} from "@/lib/contracts/question-bank-agent-ops";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  captureQuestionFromMaterial,
  confirmQuestionCaptureRegions,
} from "@/services/question-capture-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CapturePayloadSchema = CaptureQuestionOpSchema.omit({ operation: true, createdBy: true }).strict();
const ConfirmPayloadSchema = ConfirmCaptureRegionOpSchema.omit({ operation: true, createdBy: true }).strict();

export async function POST(request: NextRequest) {
  try {
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError("请求体必须为 JSON 对象", 400, "invalid_request", false);
    }

    if ("draftId" in raw) {
      const parsed = ConfirmPayloadSchema.parse(raw);
      const result = await confirmQuestionCaptureRegions({
        draftId: parsed.draftId,
        regions: parsed.regions,
        questionNo: parsed.questionNo,
        overrides: parsed.overrides,
        createdBy: "teacher",
      });
      return NextResponse.json(result, {
        status: result.status !== "captured" ? 202 : result.deduplicated ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const parsed = CapturePayloadSchema.parse(raw);
    const result = await captureQuestionFromMaterial({
      materialId: parsed.materialId,
      questionNo: parsed.questionNo,
      region: parsed.region,
      regions: parsed.regions,
      forceManualRegion: parsed.forceManualRegion,
      targetQuestionId: parsed.targetQuestionId,
      subject: parsed.subject,
      level: parsed.level,
      sectionTitle: parsed.sectionTitle,
      maxScore: parsed.maxScore,
      sharedStemOverride: parsed.sharedStemOverride,
      stemOverride: parsed.stemOverride,
      optionsOverride: parsed.optionsOverride,
      answerOverride: parsed.answerOverride,
      analysisOverride: parsed.analysisOverride,
      diagramAssetIds: parsed.diagramAssetIds,
      createdBy: "teacher",
    });

    const status = result.status === "needs_manual_region"
      ? 202
      : result.deduplicated
        ? 200
        : 201;

    return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "收题失败");
  }
}
