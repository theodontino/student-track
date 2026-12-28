import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import { getStepAvatarBatch } from "@/services/step-media-bridge-service";

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    return NextResponse.json(await getStepAvatarBatch(await request.json().catch(() => null)));
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 学生头像失败");
  }
}
