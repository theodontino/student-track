import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import {
  getStepClassroomPresetPreview,
  queueStepClassroomPreset,
} from "@/services/step-direct-bridge-service";

export async function GET(
  _request: NextRequest,
  context: RouteContext<"/api/step-bridge/sessions/[id]/preset">,
) {
  try {
    const { id } = await context.params;
    return NextResponse.json(await getStepClassroomPresetPreview(id));
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 课次预览失败");
  }
}

export async function POST(
  _request: NextRequest,
  context: RouteContext<"/api/step-bridge/sessions/[id]/preset">,
) {
  try {
    const { id } = await context.params;
    return NextResponse.json(await queueStepClassroomPreset(id), { status: 201 });
  } catch (error) {
    return stepBridgeRouteError(error, "准备 STEP 课次发送失败");
  }
}
