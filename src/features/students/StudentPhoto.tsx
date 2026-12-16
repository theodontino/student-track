"use client";
import Image from "next/image";
import { Camera, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import styles from "./StudentPop.module.css";

type Photo = {id:string; status:"current"|"pending"|"superseded"; updatedAt:string; sourceType:"teacher"|"step"|"wcg"};
const names = {current:"当前照片",pending:"待复核",superseded:"历史版本"};

export function StudentPhoto({id,name}:{id:string; name:string}) {
  const path = "/api/students/" + encodeURIComponent(id) + "/photos";
  const [photos,setPhotos] = useState<Photo[]>([]);
  const [note,setNote] = useState("");
  const [busy,setBusy] = useState(false);
  const [reload,refresh] = useState(0);
  const [loaded,load] = useState<string[]>([]);
  const [failed,fail] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const c = new AbortController();
    requestJson<Photo[]>(path,{signal:c.signal}).then(rows=>{
      if(!c.signal.aborted) setPhotos(rows.filter(row=>Object.hasOwn(names,row.status)));
    }).catch(()=>{if(!c.signal.aborted) setNote("照片读取失败，请刷新。")});
    return ()=>c.abort();
  },[path,reload]);
  const current = photos.find(row=>row.status==="current");
  function portrait(row:Photo) {
    return <Image unoptimized src={path+"?avatar="+encodeURIComponent(row.id)} alt={name+" · "+names[row.status]}
      width={80} height={80} onLoad={()=>load(old=>[...old,row.id])} onError={()=>fail(old=>[...old,row.id])}/>;
  }
  async function change(file:File | null, row?:Photo, action?:"confirm"|"reject") {
    setBusy(true);
    try {
      if(file){
        if(!file.size || file.size>20*1024*1024) throw new Error("请选择不超过 20 MB 的照片。");
        const result = await requestJson<{status:string}>(path,{
          method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file,
        });
        setNote(result.status==="pending"?"候选已就绪，请核对学生和照片。":"此照片已有记录。");
      } else if(row) {
        await requestJson(path+"/"+encodeURIComponent(row.id)+"/review",{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,expectedUpdatedAt:row.updatedAt}),
        });
        setNote(action==="confirm"?"已更新当前照片":"已驳回候选");
      }
    } catch(err) { setNote(err instanceof Error ? err.message : "操作失败"); }
    finally { setBusy(false);refresh(v=>v+1); }
  }
  return <>
    <button className={styles.avatar} title="查看与复核学生照片" aria-label="学生照片" onClick={()=>dialog.current?.showModal()}>
      {current&&!failed.includes(current.id)?portrait(current):name[0]}
      <Camera size={15}/>{photos.some(row=>row.status==="pending")&&<i/>}
    </button>
    <dialog ref={dialog} className={styles.photoDialog} aria-label="学生照片复核">
      <header><h3>{name} · 学生照片</h3><button aria-label="关闭照片" onClick={()=>dialog.current?.close()}><X size={17}/></button></header>
      <p>导入后先核对头像，采用新照片会保留旧版本。照片仅在本地处理。</p>
      <input type="file" aria-label="导入照片" accept="image/jpeg,image/png,image/webp,image/heic,image/tiff" disabled={busy} onChange={e=>{
        const file=e.target.files?.[0];e.target.value="";if(file)void change(file);
      }}/>
      <button className={styles.textLink} disabled={busy} onClick={()=>{setNote("");fail([]);refresh(v=>v+1)}}>刷新</button>
      <p role="status">{busy?"正在处理…":note}</p>
      {photos.map(row=><section key={row.id}>
        {failed.includes(row.id)?"预览失败":portrait(row)}
        <div>{names[row.status]}<p>{{teacher:"本地导入",step:"STEP",wcg:"企微"}[row.sourceType]} · {new Date(row.updatedAt).toLocaleDateString()}</p></div>
        {row.status==="pending"&&<>
          <button className={styles.secondary} disabled={busy || failed.includes(row.id) || !loaded.includes(row.id)} onClick={()=>change(null,row,"confirm")}>采用</button>
          <button className={styles.textLink} disabled={busy} onClick={()=>change(null,row,"reject")}>驳回</button>
        </>}
      </section>)}
    </dialog>
  </>;
}
