import { NextRequest, NextResponse } from "next/server";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { updateSessionConfiguration } from "@/services/session-configuration-service";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return NextResponse.json(await updateSessionConfiguration(id, await request.json()));
  } catch (error) {
    const failure = safeApiError(error, "修改课次配置失败");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}
