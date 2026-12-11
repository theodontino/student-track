#!/usr/bin/env node
import { createInterface } from "node:readline";

const endpoint = (() => {
  const url = new URL(process.env.STUDENT_TRACK_AGENT_URL || "http://127.0.0.1:3000/api/agent/v1");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.pathname !== "/api/agent/v1" || url.username || url.password || url.search || url.hash) {
    throw new Error("Agent URL 必须是本机回环的 /api/agent/v1 HTTP 入口");
  }
  return url;
})();

function token() {
  const value = process.env.STUDENT_TRACK_AGENT_TOKEN;
  if (!value || value.length < 32) throw new Error("请在环境变量 STUDENT_TRACK_AGENT_TOKEN 中配置 Agent Token");
  return value;
}

async function request(method, body) {
  if (method === "POST" && process.env.STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED !== "1") {
    throw new Error("先向教师说明学生数据可能进入外部模型；完成说明后设置 STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED=1");
  }
  const response = await fetch(endpoint, {
    method,
    headers: {
      Authorization: `Bearer ${token()}`,
      ...(method === "POST" ? { "Content-Type": "application/json", "X-ST-Agent-Data-Disclosure": "acknowledged" } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const data = await response.json();
  return { ok: response.ok, status: response.status, data };
}

async function catalog(name) {
  const found = await request("GET");
  if (!found.ok) return found;
  if (!name) return { ok: true, status: 200, data: {
    version: found.data.version, productVersion: found.data.productVersion,
    dataDisclosure: found.data.dataDisclosure,
    operations: found.data.operations.map(({ name, effect }) => ({ name, effect })),
  } };
  const operation = found.data.operations.find((item) => item.name === name);
  const schema = found.data.requestSchema.oneOf.find((item) => item.properties?.operation?.const === name);
  return operation && schema
    ? { ok: true, status: 200, data: { ...operation, requestSchema: schema } }
    : { ok: false, status: 404, data: { error: { code: "not_found", message: "未找到该 Agent 操作" } } };
}

function mcpResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value.data) }], isError: !value.ok };
}

async function mcp() {
  const tools = [
    { name: "student_track_catalog", description: "List available Student Track operations or inspect one operation's schema and recovery guidance.",
      inputSchema: { type: "object", properties: { name: { type: "string" } } } },
    { name: "student_track_call", description: "Run one Student Track operation. Inspect its schema with student_track_catalog first. Teacher disclosure and operation-specific authorization are required.",
      inputSchema: { type: "object", properties: { request: { type: "object" } }, required: ["request"] } },
    { name: "student_track_get_feedback_item", description: "Fetch one feedback plan item's frozen evidence, context, config, audit state, and itemRevision so an external agent or subagent can draft feedback without calling Student Track's internal LLM.",
      inputSchema: { type: "object", properties: { itemId: { type: "string", minLength: 1 } }, required: ["itemId"] } },
    { name: "student_track_submit_feedback_draft", description: "Submit an external agent/subagent feedback draft for one unapproved plan item, forcing reviewMode='model' and running Student Track's deterministic program audit without invoking Student Track's internal LLM.",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", minLength: 1 },
          expectedItemRevision: { type: "integer", minimum: 1 },
          finalText: { type: "string", minLength: 1 },
          composition: { type: "object" },
        },
        required: ["itemId", "expectedItemRevision", "finalText"],
      } },
  ];
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message || typeof message !== "object" || !("id" in message)) continue;
    const respond = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
    const fail = (code, text) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id,
      error: { code, message: text } })}\n`);
    try {
      if (message.method === "initialize") respond({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
        serverInfo: { name: "student-track", version: "1.4.0-beta.2" } });
      else if (message.method === "ping") respond({});
      else if (message.method === "tools/list") respond({ tools });
      else if (message.method === "tools/call") {
        const { name, arguments: args = {} } = message.params || {};
        if (name === "student_track_catalog") respond(mcpResult(await catalog(args.name)));
        else if (name === "student_track_call" && args.request && typeof args.request === "object" && !Array.isArray(args.request)) {
          respond(mcpResult(await request("POST", args.request)));
        } else if (name === "student_track_get_feedback_item" && typeof args.itemId === "string" && args.itemId.trim()) {
          respond(mcpResult(await request("POST", { operation: "get_plan_item", itemId: args.itemId.trim() })));
        } else if (
          name === "student_track_submit_feedback_draft"
          && typeof args.itemId === "string" && args.itemId.trim()
          && Number.isInteger(args.expectedItemRevision) && args.expectedItemRevision >= 1
          && typeof args.finalText === "string" && args.finalText.trim()
          && (args.composition === undefined || (args.composition && typeof args.composition === "object" && !Array.isArray(args.composition)))
        ) {
          respond(mcpResult(await request("POST", {
            operation: "edit_plan_item",
            itemId: args.itemId.trim(),
            patch: {
              expectedItemRevision: args.expectedItemRevision,
              finalText: args.finalText,
              reviewMode: "model",
              ...(args.composition ? { composition: args.composition } : {}),
            },
          })));
        } else fail(-32602, "Unknown tool or invalid request");
      } else fail(-32601, "Method not found");
    } catch (error) {
      respond(mcpResult({ ok: false, data: { error: { code: "transport_error",
        message: error instanceof Error ? error.message : "本机 Agent 入口不可用" } } }));
    }
  }
}

async function main() {
  const [command, argument] = process.argv.slice(2);
  if (command === "mcp") return mcp();
  if (command === "catalog") {
    const value = await catalog(argument);
    process.stdout.write(`${JSON.stringify(value.data)}\n`);
    if (!value.ok) process.exitCode = 1;
    return;
  }
  if (command === "call") {
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("stdin 须是一个 Agent 操作 JSON 对象");
    const value = await request("POST", body);
    process.stdout.write(`${JSON.stringify(value.data)}\n`);
    if (!value.ok) process.exitCode = 1;
    return;
  }
  throw new Error("用法：st-agent catalog [操作名] | call < request.json | mcp");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Student Track Agent CLI 失败"}\n`);
  process.exitCode = 1;
});
