import { NextRequest, NextResponse } from "next/server";
import { stepBridgeRouteError } from "@/app/api/step-bridge/route-error";
import { listStepInboxSessions } from "@/services/step-inbox-service";
import { getAndroidUsbStatus } from "@/services/step-usb-ingest-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const limitParam = request.nextUrl.searchParams.get("limit");
    const semesterId = request.nextUrl.searchParams.get("semesterId") || undefined;
    const limit = limitParam ? Number(limitParam) : 30;
    const [usbStatus, sessions] = await Promise.all([
      Promise.resolve(getAndroidUsbStatus()),
      listStepInboxSessions({ limit: Number.isFinite(limit) ? limit : 30, semesterId }),
    ]);
    return NextResponse.json({ usbStatus, sessions }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return stepBridgeRouteError(error, "读取 STEP 课次接收台失败");
  }
}
