"use client";
import {useEffect,useRef,useState} from "react";
import {Bot,RefreshCw,Terminal,Workflow} from "lucide-react";
import Link from "next/link";
import styles from "./assistants.module.css";

const labels={codex:"Codex",workbuddy:"WorkBuddy"};
const states={registered:"已登记",idle:"未接入",missing:"请先启动一次宿主",conflict:"同名配置冲突，已保留原配置",unavailable:"连接程序不可用",error:"配置无法安全读写，请检查后重试"};
type Host=keyof typeof labels;
type Data={available:boolean;ready:boolean;hosts:Record<Host,keyof typeof states>};

export default function Assistants(){
  const [data,set]=useState<Data>();
  const [notice,say]=useState("");
  const [busy,wait]=useState(true);
  const secret=useRef<HTMLInputElement>(null);
  async function update(host?:Host|"both",action="connect"){
    const headers=new Headers({"x-st-settings":"mcp"});
    if(host){
      const value=secret.current?.value;
      if(!value){secret.current?.focus();say("请输入教师口令后确认。");return}
      secret.current!.value="";
      headers.set("x-st-teacher-confirmation",value);
      headers.set("content-type","application/json");
    }
    wait(true);say("");
    try{
      const response=await fetch("/api/system/mcp",{headers,method:host?"POST":"GET",body:host?JSON.stringify({host,action}):undefined});
      const result=await response.json();
      if(!response.ok){say(result.error||"检查失败");return}
      set(result);
      if(host&&result.available){
        const names=host==="both"?["codex","workbuddy"]:[host];
        say(names.every(k=>result.hosts[k]===(action==="connect"?"registered":"idle"))?
          "配置已更新。重新打开宿主或刷新 MCP 后生效。":"部分配置未更新，请查看各宿主状态。");
      }
    }catch{say("无法访问本机 ST，请重新检查。")}finally{wait(false)}
  }
  useEffect(()=>{void update()},[]);
  return <main className={styles.panel}>
    <header><h2>外部助教</h2><button disabled={busy} onClick={()=>update()}><RefreshCw size={14}/>{busy?"检查中":"检查连接"}</button></header>
    {data?.available===false?<p>当前实例未开放本机 MCP 配置。请在独立合成环境中操作。</p>:data&&<>
      <section><header><strong>Student Track MCP</strong><b>{data.ready?"服务可用":"服务不可用"}</b></header>
      <p>合成教学库 · 3737　查询、教案预览与技能运行</p>
      {(Object.keys(labels) as Host[]).map(h=>{
        const status=data.hosts[h],linked=status==="registered";
        const Icon=h==="codex"?Terminal:Bot;
        return <div key={h} className={styles.row}><Icon size={19}/><strong>{labels[h]}</strong>
          <span>{states[status]}</span><button disabled={busy||(!linked&&(!data.ready||status!=="idle"))}
          onClick={()=>update(h,linked?"disconnect":"connect")}>{linked?"断开":"接入"}</button></div>
      })}
      <p>检查会验证配置和 MCP 能否读取技能目录。已登记的宿主仍需自行加载配置。断开后请重启宿主以结束旧连接。</p></section>
      <section><strong>授权本机助教</strong>
      <p>宿主的模型可能接收共享流程和合成数据。接入会备份现有配置，合并旧演练入口，保留其他服务。教师口令只用于本次确认。</p>
      <div className={styles.actions}><input ref={secret} type="password" autoComplete="off" placeholder="教师确认口令" aria-label="教师确认口令"/>
      <button disabled={busy||!data.ready} onClick={()=>update("both")}>一键接入两个助教</button></div></section>
      <Link href="/teaching?view=methods"><Workflow size={16}/>管理共享技能与运行记录 →</Link>
    </>}
    <p role="status">{notice}</p>
  </main>
}
