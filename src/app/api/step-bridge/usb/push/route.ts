import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { pushPresetToAndroidUsb } from "@/services/step-usb-ingest-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { sessionId?: string };
    if (!body?.sessionId || typeof body.sessionId !== "string") {
      return NextResponse.json({ error: "缺少 sessionId" }, { status: 400 });
    }
    const result = await pushPresetToAndroidUsb(body.sessionId.trim());
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "推送课次预置到 Android USB 失败");
  }
}
