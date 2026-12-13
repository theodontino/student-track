import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { pullAndIngestAndroidUsb } from "@/services/step-usb-ingest-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as { date?: string; targetSessionId?: string };
    const result = await pullAndIngestAndroidUsb({
      date: typeof body?.date === "string" && body.date.trim() ? body.date.trim() : undefined,
      targetSessionId: typeof body?.targetSessionId === "string" && body.targetSessionId.trim() ? body.targetSessionId.trim() : undefined,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "从 Android USB 拉取并入库失败");
  }
}
