import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import {
  getStepBridgeControlState,
  updateStepBridgeHostReport,
} from "@/lib/step-bridge-runtime-state";

const reportSchema = z.object({
  phase: z.enum(["idle", "ready", "pairing", "error"]),
  paired: z.boolean(),
  pairingCode: z.string().regex(/^\d{6}$/).optional(),
  pairId: z.string().trim().min(1).max(200).optional(),
  localNetwork: z.enum(["unknown", "ready", "denied"]),
  errorCode: z.string().trim().min(1).max(100).optional(),
}).strict();

export async function GET(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    return NextResponse.json(getStepBridgeControlState(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 直连控制状态失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    updateStepBridgeHostReport(reportSchema.parse(await request.json().catch(() => null)));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return stepBridgeRouteError(error, "更新 STEP 直连宿主状态失败");
  }
}
