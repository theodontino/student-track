"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Bot, ClipboardCopy } from "lucide-react";
import { useCommand } from "@/features/dashboard/CommandContext";
import "./WorkContext.css";

const prompts = {
  feedback: "整理本次课后材料，核对考勤、作答与观察，列出缺口并准备个性化反馈和下一讲练习建议。",
  tools: "核查当前课次的材料、作答与反馈任务，列出需要人工补充的项目。",
  history: "核查反馈计划的完成状态和未处理项目，列出可恢复的任务。",
  review: "检查反馈草稿与原始课堂证据是否一致，列出需要复核的地方。",
  inbox: "核对已接收的课堂资料、分段录音和巡堂记录，标出尚未匹配的部分。",
  score: "核查已保存的课堂评分和考勤，列出缺漏及证据，不修改原始记录。",
  wecom: "只根据已确认入库的沟通摘要梳理服务承诺。不要读取原始会话。",
  report: "按课次总结教学事实、遗留问题和建议的复查项目，列出原始证据。",
  audio: "整理已有本地转写结果，列出候选事实和无法核实的部分，不传输录音。",
};
type Mode = keyof typeof prompts;

export function WorkContext({mode,planId,batchId,scopeOverride}:{mode:Mode;planId?:string;batchId?:string;scopeOverride?:Record<string,string|undefined>}) {
  const {semesterId,scope}=useCommand();
  const [notice,setNotice]=useState("");
  const params=new URLSearchParams();
  const fields=scopeOverride??{semesterId,classId:scope?.classId,sessionCode:scope?.sessionCode,sessionId:scope?.sessionId};
  for(const [key,value] of Object.entries({...fields,planId,batchId})) if(value)params.set(key,value);
  const clients=mode==="wecom"||mode==="history"||mode==="review";
  const origin=clients?"/clients?view=relationships":"/teaching?view=schedule";
  async function copy(){
    try{
      await navigator.clipboard.writeText("Student Track · "+prompts[mode]+"\n范围 "+(params.toString()||"请先明确范围")+"\n范围有歧义时先询问。只生成候选，保留已确认与教师修改的内容。正式操作需教师授权，不发送。");
      setNotice("已复制，未发送");
    }catch{setNotice("请检查剪贴板权限")}
  }
  return <nav className="st-work-context" aria-label="任务与来源">
    <Link href={origin+"&"+params}><ArrowLeft size={13}/>{clients?"客户关系":"教学安排"}</Link>
    <span role="status">{notice}</span>
    <Link href={"/tasks?"+params}><Bot size={15}/>任务进度</Link>
    <button type="button" onClick={copy} title={prompts[mode]}><ClipboardCopy size={14}/>复制委派</button>
  </nav>;
}
