import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import { receiveStepLocalAvatars } from "@/services/step-media-bridge-service";

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    return NextResponse.json(await receiveStepLocalAvatars(await request.json().catch(() => null)));
  } catch (error) {
    return stepBridgeRouteError(error, "接收 STEP 学生照片失败");
  }
}
