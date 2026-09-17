import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import {
  applyStepBridgeControlAction,
  stepBridgeRuntimeStatus,
} from "@/lib/step-bridge-runtime-state";
import { getStepBridgeInboxSummary } from "@/services/step-direct-bridge-service";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start_pairing") }).strict(),
  z.object({ action: z.literal("cancel_pairing") }).strict(),
  z.object({ action: z.literal("forget_pairing") }).strict(),
  z.object({ action: z.literal("set_receive"), enabled: z.boolean() }).strict(),
]);

async function statusResponse() {
  return {
    ...stepBridgeRuntimeStatus(),
    inbox: await getStepBridgeInboxSummary(),
  };
}

export async function GET() {
  try {
    return NextResponse.json(await statusResponse(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 直连状态失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const input = actionSchema.parse(await request.json().catch(() => null));
    applyStepBridgeControlAction(input);
    return NextResponse.json(await statusResponse(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "更新 STEP 直连状态失败");
  }
}
