import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import { receiveStepClassroomResult } from "@/services/step-direct-bridge-service";

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    const receipt = await receiveStepClassroomResult(await request.json().catch(() => null));
    return NextResponse.json(receipt, { status: receipt.status === "received_pending_action" ? 202 : 200 });
  } catch (error) {
    return stepBridgeRouteError(error, "接收 STEP 课堂失败");
  }
}
