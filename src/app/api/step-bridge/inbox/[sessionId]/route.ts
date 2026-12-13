import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { getStepSessionBundle } from "@/services/step-inbox-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: NextRequest, context: { params: Promise<{ sessionId: string }> }) {
  try {
    const { sessionId } = await context.params;
    const bundle = await getStepSessionBundle(sessionId);
    return NextResponse.json({ bundle }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 课次详情失败");
  }
}