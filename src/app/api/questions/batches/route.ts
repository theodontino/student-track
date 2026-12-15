import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { CreatePaperIntakeBatchInputSchema } from "@/lib/contracts/paper-intake";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  createPaperIntakeBatch,
  listPaperIntakeBatches,
} from "@/services/paper-batch-intake-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const batches = await listPaperIntakeBatches({
      classId: sp.get("classId")?.trim() || undefined,
      sessionId: sp.get("sessionId")?.trim() || undefined,
      status: sp.get("status")?.trim() || undefined,
      sourceMaterialId: sp.get("sourceMaterialId")?.trim() || undefined,
    });
    return NextResponse.json({ batches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取收卷批次列表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const raw = await request.json().catch(() => null);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError("请求体必须为 JSON 对象", 400, "invalid_request", false);
    }
    const parsed = CreatePaperIntakeBatchInputSchema.parse(raw);
    const created = await createPaperIntakeBatch(parsed);
    return NextResponse.json(created, {
      status: created.deduplicated ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return questionBankRouteError(error, "创建收卷批次失败");
  }
}
