import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { assertStepBridgeHostRequest } from "@/lib/step-bridge-host-auth";
import { getStepBridgeReceipt } from "@/services/step-direct-bridge-service";

export async function GET(request: NextRequest) {
  try {
    assertStepBridgeHostRequest(request);
    const transferId = request.nextUrl.searchParams.get("transferId")?.trim() ?? "";
    const revision = Number(request.nextUrl.searchParams.get("revision"));
    if (!transferId || !Number.isInteger(revision) || revision < 1) {
      return NextResponse.json({ error: "transferId 和 revision 无效", code: "invalid_request", retryable: false }, { status: 400 });
    }
    const receipt = await getStepBridgeReceipt(transferId, revision);
    return receipt
      ? NextResponse.json(receipt)
      : NextResponse.json({ error: "回执不存在", code: "not_found", retryable: false }, { status: 404 });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 回执失败");
  }
}
