import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  getAgentUiProtocolManifest,
  renderReportDefinitionToMarkdown,
} from "@/services/b4-ui/agent-host-adapter";
import { parseReportDefinition } from "@/lib/b4-ui/catalog";
import { ServiceError } from "@/services/service-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const renderSchema = z.strictObject({
  surface: z.enum(["markdown_chat", "cli_json"]),
  definition: z.unknown(),
});

export async function GET() {
  return NextResponse.json(getAgentUiProtocolManifest(), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = renderSchema.parse(body);
    if (parsed.surface === "markdown_chat") {
      const rendered = renderReportDefinitionToMarkdown(parsed.definition);
      if (!rendered.ok) {
        throw new ServiceError(`动态 UI 协议校验失败: ${rendered.error}`, 400);
      }
      return NextResponse.json(
        { surface: "markdown_chat", markdown: rendered.markdown },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const validated = parseReportDefinition(parsed.definition);
    if (!validated.ok) throw new ServiceError(`动态 UI 协议校验失败: ${validated.error}`, 400);
    return NextResponse.json(
      { surface: "cli_json", manifest: getAgentUiProtocolManifest(), definition: validated.value },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return questionBankRouteError(error, "处理 Agent 动态 UI 协议适配失败");
  }
}
