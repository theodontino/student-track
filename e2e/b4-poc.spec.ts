import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";

function rpc(args: string[], requests: object[], endpoint: string) {
  const result = spawnSync(process.execPath, args, {
    env: { ...process.env, STUDENT_TRACK_AGENT_URL: endpoint },
    input: requests.map((request, i) => JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...request })).join("\n") + "\n",
    encoding: "utf8",
    timeout: 30000,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test("isolated ST Web and synthetic MCP Apps resource", async ({ page, request, baseURL }) => {
  test.setTimeout(90000);
  const endpoint = baseURL + "/api/agent/v1";
  expect((await request.get(endpoint)).status()).toBe(401);
  const initialize = {
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "example", version: "1" } },
  };
  const [, catalog] = rpc(
    ["bin/st-agent.mjs", "mcp"],
    [initialize, { method: "tools/call", params: { name: "student_track_catalog", arguments: {} } }],
    endpoint,
  );
  expect(catalog.result.isError).toBe(false);
  expect(JSON.parse(catalog.result.content[0].text).operations.length).toBeGreaterThan(0);

  const [, list, summary, resource, denied] = rpc(
    ["--import", "tsx", "scripts/b4-poc/stdio.ts"],
    [
      initialize,
      { method: "tools/list" },
      { method: "tools/call", params: { name: "example_report" } },
      { method: "resources/read", params: { uri: "ui://st-example/report.html" } },
      { method: "tools/call", params: { name: "example_report", arguments: { action: "write" } } },
    ],
    endpoint,
  );
  expect(denied.error).toBeTruthy();
  const content = resource.result.contents[0];
  expect(content.uri).toBe(list.result.tools[0]._meta.ui.resourceUri);
  expect(content.mimeType).toBe("text/html;profile=mcp-app");
  expect(summary.result.content[0].text).toContain("可复制任务");

  // Inject only into the isolated test page. No app route or production host registration.
  await page.goto("/questions");
  await page.evaluate((html: string) => {
    const frame = document.createElement("iframe");
    frame.sandbox.add("allow-scripts");
    frame.title = "example";
    frame.style.cssText = "position:fixed;right:16px;top:24px;z-index:10000;background:Canvas";
    frame.width = "340";
    frame.height = "640";
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || event.data?.method !== "ui/initialize") return;
      frame.contentWindow?.postMessage(
        { jsonrpc: "2.0", id: event.data.id, result: { protocolVersion: "2026-01-26" } },
        "*",
      );
    });
    frame.srcdoc = html;
    document.body.prepend(frame);
  }, content.text);
  const app = page.frameLocator('iframe[title="example"]');
  await expect(app.getByRole("img")).toHaveAccessibleName("2 → 3 → 4");
  await app.getByRole("checkbox").check();
  await expect(app.getByRole("img")).toHaveAccessibleName("3 → 4");
  await app.locator("summary").click();
  await expect(app.getByText(/H₂SO₄/)).toBeVisible();
  await expect(app.getByText(/begin\{array\}/)).toBeVisible();
  await expect(app.getByText("出现沉淀")).toBeVisible();
  await expect(app.getByText(/缺图/).first()).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(app.getByRole("checkbox")).toBeChecked();
  expect(await app.locator("body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
