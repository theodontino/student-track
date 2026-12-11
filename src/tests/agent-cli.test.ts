import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";

const script = fileURLToPath(new URL("../../bin/st-agent.mjs", import.meta.url));
const token = "test-agent-token-0123456789abcdef0123456789";
const seen: Array<{ method: string; authorization: string | undefined; disclosure: string | undefined; body: unknown }> = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  seen.push({ method: request.method ?? "", authorization: request.headers.authorization,
    disclosure: request.headers["x-st-agent-data-disclosure"] as string | undefined,
    body: body ? JSON.parse(body) : null });
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(request.method === "GET" ? {
    version: "student-track.agent.v1", productVersion: "test-1", dataDisclosure: "test disclosure",
    operations: [{ name: "list_semesters", effect: "read" }],
    requestSchema: { oneOf: [{ type: "object", properties: { operation: { const: "list_semesters" } }, required: ["operation"] }] },
  } : { operation: "list_semesters", state: "completed", resource: { semesters: [] } }));
});
let port = 0;

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server missing port");
  port = address.port;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

async function run(args: string[], input = "", acknowledged = true) {
  const child = spawn(process.execPath, [script, ...args], { env: {
    ...process.env, STUDENT_TRACK_AGENT_URL: `http://127.0.0.1:${port}/api/agent/v1`,
    STUDENT_TRACK_AGENT_TOKEN: token,
    STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED: acknowledged ? "1" : "0",
  } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.stdin.end(input);
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, stdout, stderr };
}

test("CLI discovers one schema and sends operation JSON only after disclosure", async () => {
  const detail = await run(["catalog", "list_semesters"]);
  expect(detail.code).toBe(0);
  expect(JSON.parse(detail.stdout).requestSchema.properties.operation.const).toBe("list_semesters");
  const denied = await run(["call"], '{"operation":"list_semesters"}', false);
  expect(denied.code).toBe(1);
  expect(denied.stderr).toContain("STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED");
  const called = await run(["call"], '{"operation":"list_semesters"}');
  expect(called.code).toBe(0);
  expect(JSON.parse(called.stdout).state).toBe("completed");
  expect(seen.at(-1)).toMatchObject({ method: "POST", authorization: `Bearer ${token}`,
    disclosure: "acknowledged", body: { operation: "list_semesters" } });
});

test("stdio MCP exposes catalog and forwards a call without printing the token", async () => {
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "student_track_catalog", arguments: { name: "list_semesters" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "student_track_call", arguments: { request: { operation: "list_semesters" } } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "student_track_get_feedback_item", arguments: { itemId: "item-1" } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "student_track_submit_feedback_draft", arguments: { itemId: "item-1", expectedItemRevision: 1, finalText: "家长您好，本节课表现稳定。" } } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "student_track_submit_feedback_draft", arguments: { itemId: "item-1", expectedItemRevision: 0, finalText: "invalid" } } },
  ];
  const result = await run(["mcp"], `${messages.map((message) => JSON.stringify(message)).join("\n")}\n`);
  expect(result.code).toBe(0);
  const replies = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  expect(replies).toHaveLength(7);
  expect(replies[1].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    "student_track_catalog",
    "student_track_call",
    "student_track_get_feedback_item",
    "student_track_submit_feedback_draft",
  ]);
  expect(JSON.parse(replies[3].result.content[0].text).state).toBe("completed");
  expect(seen.at(-2)?.body).toEqual({ operation: "get_plan_item", itemId: "item-1" });
  expect(seen.at(-1)?.body).toEqual({
    operation: "edit_plan_item",
    itemId: "item-1",
    patch: { expectedItemRevision: 1, finalText: "家长您好，本节课表现稳定。", reviewMode: "model" },
  });
  expect(replies[6].error.code).toBe(-32602);
  expect(result.stdout).not.toContain(token);
});
