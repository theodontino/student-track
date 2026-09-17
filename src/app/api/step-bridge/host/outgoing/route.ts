import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import {
  getNextQueuedStepPreset,
  markStepPresetDelivered,
} from "@/services/step-direct-bridge-service";

const deliverySchema = z.object({
  transferId: z.string().trim().min(1).max(200),
  revision: z.number().int().min(1),
  pairId: z.string().trim().min(1).max(200).optional(),
}).strict();

export async function GET(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    const queued = await getNextQueuedStepPreset();
    return queued ? NextResponse.json(queued) : new NextResponse(null, { status: 204 });
  } catch (error) {
    return stepBridgeRouteError(error, "读取待发送 STEP 课次失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    const input = deliverySchema.parse(await request.json().catch(() => null));
    return NextResponse.json({ transfer: await markStepPresetDelivered(input) });
  } catch (error) {
    return stepBridgeRouteError(error, "确认 STEP 课次送达失败");
  }
}
