import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/b4/ui-protocol/route";
import {
  AGENT_UI_CATALOG_VERSION,
  getAgentUiProtocolManifest,
  renderReportDefinitionToMarkdown,
} from "@/services/b4-ui/agent-host-adapter";

describe("B5-06 Agent UI protocol manifest & text-host Markdown degradation", () => {
  it("exposes strict safety invariants and degrades valid st-b4-v1 definitions to clean Markdown while rejecting unknown components", () => {
    const manifest = getAgentUiProtocolManifest();
    expect(manifest.protocolVersion).toBe(AGENT_UI_CATALOG_VERSION);
    expect(manifest.safetyInvariants.noArbitraryCodeExecution).toBe(true);
    expect(manifest.safetyInvariants.teacherOnlyFormalApproval).toBe(true);
    expect(manifest.safetyInvariants.noAutoExternalSend).toBe(true);
    expect(manifest.safetyInvariants.wcgNoSendOnly).toBe(true);

    const valid = renderReportDefinitionToMarkdown({
      id: "rep-md-1",
      schemaVersion: "1.0",
      catalogVersion: AGENT_UI_CATALOG_VERSION,
      mode: "live",
      title: "高一化学实时指标",
      layoutSize: "2x1",
      queryRef: { queryId: "b4.metrics.overview", params: { semesterId: "s1" }, asOf: 1700000000000, ruleVersion: "v1" },
      actionRefs: [],
      components: [
        { id: "m1", kind: "metric_card", label: "在籍人数", value: 18, status: "ok" },
        { id: "m2", kind: "metric_card", label: "未采集指标", value: null, status: "unknown" },
      ],
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.markdown).toContain("### 高一化学实时指标");
      expect(valid.markdown).toContain("**在籍人数**: 18");
      expect(valid.markdown).toContain("**未采集指标**: 未知");
    }

    const rejected = renderReportDefinitionToMarkdown({
      catalogVersion: AGENT_UI_CATALOG_VERSION,
      id: "rep-bad",
      title: "恶意注入",
      queryRef: { queryId: "b4.metrics.overview", params: {}, asOf: 1, ruleVersion: "v1" },
      actionRefs: [],
      components: [{ id: "x", kind: "raw_html_script", html: "<script>alert(1)</script>" }],
    });
    expect(rejected.ok).toBe(false);
  });
});

it("rejects invalid CLI JSON just like Markdown", async () => {
  const definition = {
    id: "example-report", schemaVersion: "1.0", catalogVersion: AGENT_UI_CATALOG_VERSION,
    mode: "live", title: "合成报表", layoutSize: "1x1",
    queryRef: { queryId: "b4.metrics.overview", params: {}, asOf: 1, ruleVersion: "example-v1" },
    actionRefs: [], components: [{ id: "x", kind: "raw_html_script", html: "<script>example</script>" }],
  };
  const request = (body: unknown) => new NextRequest("http://localhost/api/b4/ui-protocol", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  for (const surface of ["cli_json", "markdown_chat"]) {
    expect((await POST(request({ surface, definition }))).status).toBe(400);
  }
  const result = await POST(request({ surface: "cli_json", definition: {
    ...definition, components: [{ id: "m", kind: "metric_card", label: "合成指标", value: null, status: "unknown" }],
  } }));
  expect(result.status).toBe(200);
  expect((await result.json()).definition.id).toBe(definition.id);
});
