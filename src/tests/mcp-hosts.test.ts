import {expect,it,afterEach} from "vitest";
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {parse} from "smol-toml";
import {manageHost} from "@/services/mcp-hosts";

const roots:string[]=[];
function setup(){
  const home=mkdtempSync(join(tmpdir(),"test-st-hosts-"));
  roots.push(home);
  const bin=join(home,".local/share/st-skill-sandbox/app/bin");
  mkdirSync(bin,{recursive:true});
  const script=join(bin,"st-skill-sandbox.mjs");
  writeFileSync(script,"");
  mkdirSync(join(home,".codex"));
  mkdirSync(join(home,".workbuddy"));
  return {home,script};
}
afterEach(()=>{for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true})});

it.each(["codex","workbuddy"] as const)("merges and disconnects %s without replacing other tools",host=>{
  const {home,script}=setup();
  const codex=host==="codex";
  const dir=join(home,codex?".codex":".workbuddy");
  const file=join(dir,codex?"config.toml":"mcp.json");
  const text=()=>readFileSync(file,"utf8");
  const entries=()=>codex?parse(text()).mcp_servers:JSON.parse(text()).mcpServers;
  const ack={STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED:"1"};
  const legacy={command:process.execPath,type:"stdio",args:[script],env:ack};
  const original=codex?'# keep\n[mcp_servers.st-skills]\ncommand = '+JSON.stringify(process.execPath)+'\nargs = '+JSON.stringify([script])+'\n[mcp_servers.st-skills.env]\nSTUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED = "1"\n[mcp_servers.other]\ncommand = "other"\n':
    JSON.stringify({mcpServers:{"st-skills":legacy,"st-trial":{command:process.execPath,type:"stdio",args:["/private/tmp/st-sim.test/workbuddy.mjs"]},other:{command:"other"}}});
  writeFileSync(file,original);
  expect(manageHost(host,"connect",home)).toBe("registered");
  expect(Object.keys(entries()).sort()).toEqual(["other","student-track"]);
  expect(entries().other.command).toBe("other");
  expect(manageHost(host,"connect",home)).toBe("registered");
  const backups=readdirSync(dir).filter(f=>f.endsWith(".bak"));
  expect(backups).toHaveLength(1);
  expect(readFileSync(join(dir,backups[0]),"utf8")).toBe(original);
  expect(manageHost(host,"disconnect",home)).toBe("idle");
  expect(Object.keys(entries())).toEqual(["other"]);
  if(codex)expect(text()).toContain("# keep");
  expect(manageHost(host,"connect",home)).toBe("registered");
});

it("refuses conflicting entries and malformed settings",()=>{
  const {home}=setup();
  const file=join(home,".codex/config.toml");
  for(const original of ['[mcp_servers.student-track]\ncommand = "other"','[broken']){
    writeFileSync(file,original);
    for(const action of ["connect","disconnect"] as const){
      expect(["conflict","error"]).toContain(manageHost("codex",action,home));
      expect(readFileSync(file,"utf8")).toBe(original);
    }
  }
});

it("registers both fresh hosts only after a teacher confirms on this origin",async()=>{
  const {home}=setup();
  const bridge=await import("@/services/mcp-hosts");
  const {vi}=await import("vitest");
  const {scryptSync}=await import("node:crypto");
  const salt=Buffer.alloc(16,7);
  const secret="test-teacher-confirmation";
  vi.stubEnv("STUDENT_TRACK_TEACHER_CONFIRMATION_VERIFIER",
    ["scrypt-v1",salt.toString("hex"),scryptSync(secret,salt,32).toString("hex")].join("$"));
  vi.stubEnv("STUDENT_TRACK_EDITION","full");
  vi.stubEnv("NEXT_PUBLIC_STUDENT_TRACK_EDITION","full");
  vi.spyOn(bridge,"hostHome").mockReturnValue(home);
  vi.spyOn(bridge,"checkBridge").mockResolvedValue(true);
  try{
    const {POST}=await import("@/app/api/system/mcp/route");
    const origin="http://127.0.0.1:3737";
    const post=(password:string,site=origin)=>POST(new Request(origin+"/api/system/mcp",{
      method:"POST",headers:{host:"127.0.0.1:3737",origin:site,"x-st-settings":"mcp","x-st-teacher-confirmation":password},
      body:JSON.stringify({host:"both",action:"connect"}),
    }));
    expect((await post(secret,"http://localhost:3727")).status).toBe(403);
    expect((await post("")).status).toBe(403);
    expect(readdirSync(join(home,".workbuddy"))).toEqual([]);
    expect(await (await post(secret)).json()).toMatchObject({hosts:{codex:"registered",workbuddy:"registered"}});
  }finally{vi.restoreAllMocks();vi.unstubAllEnvs()}
});
