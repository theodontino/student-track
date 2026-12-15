// Synthetic-only MCP Apps probe. Kept separate from the production operation catalog.
import { createInterface } from "node:readline";
import { fallback, mimeType, resource, uri } from "./resource";

const tool = {
  name: "example_report",
  description: "Read a fixed synthetic report",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: { ui: { resourceUri: uri } },
};
const descriptor = { name: "example", uri, mimeType };
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  let id: unknown = null;
  const reply = (body: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
  const ok = (result: object) => reply({ result });
  try {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    id = message.id;
    const { method, params } = message;
    if (method === "initialize")
      return ok({
        protocolVersion: "2025-06-18",
        capabilities: { resources: {}, tools: {} },
        serverInfo: { name: "st-example", version: "1.0.0" },
      });
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools: [tool] });
    if (method === "resources/list") return ok({ resources: [descriptor] });
    if (method === "resources/templates/list") return ok({ resourceTemplates: [] });
    if (method === "resources/read" && params?.uri === uri) return ok({ contents: [resource()] });
    const args = params?.arguments;
    if (
      method === "tools/call" &&
      params?.name === tool.name &&
      (args === undefined || (args && typeof args === "object" && !Array.isArray(args) && !Object.keys(args).length))
    ) {
      return ok({ content: [{ type: "text", text: fallback }] });
    }
    reply({ error: { code: -32601, message: "Unsupported example request" } });
  } catch {
    reply({ error: { code: -32603, message: "Example unavailable" } });
  }
});
