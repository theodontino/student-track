import {randomUUID} from "node:crypto";
import {existsSync,lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from "node:fs";
import {join,isAbsolute} from "node:path";
import {isDeepStrictEqual as equal} from "node:util";
import {parse} from "smol-toml";

export type Host = "codex"|"workbuddy";
export type Action = "check"|"connect"|"disconnect";
const key="student-track";
const ack={STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED:"1"};

function config(host:Host,home:string){
  const dir=join(home,host==="codex"?".codex":".workbuddy");
  const file=join(dir,host==="codex"?"config.toml":"mcp.json");
  const script=join(home,".local/share/st-skill-sandbox/app/bin/st-skill-sandbox.mjs");
  const command=process.execPath;
  const legacy={...(host==="workbuddy"?{type:"stdio"}:{}),command,args:[script],env:ack};
  return {dir,file,script,legacy,entry:{...legacy,args:[script,key]}};
}
function documentFor(host:Host,raw:string) {
  const obj=host==="codex"?parse(raw):JSON.parse(raw);
  const field=host==="codex"?"mcp_servers":"mcpServers";
  if(!obj||typeof obj!=="object"||Array.isArray(obj))throw Error();
  const entries=obj[field]??={};
  if(!entries||typeof entries!=="object"||Array.isArray(entries))throw Error();
  return {obj,entries};
}

// Keep unrelated TOML sections, comments and ordering. Fail closed if re-parsing
// gives any difference outside the exact entries managed here.
function replaceSections(raw:string,remove:Set<string>,entry:ReturnType<typeof config>["entry"]|null){
  let skip=false;
  let output=raw.split(/(?<=\n)/).filter(line=>{
    if(line.trimStart().startsWith("[")){
      const section=line.trim().match(/^\[mcp_servers\.([\w-]+)(?:\.env)?\]$/);
      skip=!!section&&remove.has(section[1]);
    }
    return !skip;
  }).join("");
  if(entry)output=output.trimEnd()+"\n\n[mcp_servers.student-track]\ncommand = "+JSON.stringify(entry.command)+
    "\nargs = "+JSON.stringify(entry.args)+"\n\n[mcp_servers.student-track.env]\nSTUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED = \"1\"\n";
  return output;
}
function read(file:string){
  if(!existsSync(file))return null;
  const info=lstatSync(file);
  if(!info.isFile()||info.size>4_000_000)throw Error();
  return readFileSync(file,"utf8");
}
function save(file:string,old:string|null,next:string){
  const suffix=randomUUID();
  const tmp=file+".st-"+suffix;
  try{
    writeFileSync(tmp,next,{mode:0o600,flag:"wx"});
    if(read(file)!==old)throw Error();
    if(old!==null)writeFileSync(file+".st-"+suffix+".bak",old,{mode:0o600,flag:"wx"});
    if(read(file)!==old)throw Error();
    renameSync(tmp,file);
  }finally{if(existsSync(tmp))unlinkSync(tmp)}
}

export function manageHost(host:Host,action:Action,home:string){
  try{
    if(!isAbsolute(home))return "unavailable";
    const {dir,file,entry,legacy,script}=config(host,home);
    if(!existsSync(dir)||!lstatSync(dir).isDirectory())return "missing";
    const old=read(file);
    const raw=old??(host==="codex"?"":"{}");
    const {obj,entries}=documentFor(host,raw);
    const existing=Object.hasOwn(entries,key);
    if(existing&&!equal({...entries[key],env:{...entries[key]?.env}},entry))return "conflict";
    const remove=new Set<string>();
    if(action==="disconnect"){
      if(!existing)return "idle";
      remove.add(key);
    }else{
      if(!existsSync(script))return "unavailable";
      if(action==="check")return existing?"registered":"idle";
      const skills=entries["st-skills"];
      if(skills&&equal({...skills,env:{...skills.env}},legacy))remove.add("st-skills");
      const trial=entries["st-trial"];
      if(host==="workbuddy"&&trial?.command===entry.command&&
        /^\/private\/tmp\/st-sim\.[\w-]+\/workbuddy\.mjs$/.test(trial.args?.[0])&&
        equal(trial,{command:entry.command,type:"stdio",args:[trial.args[0]]}))remove.add("st-trial");
      if(existing&&!remove.size)return "registered";
    }
    for(const name of remove)delete entries[name];
    const add=action==="connect"&&!existing;
    if(add)entries[key]=entry;
    const next=host==="codex"?replaceSections(raw,remove,add?entry:null):JSON.stringify(obj,null,2)+"\n";
    const parsed=documentFor(host,next);
    if(!equal(JSON.parse(JSON.stringify(parsed.obj)),JSON.parse(JSON.stringify(obj))))return "conflict";
    save(file,old,next);
    return action==="connect"?"registered":"idle";
  }catch{return "error"}
}

export function hostHome(){
  const home=process.env.STUDENT_TRACK_MCP_HOST_HOME;
  if(!home||!isAbsolute(home)||process.platform!=="darwin")return null;
  const root=join(home,".local/share/st-skill-sandbox");
  if(process.cwd()!==join(root,"app")||process.env.STUDENT_TRACK_AGENT_ENABLED!=="1"||
    process.env.DATABASE_URL!=="file:"+join(root,"runtime/skills.db")||
    process.env.STUDENT_TRACK_BASE_URL!=="http://127.0.0.1:3737")return null;
  return home;
}

// Probe only our own stdio bridge, never execute commands read from a host file.
export async function checkBridge(home:string){
  const {spawn}=await import("node:child_process");
  const {entry}=config("codex",home);
  return new Promise<boolean>(resolve=>{
    const child=spawn(entry.command,entry.args,{env:{HOME:home,NODE_ENV:process.env.NODE_ENV,...ack},timeout:8000});
    let output="";
    child.stdout.on("data",chunk=>{output+=chunk;if(output.length>1_000_000)child.kill()});
    child.stderr.resume();
    child.on("error",()=>resolve(false));
    child.stdin.on("error",()=>resolve(false));
    child.on("close",code=>{
      try{
        const [hello,list,skills]=output.trim().split("\n").map(line=>JSON.parse(line).result);
        resolve(code===0&&hello.serverInfo.name===key&&list.tools.some((t:{name:string})=>t.name==="student_track_call")&&
          !skills.isError&&Array.isArray(JSON.parse(skills.content[0].text).resource.skills));
      }catch{resolve(false)}
    });
    child.stdin.end(["initialize","tools/list","tools/call"].map((method,index)=>
      JSON.stringify({jsonrpc:"2.0",id:index+1,method,params:index===2?{name:"student_track_skills",arguments:{}}:{}})).join("\n")+"\n");
  });
}
