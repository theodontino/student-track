"use client";

import { useEffect,useRef,useState } from "react";
import { requestJson } from "@/lib/api-client";
import type { PaperCatalogFilter,PaperSelection } from "@/lib/contracts/paper-catalog";
export type PickedPaperQuestion={questionId:string;versionId:string;stem:string;versionHash?:string;stale?:boolean};
type Selection=PaperSelection;
type Basket={id:string;basketKey:string;revision:number;title:string;selection:Selection;contentHash:string;
  items:Array<PickedPaperQuestion&{versionHash:string;position:number;versionNumber:number;
    sourceRefs:Array<{materialId:string;questionNo:string;material:{title:string;usageScope:string}}>} >};
type BasketRow={id:string;basketKey:string;revision:number;title:string;contentHash:string;_count:{items:number}};
type Paper={id:string;paperKey:string;revision:number;title:string;basketRevisionId:string;basketContentHash:string};
type List={baskets:BasketRow[];papers:Paper[]};
const api="/api/questions/paper-assets";
const field="block w-full rounded border border-slate-300 px-2 py-1";
const button="rounded border border-slate-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50";
const split=(v:string)=>[...new Set(v.split(/[,，、\n]/).map(s=>s.trim()).filter(Boolean))];
const blank=():Selection=>({searchText:"",subject:"chemistry",focusTags:[],capabilityTags:[],excludedKnowledgeTags:[],lessonMode:"sync"});
const pairs=(items:PickedPaperQuestion[])=>items.map(i=>[i.questionId,i.versionId]);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function currentSelection(s:Selection):Selection {
  return {searchText:s.searchText,subject:s.subject,focusTags:s.focusTags,capabilityTags:s.capabilityTags,
    excludedKnowledgeTags:s.excludedKnowledgeTags,...(s.coveredPrerequisites!==undefined?{coveredPrerequisites:s.coveredPrerequisites}:{}),
    ...(s.materialIds!==undefined?{materialIds:s.materialIds}:{}),...(s.level!==undefined?{level:s.level}:{}),lessonMode:s.lessonMode};
}
export default function IndependentPaperPanel({items,setItems,searchText,catalogScope}:{items:PickedPaperQuestion[];setItems:(items:PickedPaperQuestion[])=>void;searchText:string;catalogScope?:PaperCatalogFilter}){
  const [list,setList]=useState<List>({baskets:[],papers:[]});
  const [saved,setSaved]=useState<Basket|null>(null);
  const [draftEpoch,setDraftEpoch]=useState(0);
  const [title,setTitle]=useState("化学专项练习");
  const [selection,setSelection]=useState<Selection>(blank);
  const [selectedBasket,setSelectedBasket]=useState("");
  const [selectedPaper,setSelectedPaper]=useState("");
  const [paper,setPaper]=useState<{paper:Paper;basket:Basket}|null>(null);
  const [paperTitle,setPaperTitle]=useState("");
  const [revisePaper,setRevisePaper]=useState(false);
  const [reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const credential=useRef<HTMLInputElement>(null);
  const basketKey=useRef("");
  const paperKey=useRef("");
  const dirty=!saved||saved.title!==title.trim()||!same(currentSelection(saved.selection),currentSelection(selection))||!same(pairs(items),pairs(saved.items));
  async function refresh(){setList(await requestJson<List>(api));}
  useEffect(()=>{let live=true;requestJson<List>(api).then(x=>{if(live)setList(x);}).catch(e=>{if(live)setMessage(e instanceof Error?e.message:"读取试卷资产失败");});return()=>{live=false;};},[]);
  const updateSelection=(change:Partial<Selection>)=>{setSelection(s=>({...s,...change}));setReviewed(false);};
  function applyBasket(b:Basket){
    setDraftEpoch(n=>n+1);setSaved(b);basketKey.current=b.basketKey;setTitle(b.title);setSelection(currentSelection(b.selection));setItems(b.items);
    setReviewed(false);setSelectedBasket(b.id);setPaperTitle(b.title);
  }
  function newBasket(){
    setDraftEpoch(n=>n+1);setSaved(null);basketKey.current="";setTitle("化学专项练习");setSelection(blank());setItems([]);setSelectedBasket("");
    setReviewed(false);setPaperTitle("");setMessage("已开始新题篮；原已保存版本仍保留。");
  }
  async function perform(fn:()=>Promise<void>){
    if(busy)return;setBusy(true);setMessage("");
    try{await fn();}catch(err){setMessage(err instanceof Error?err.message:"操作未完成");}finally{setBusy(false);}
  }
  function headers(){
    const secret=credential.current?.value??"";
    if(credential.current)credential.current.value="";
    if(secret.length<12)throw new Error("请输入教师本人确认凭据（至少12字符）");
    return {"Content-Type":"application/json","X-ST-Teacher-Confirmation":secret};
  }
  async function post<T>(action:string,payload:Record<string,unknown>){
    return requestJson<T>(api,{method:"POST",headers:headers(),body:JSON.stringify({action,payload})});
  }
  async function save(){
    if(!basketKey.current)basketKey.current=crypto.randomUUID();
    const result=await post<Basket>("save_basket",{basketKey:basketKey.current,expectedRevision:saved?.revision??0,requestKey:crypto.randomUUID(),
      title:title.trim(),selection:currentSelection(selection),items:items.map(i=>({questionId:i.questionId,versionId:i.versionId,
        ...(i.versionHash?{expectedVersionHash:i.versionHash}:{})}))});
    applyBasket(result);await refresh();setMessage("题篮修订已保存，固定版本不会随题库最新版变化。");
  }
  async function publish(){
    if(!saved||dirty||!reviewed)throw new Error("请先保存并逐项核对确切题篮版本");
    if(revisePaper&&!paper)throw new Error("请选择需要生成新修订的正式试卷");
    if(!paperKey.current)paperKey.current=crypto.randomUUID();
    const p=await post<Paper>("publish_paper",{paperKey:revisePaper?paper!.paper.paperKey:paperKey.current,
      expectedRevision:revisePaper?paper!.paper.revision:0,requestKey:crypto.randomUUID(),title:paperTitle.trim()||saved.title,
      basketRevisionId:saved.id,expectedContentHash:saved.contentHash});
    paperKey.current="";setReviewed(false);setRevisePaper(false);
    setPaper({paper:p,basket:saved});setSelectedPaper(p.id);await refresh();setMessage("正式试卷已冻结；没有创建课次或实际使用记录。");
  }
  async function downloadDraft(mode:"student"|"teacher"){
    const res=await fetch("/api/questions/library/word",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({ids:items.map(i=>i.questionId),mode})});
    if(!res.ok){const error=await res.json().catch(()=>({}));throw new Error(error.error??"临时导出失败");}
    const a=document.createElement("a");a.href=URL.createObjectURL(await res.blob());
    a.download="临时当前版本-"+(mode==="student"?"学生版":"教师版")+".docx";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    setMessage("临时导出使用题库当前版本，不属于冻结试卷；正式试卷请使用下方固定版本导出。");
  }
  async function download(mode:"student"|"teacher"){
    if(!paper)throw new Error("请先打开正式试卷");
    const res=await fetch(api,{method:"POST",headers:headers(),body:JSON.stringify({action:"export_paper",
      payload:{paperRevisionId:paper.paper.id,expectedContentHash:paper.paper.basketContentHash,mode}})});
    if(!res.ok){const error=await res.json().catch(()=>({}));throw new Error(error.error??"Word 导出未通过核验");}
    const a=document.createElement("a");a.href=URL.createObjectURL(await res.blob());
    a.download=paper.paper.title+"-r"+paper.paper.revision+"-"+(mode==="student"?"学生版":"教师版")+".docx";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    setMessage("固定版本 Word 已生成；实际打印和授课不自动登记。");
  }
  return <section className="space-y-3 rounded-lg border border-slate-300 p-4 text-sm" id="independent-paper-basket">
    <h2 className="text-base font-semibold">独立试题篮与试卷库</h2>
    <p className="text-xs text-slate-600">出版能力：固定版本 Word（学生/教师版）；当前未提供独立 PDF 或 Typst 出版入口。Word 可由教师在本机确认排版后另存 PDF，真实打印仍须验收。</p>
    <p>不关联课次。题篮可修改和保存修订，正式试卷引用已核对的固定题目版本。旧版本仍可重开；导出不记为实际教学使用。</p>
    <div className="flex flex-wrap gap-2">
      <select aria-label="已保存题篮" className="min-w-0 flex-1 rounded border px-2" value={selectedBasket} onChange={e=>setSelectedBasket(e.target.value)}>
        <option value="">选择已保存题篮（最近200个修订）</option>{list.baskets.map(b=><option key={b.id} value={b.id}>{b.title} · r{b.revision} · {b._count.items}题</option>)}
      </select>
      <button type="button" className={button} disabled={busy||!selectedBasket} onClick={()=>void perform(async()=>{applyBasket(await requestJson<Basket>(api+"?basketRevisionId="+encodeURIComponent(selectedBasket)));})}>打开题篮</button>
      <button type="button" className={button} disabled={busy} onClick={newBasket}>新建空题篮</button>
    </div>
    <label>题篮名称<input className={field} value={title} maxLength={200} onChange={e=>{setTitle(e.target.value);setReviewed(false);}}/></label>
    <details><summary>保存选题条件与先备范围</summary>
      <div className="space-y-2 mt-2">
        {catalogScope&&<><button className={button} onClick={()=>{setSelection(currentSelection(catalogScope));setDraftEpoch(n=>n+1);setReviewed(false);}}>采用当前检索与教学条件</button>
          <p className="text-xs">此操作复制当前知识、能力、来源、禁选与先备范围，不会自动移除已选题；正式冻结时重新核验。</p></>}
        <label>选题检索说明<input className={field} value={selection.searchText} onChange={e=>updateSelection({searchText:e.target.value})}/></label>
        <button className={button} onClick={()=>updateSelection({searchText})}>记录当前检索词</button>
        <label>知识点覆盖（逗号分隔）<input className={field} defaultValue={selection.focusTags.join("，")} key={draftEpoch+"focus"} onBlur={e=>updateSelection({focusTags:split(e.target.value)})}/></label>
        <label>能力标签覆盖（逗号分隔）<input className={field} defaultValue={selection.capabilityTags.join("，")} key={draftEpoch+"capability"} onBlur={e=>updateSelection({capabilityTags:split(e.target.value)})}/></label>
        <label>排除知识标签<input className={field} defaultValue={selection.excludedKnowledgeTags.join("，")} key={draftEpoch+"excluded"} onBlur={e=>updateSelection({excludedKnowledgeTags:split(e.target.value)})}/></label>
        {selection.level&&<p>固定资产等级：{selection.level} <button className="underline" onClick={()=>updateSelection({level:undefined})}>取消等级限制</button></p>}
        {selection.materialIds?.length&&<p>固定来源范围：{selection.materialIds.length} 份材料 <button className="underline" onClick={()=>updateSelection({materialIds:undefined})}>取消来源限制</button></p>}
        <label>教学用途<select className={field} value={selection.lessonMode} onChange={e=>updateSelection({lessonMode:e.target.value==="preview"?"preview":"sync"})}><option value="sync">同步巩固</option><option value="preview">预习探索</option></select></label>
        <label><input type="checkbox" checked={selection.coveredPrerequisites!==undefined} onChange={e=>updateSelection({coveredPrerequisites:e.target.checked?[]:undefined})}/> 已明确核对适用的先备知识范围</label>
        {selection.coveredPrerequisites!==undefined&&<label>已学先备标签<input className={field} defaultValue={selection.coveredPrerequisites.join("，")} key={draftEpoch+"prereq"} onBlur={e=>updateSelection({coveredPrerequisites:split(e.target.value)})}/></label>}
        <p>正式试卷使用教师核实的先备与图意门禁；预习模式仍不得使用未核验题图、未恢复公式或被排除知识点。</p>
      </div>
    </details>
    <div><strong>当前题序 · {items.length}题</strong> · {saved?"已保存 r"+saved.revision:"未保存"}{dirty?"（待保存修改）":""}</div>
    {items.map((i,index)=><div key={i.questionId} className="flex gap-2 border-t py-2 items-start">
      <div className="min-w-0 flex-1"><p className="break-words">{index+1}. {i.stem||"请打开题库核对题干"}</p>
        {i.stale&&<p className="text-amber-700">保留原固定版本（题库已有新版）</p>}
        <p className="break-all text-xs text-slate-500">固定版本 {i.versionId}</p>
        {saved?.items.find(x=>x.questionId===i.questionId&&x.versionId===i.versionId)?.sourceRefs.map(r=><p className="text-xs" key={r.materialId+":"+r.questionNo}>{r.material.title} · {r.questionNo} · {r.material.usageScope}</p>)}
      </div>
      <button className={button} disabled={index===0||busy} aria-label={"上移第"+(index+1)+"题"} onClick={()=>{const next=[...items];[next[index-1],next[index]]=[next[index]!,next[index-1]!];setItems(next);setReviewed(false);}}>↑</button>
      <button className={button} disabled={index===items.length-1||busy} aria-label={"下移第"+(index+1)+"题"} onClick={()=>{const next=[...items];[next[index+1],next[index]]=[next[index]!,next[index+1]!];setItems(next);setReviewed(false);}}>↓</button>
      <button className={button} disabled={busy} aria-label={"移除第"+(index+1)+"题"} onClick={()=>{setItems(items.filter(x=>x.questionId!==i.questionId));setReviewed(false);}}>移除</button>
    </div>)}
    {items.length>0&&<details><summary>原有临时导出（使用题库当前版本，非冻结试卷）</summary>
      <p>仅保留旧工作流，不使用上方固定版本，也不登记使用。正式交付请冻结为正式试卷。</p>
      <div className="flex gap-2"><button className={button} disabled={busy} onClick={()=>void perform(()=>downloadDraft("student"))}>临时学生版</button><button className={button} disabled={busy} onClick={()=>void perform(()=>downloadDraft("teacher"))}>临时教师版</button></div>
    </details>}
    <label>教师确认凭据（仅本次操作）<input className={field} ref={credential} type="password" autoComplete="off" minLength={12}/></label>
    <button className={button} disabled={busy||!title.trim()||!dirty} onClick={()=>void perform(save)}>保存题篮修订</button>
    {saved&&!dirty&&items.length>0&&<div className="space-y-2 border-t pt-2">
      <label>正式试卷名称<input className={field} value={paperTitle} onChange={e=>{setPaperTitle(e.target.value);setReviewed(false);}}/></label>
      {paper&&<label><input type="checkbox" checked={revisePaper} onChange={e=>{setRevisePaper(e.target.checked);setReviewed(false);}}/> 为已打开试卷生成新修订</label>}
      <label><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/> 我已核对上述题序、固定版本和选题条件，批准此正式试卷。</label>
      <button className={button} disabled={busy||!reviewed} onClick={()=>void perform(publish)}>冻结为正式试卷</button>
    </div>}
    <div className="space-y-2 border-t pt-2">
      <h3 className="font-semibold">正式试卷库</h3>
      <div className="flex flex-wrap gap-2"><select aria-label="已保存正式试卷" className="min-w-0 flex-1 rounded border px-2" value={selectedPaper} onChange={e=>setSelectedPaper(e.target.value)}>
        <option value="">选择固定试卷版本（最近200个修订）</option>{list.papers.map(p=><option key={p.id} value={p.id}>{p.title} · r{p.revision}</option>)}
      </select><button className={button} disabled={busy||!selectedPaper} onClick={()=>void perform(async()=>{setPaper(await requestJson(api+"?paperRevisionId="+encodeURIComponent(selectedPaper)));setRevisePaper(false);setReviewed(false);})}>打开正式试卷</button></div>
      {paper&&<><p>{paper.paper.title} · r{paper.paper.revision} · {paper.basket.items.length}题 · 已冻结</p>
        <ol className="list-decimal pl-5">{paper.basket.items.map(i=><li key={i.questionId}>{i.stem}</li>)}</ol>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={()=>void perform(()=>download("student"))}>学生版 Word</button>
          <button className={button} disabled={busy} onClick={()=>void perform(()=>download("teacher"))}>教师版 Word</button>
          <button className={button} disabled={busy} onClick={()=>{applyBasket(paper.basket);setRevisePaper(true);setReviewed(false);}}>按此固定题篮继续修订</button>
        </div>
      </>}
    </div>
    <p role="status" className="text-slate-700">{message}</p>
  </section>;
}
