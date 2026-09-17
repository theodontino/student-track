import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { getStepBridgeTransfer } from "@/services/step-direct-bridge-service";

export async function GET(
  _request: NextRequest,
  context: RouteContext<"/api/step-bridge/transfers/[id]">,
) {
  try {
    const { id } = await context.params;
    const transfer = await getStepBridgeTransfer(id);
    if (!transfer) return NextResponse.json({ error: "发送记录不存在", code: "not_found", retryable: false }, { status: 404 });
    return NextResponse.json({ transfer });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 直连状态失败");
  }
}
