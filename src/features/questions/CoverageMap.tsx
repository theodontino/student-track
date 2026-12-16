import { useState } from "react";
import type { PaperCatalogSummary } from "@/lib/contracts/paper-catalog";
import { leafTag } from "./PaperCatalogControls";
import s from "./CoverageMap.module.css";

export function CoverageMap({ summary, onSelect }: {
  summary:PaperCatalogSummary;
  onSelect:(knowledge:string, capability:string)=>void;
}) {
  const [mode,setMode]=useState<"count"|"teacherCount">("count");
  const [search,setSearch]=useState("");
  const [limit,setLimit]=useState(16);
  const rows=new Map<string,Map<string,PaperCatalogSummary["coverage"][number]>>();
  const columns=new Set<string>();
  let max=1;
  for (const row of summary.coverage){
    const map=rows.get(row.knowledge) ?? new Map();
    map.set(row.capability,row);
    rows.set(row.knowledge,map);
    columns.add(row.capability);
    max=Math.max(max,row[mode]);
  }
  const matches=Array.from(rows).filter(([key])=>key.toLowerCase().includes(search.trim().toLowerCase()));
  const labels=Array.from(columns);
  return <div className={s.wrap}>
    <header>
      <button aria-pressed={mode==="count"} onClick={()=>setMode("count")}>全部题量</button>
      <button aria-pressed={mode==="teacherCount"} onClick={()=>setMode("teacherCount")}>教师双确认</button>
      <input aria-label="筛选知识路径" placeholder="筛选知识路径" type="search" value={search} onChange={e=>setSearch(e.target.value)}/>
      <span>0 <i/> {max} 题</span>
    </header>
    {!matches.length ? <p>未找到匹配的知识路径</p> : <div className={s.scroll}>
      <table aria-label="知识与能力题量热力图">
        <thead><tr><th scope="col">知识路径</th>{labels.map(key=><th key={key} scope="col" title={key}>{leafTag(key)}</th>)}</tr></thead>
        <tbody>{matches.slice(0,limit).map(([knowledge,cells])=><tr key={knowledge}>
          <th scope="row" title={knowledge}>{leafTag(knowledge)}</th>
          {labels.map(capability=>{
            const row=cells.get(capability);
            if(!row)return <td key={capability} title="无匹配题目">—</td>;
            return <td key={capability}><button title={knowledge+" × "+capability+" · "+row.count+" 题，教师双确认 "+row.teacherCount+" 题，浏览全部匹配题"}
              style={{background:"color-mix(in srgb,var(--st-accent) "+Math.round(50*Math.sqrt(row[mode]/max))+"%,var(--st-panel))"}}
              onClick={()=>onSelect(knowledge,capability)}>{row[mode]}</button></td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>}
    {matches.length>limit && <button onClick={()=>setLimit(limit+16)}>更多知识路径 · 剩余 {matches.length-limit}</button>}
  </div>;
}
