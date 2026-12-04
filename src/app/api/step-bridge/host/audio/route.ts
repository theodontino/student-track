import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import { receiveStepAudioSegment } from "@/services/step-media-bridge-service";

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    return NextResponse.json(await receiveStepAudioSegment(await request.json().catch(() => null)));
  } catch (error) {
    return stepBridgeRouteError(error, "接收 STEP 课次录音失败");
  }
}
