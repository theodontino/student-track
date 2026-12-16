#!/usr/bin/env node
// Local synthetic skill sandbox only. Do not use a host-provided token, URL or CLI subcommand.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(homedir(), ".local", "share", "st-skill-sandbox");
process.env.STUDENT_TRACK_AGENT_URL = "http://127.0.0.1:3737/api/agent/v1";
if (process.argv[2] === "student-track") process.env.STUDENT_TRACK_MCP_PROFILE = "synthetic";
else {
  delete process.env.STUDENT_TRACK_MCP_PROFILE;
  process.env.STUDENT_TRACK_SKILLS_ONLY = "1";
}
try {
  process.env.STUDENT_TRACK_AGENT_TOKEN = readFileSync(join(root,"runtime","token"), "utf8").trim();
} catch {
  process.stderr.write("st-skills 缺少合成环境凭据，请先启动独立的 3737 实例。\n");
  process.exit(1);
}
process.argv = [process.execPath, join(root, "app", "bin", "st-agent.mjs"), "mcp"];
await import("./st-agent.mjs");
