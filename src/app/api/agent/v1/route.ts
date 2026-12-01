import { NextRequest, NextResponse } from "next/server";
import { agentAccessState } from "@/lib/agent-access";
import { agentCapabilities, AgentOperationSchema } from "@/lib/agent-operations";
import { apiErrorBody, ApiError, safeApiError } from "@/lib/api-errors";
import { runAgentOperation } from "@/services/agent-workflow-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

function accessError(request: NextRequest) {
  const state = agentAccessState(request.headers.get("authorization"));
  if (state === "disabled") return NextResponse.json({ state: "blocked", error: { code: "feature_unavailable", message: "Agent 入口未启用", retryable: false } }, { status: 404, headers: noStore });
  if (state === "unauthorized") return NextResponse.json({ state: "blocked", error: { code: "unauthorized", message: "Agent 凭据无效", retryable: false } }, { status: 401, headers: noStore });
  return null;
}

export async function GET(request: NextRequest) {
  const denied = accessError(request);
  if (denied) return denied;
  return NextResponse.json(agentCapabilities, { headers: noStore });
}

export async function POST(request: NextRequest) {
  const denied = accessError(request);
  if (denied) return denied;
  try {
    if (request.headers.get("x-st-agent-data-disclosure") !== "acknowledged") {
      throw new ApiError("调用业务操作前须向教师说明学生数据可能进入 agent 配置的外部模型", 400, "invalid_request", false);
    }
    const parsed = AgentOperationSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError("Agent 操作参数无效", 400, "invalid_request", false);
    return NextResponse.json(await runAgentOperation(parsed.data), { headers: noStore });
  } catch (error) {
    const failure = safeApiError(error, "Agent 操作失败");
    return NextResponse.json({ state: "blocked", error: apiErrorBody(failure), next: ["list_work"] }, { status: failure.status, headers: noStore });
  }
}
