import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { agentCapabilities } from "@/lib/agent-operations";

const script = fileURLToPath(new URL("../../bin/st-agent.mjs", import.meta.url));
const token = "test-agent-token-0123456789abcdef0123456789";
const seen: Array<{ method: string; authorization: string | undefined; disclosure: string | undefined; body: unknown }> = [];
let directoryRevision = 1;
let offline = false;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  seen.push({ method: request.method ?? "", authorization: request.headers.authorization,
    disclosure: request.headers["x-st-agent-data-disclosure"] as string | undefined,
    body: body ? JSON.parse(body) : null });
  response.setHeader("Content-Type", "application/json");
  const operation = body && JSON.parse(body).operation;
  if (operation === "list_teaching_skills") {
    if (offline) return response.destroy();
    return response.end(JSON.stringify({operation,resource:{skills:[
      {id:"test-workflow",revision:directoryRevision++,name:"合成教师私有标题",base:"st-research",enabled:true},
    ]}}));
  }
  if (operation === "step_skill_run" && JSON.parse(body).expectedRevision === 7) {
    response.statusCode=409;
    return response.end(JSON.stringify({state:"blocked",error:{code:"conflict"}}));
  }
  response.end(JSON.stringify(request.method === "GET" ? {
    version: agentCapabilities.version, productVersion: "test-1", dataDisclosure: "test disclosure",
    operations: agentCapabilities.operations,
    requestSchema: agentCapabilities.requestSchema,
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

async function run(args: string[], input = "", acknowledged = true, restricted:boolean|"synthetic" = false) {
  const child = spawn(process.execPath, [script, ...args], { env: {
    ...process.env, STUDENT_TRACK_AGENT_URL: `http://127.0.0.1:${port}/api/agent/v1`,
    STUDENT_TRACK_AGENT_TOKEN: token,
    STUDENT_TRACK_MCP_PROFILE: restricted==="synthetic"?"synthetic":"",
    STUDENT_TRACK_SKILLS_ONLY: restricted===true ? "1" : "0",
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
  for (const opName of ["get_feedback_items", "submit_feedback_drafts"]) {
    const opDetail = await run(["catalog", opName]);
    expect(opDetail.code).toBe(0);
    expect(JSON.parse(opDetail.stdout).requestSchema.properties.operation.const).toBe(opName);
  }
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
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "student_track_get_feedback_items", arguments: { planId: "plan-1", statuses: ["evidence_ready"], includeFinalText: false } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "student_track_submit_feedback_drafts", arguments: { planId: "plan-1", requestKey: "batch-req-0001", drafts: [{ itemId: "item-1", expectedItemRevision: 1, finalText: "家长您好，张三本节课表现稳定。" }] } } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "student_track_get_feedback_items", arguments: { planId: "   " } } },
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "student_track_submit_feedback_drafts", arguments: { planId: "plan-1", requestKey: "batch-req-0002", drafts: [] } } },
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "student_track_submit_feedback_drafts", arguments: { planId: "plan-1", requestKey: "batch-req-0003", drafts: [{ itemId: "item-1", expectedItemRevision: 0, finalText: "invalid" }] } } },
  ];
  const result = await run(["mcp"], `${messages.map((message) => JSON.stringify(message)).join("\n")}\n`);
  expect(result.code).toBe(0);
  const replies = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  expect(replies).toHaveLength(9);
  expect(replies[1].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    "student_track_research",
    "student_track_catalog",
    "student_track_call",
    "student_track_get_feedback_items",
    "student_track_submit_feedback_drafts",
    "student_track_skills",
    "student_track_skill_run",
  ]);
  expect(JSON.parse(replies[3].result.content[0].text).state).toBe("completed");
  expect(seen.at(-3)?.body).toEqual({
    operation: "get_feedback_items",
    planId: "plan-1",
    statuses: ["evidence_ready"],
    includeFinalText: false,
  });
  expect(seen.at(-2)?.body).toEqual({
    operation: "submit_feedback_drafts",
    planId: "plan-1",
    requestKey: "batch-req-0001",
    drafts: [{ itemId: "item-1", expectedItemRevision: 1, finalText: "家长您好，张三本节课表现稳定。" }],
  });
  expect(replies[6].error.code).toBe(-32602);
  expect(replies[7].error.code).toBe(-32602);
  expect(replies[8].result).toBeDefined();
  expect(seen.at(-1)?.body).toMatchObject({ drafts: [{ expectedItemRevision: 0 }] });
  expect(result.stdout).not.toContain(token);
});

const skillList = { method: "tools/list" };
const invoke = (name:string, args:object) => ({ method:"tools/call", params:{ name, arguments:args } });
async function exchange(messages: object[], acknowledged = true, restricted:boolean|"synthetic" = false) {
  const input = messages.map((m,i)=> JSON.stringify({jsonrpc:"2.0", id:i+1, ...m})).join("\n")+"\n";
  const output = await run(["mcp"],input,acknowledged,restricted);
  expect(output.code).toBe(0);
  expect(output.stdout).not.toContain(token);
  const replies = output.stdout.trim().split("\n").map(line=>JSON.parse(line));
  expect(replies).toHaveLength(messages.length);
  return replies;
}

test("skill discovery tolerates offline servers and never fetches private workflow data without disclosure",async()=>{
  const count=seen.length;
  const denied=await exchange([skillList,invoke("student_track_skills",{})],false);
  expect(seen).toHaveLength(count);
  expect(denied[1].result.isError).toBe(true);
  offline=true;
  try {
    const [fallback] = await exchange([skillList]);
    expect(fallback.result.tools).toEqual(denied[0].result.tools);
    expect(fallback.result.tools).toContainEqual(expect.objectContaining({name:"student_track_skills"}));
  } finally { offline=false; }
});

test("cached MCP tools fetch fresh revisions, preserve Apps and keep workflow text out of tool descriptions",async()=>{
  directoryRevision=1;
  const [init,listing,first,second] = await exchange([
    {method:"initialize",params:{capabilities:{extensions:{"io.modelcontextprotocol/ui":{mimeTypes:["text/html;profile=mcp-app"]}}}}},
    skillList, invoke("student_track_skills",{}), invoke("student_track_skills",{operation:"list_teaching_skills"}),
  ]);
  expect(init.result.instructions).toContain("student_track_skills");
  expect(listing.result.tools).toContainEqual(expect.objectContaining({name:"student_track_report"}));
  expect(JSON.stringify(listing.result.tools)).not.toContain("合成教师私有标题");
  expect(JSON.parse(first.result.content[0].text).resource.skills[0].revision).toBe(2);
  expect(JSON.parse(second.result.content[0].text).resource.skills[0].revision).toBe(3);
});

test("MCP skill dispatch preserves ordered composition, scoped calls and stale revision errors, and blocks unrelated operations",async()=>{
  const scope={semesterId:"test-sem",classId:"test-class",skills:[{id:"test-workflow",revision:3},{id:"st-lesson-prep",revision:1}]};
  const requests=[
    {operation:"compose_teaching_skills",...scope},
    {operation:"start_skill_run",...scope,goal:"合成教研",requestKey:"test-start"},
    {operation:"get_skill_run",runId:"test-run"},
    {operation:"step_skill_run",runId:"test-run",expectedRevision:7,action:"call",requestKey:"test-step",request:{operation:"get_question_matrix",semesterId:scope.semesterId}},
  ];
  const before=seen.length;
  const replies=await exchange([
    ...requests.map((args,i)=>invoke(i===0?"student_track_skills":"student_track_skill_run",args)),
    invoke("student_track_skill_run",{operation:"rc_execute_approved"}),
    invoke("student_track_skills",{operation:"step_skill_run"}),
  ]);
  expect(seen.slice(before).map(v=>v.body)).toEqual(requests);
  expect(seen.slice(before).every(v=>v.disclosure==="acknowledged" && v.method==="POST")).toBe(true);
  expect(replies[3].result.isError).toBe(true);
  expect(JSON.parse(replies[3].result.content[0].text).error.code).toBe("conflict");
  expect(replies.slice(4).map(v=>v.error.code)).toEqual([-32602,-32602]);
});

test("st-skills exposes only skill and scope tools and blocks direct or disguised business writes",async()=>{
  const before=seen.length;
  const scopeQueries = ["list_semesters","list_classes","list_students","list_sessions"].map(operation =>
    operation==="list_semesters" ? {operation} : {operation,semesterId:"test-sem"});
  const [init,listing,...calls] = await exchange([
    {method:"initialize",params:{capabilities:{extensions:{"io.modelcontextprotocol/ui":{mimeTypes:["text/html;profile=mcp-app"]}}}}},
    skillList,
    ...scopeQueries.map(args=>invoke("student_track_scope",args)),
    invoke("student_track_skills",{}),
    invoke("student_track_skill_run",{operation:"get_skill_run",runId:"test-run"}),
    invoke("student_track_scope",{operation:"create_student"}),
    invoke("student_track_call",{request:{operation:"create_student"}}),
    invoke("student_track_submit_feedback_drafts",{planId:"test"}),
    invoke("student_track_report",{semesterId:"test",classId:"test"}),
    invoke("student_track_skill_run",{operation:"rc_execute_approved"}),
    invoke("student_track_skills",{operation:"submit_feedback_drafts"}),
  ],true,true);
  expect(init.result.serverInfo.name).toBe("st-skills");
  expect(listing.result.tools.map((tool:{name:string})=>tool.name)).toEqual(["student_track_scope","student_track_skills","student_track_skill_run"]);
  expect(calls.slice(6).every(reply=>reply.error.code===-32602)).toBe(true);
  expect(seen.slice(before).map(v=>v.body)).toEqual([
    {operation:"list_teaching_skills"},...scopeQueries,{operation:"list_teaching_skills"},{operation:"get_skill_run",runId:"test-run"},
  ]);
});

test("unified synthetic host advertises and enforces the same scope for every alias",async()=>{
  const before=seen.length;
  const [init,list,catalog,read,save,write,draft]=await exchange([
    {method:"initialize"},skillList,invoke("student_track_catalog",{}),
    invoke("student_track_call",{request:{operation:"list_classes"}}),
    invoke("student_track_call",{request:{operation:"plan_lesson",action:"save"}}),
    invoke("student_track_call",{request:{operation:"create_student"}}),
    invoke("student_track_submit_feedback_drafts",{planId:"test",drafts:[{}]}),
  ],true,"synthetic");
  expect(init.result.serverInfo.name).toBe("student-track");
  const tools=list.result.tools.map((t:{name:string})=>t.name);
  expect(tools).toContain("student_track_skills");
  expect(tools).toContain("student_track_call");
  expect(tools).not.toContain("student_track_submit_feedback_drafts");
  expect(catalog.result.content[0].text).not.toContain("create_student");
  expect(read.result.isError).toBe(false);
  for(const reply of [save,write,draft])expect(reply.result?.isError||reply.error).toBeTruthy();
  expect(seen.slice(before).map(v=>v.body).filter(Boolean)).toEqual([{operation:"list_teaching_skills"},{operation:"list_classes"}]);
});

test("research entry selects a compact read and rejects operation substitution",async()=>{
  const before=seen.length;
  const [, ,denied]=await exchange([invoke("student_track_research",{topic:"示例"}),
    invoke("student_track_research",{dataset:"sessions"}),invoke("student_track_research",{operation:"create_student"})],true,"synthetic");
  expect(denied.error.code).toBe(-32602);
  expect(seen.slice(before).map(v=>v.body)).toEqual([{operation:"get_research_context",topic:"示例"},{operation:"get_research_dataset",dataset:"sessions"}]);
});
