"use client";

import Link from "next/link";
import {StudentChanges, TeachingStatus, Weaknesses} from "./HomeResearch";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowDownRight, ArrowUpRight, ArrowRight, ChartNoAxesCombined, ChartPie, Layers3, X, Maximize2 } from "lucide-react";
import type { DashboardReports } from "@/services/b4-ui/dashboard-reports";
import s from "./LiveBoard.module.css";

type Point = DashboardReports["series"][number][number];
const colors = ["var(--st-accent)", "var(--st-blue)", "var(--st-gold)", "var(--st-violet)", "var(--st-red)"];
const parts = [
  {key:"correct", label:"独立正确", color:colors[0]},
  {key:"prompted", label:"提示后正确", color:colors[1]},
  {key:"incorrect", label:"错误或部分正确", color:colors[2]},
  {key:"unknown", label:"未判定", color:"var(--st-muted)"},
] as const;
const rate = (p: Point) => p.correct / p.submitted * 100;
const pct = (n: number) => n.toFixed(1) + "%";
const styleColor = (color: string) => ({"--series":color} as CSSProperties);
function matrix(semesterId: string, p: Point) {
  return "/questions?" + new URLSearchParams({semesterId, classId:p.classId, sessionId:p.id});
}

export function LiveBoard({data, semesterId, research = false}: {data:DashboardReports; semesterId:string; research?:boolean}) {
  const [filter, setFilter] = useState({ range: 8, excluded: [] as string[] });
  const { range, excluded } = filter;
  const storageKey = "st-trend:" + semesterId;
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if ([4,8].includes(saved?.range) && Array.isArray(saved.excluded) && saved.excluded.every((id:unknown) => typeof id === "string"))
        setFilter(saved);
    } catch { /* Use the full range when storage is unavailable. */ }
  }, [storageKey]);
  function updateFilter(next: typeof filter) {
    setHover(null);
    setFilter(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* In-memory only. */ }
  }
  const [hover, setHover] = useState<number | null>(null);
  const [cycle, setCycle] = useState("");
  const [part, setPart] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [renewal, setRenewal] = useState(false);
  const detail = useRef<HTMLDialogElement>(null);
  const current = data.renewal.find(c => c.id === cycle) ?? data.renewal[0];
  const lines = data.series.filter(row => row.length).map((row,i) => ({
    id: row[0].classId, name: row[0].name, points: row.slice(-range), color:colors[i % colors.length]
  }));
  const chosen = lines.filter(line => !excluded.includes(line.id));
  const visible = chosen.length ? chosen : lines;
  const ticks = Math.max(1,...visible.map(l => l.points.length));
  const points = visible.flatMap(l => l.points);
  const total = points.reduce((n,p) => n + p.submitted,0);
  const complete = total > 0 && points.every(p => p.prompted !== undefined);
  const showRenewal = !!current && (renewal || !complete);
  const breakdown = parts.map((category,i) => {
    const count = points.reduce((n,p) => n + p[category.key],0);
    const before = points.reduce((n,p) => n + parts.slice(0,i).reduce((a,k) => a + p[k.key],0),0);
    return {...category,count,percent:100 * count / total,offset:100 * before / total};
  });
  const x = (i:number) => ticks === 1 ? 50 : i * 100 / (ticks - 1);
  const href = "/questions/library?" + new URLSearchParams({semesterId});
  const open = (i:number | null) => {setPart(i); detail.current?.showModal();};
  const currentPart = part === null ? null : breakdown[part];
  const focus = highlight !== null ? breakdown[highlight] : null;
  const study=research && !!data.research;
  return <div className={s.grid} data-study={study}>
    {study && <StudentChanges data={data} semesterId={semesterId} points={points}/>}
    <section className={s.trend}>
      <header><h2><ChartNoAxesCombined/>班级独立作答趋势</h2>
        <div className={s.switcher}>{[4,8].map(v => <button key={v} aria-pressed={range===v} onClick={() => {updateFilter({range:v, excluded});}}>近 {v} 讲</button>)}</div>
        <button className={s.expand} onClick={()=>open(null)} aria-label="展开课次明细"><Maximize2/></button>
      </header>
      {total ? <div className={s.body}>
        <div className={s.canvas}>
          <div className={s.plot} onPointerLeave={()=>setHover(null)} onPointerMove={e=>{
            const r=e.currentTarget.getBoundingClientRect();
            setHover(Math.min(ticks-1,Math.max(0,Math.round((e.clientX-r.left)/r.width*(ticks-1)))));
          }}>
            {[0,25,50,75,100].map(v=><div className={s.tick} key={v} style={{bottom:v+"%"}}><span>{v}%</span></div>)}
            <svg className={s.chart} viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="各班最近有提交的课次，独立正确数除以已交数">
              {visible.map(({points:row,color,id},line)=>{
                const coords=row.map((p,i)=>x(ticks-row.length+i)+","+(100-rate(p))).join(" ");
                return <g key={id}>
                  <defs><linearGradient id={"st-wash-"+line} x1="0" y1="0" x2="0" y2="1">
                    <stop stopColor={color} stopOpacity={line===0 ? ".19" : ".08"}/><stop offset="1" stopColor={color} stopOpacity="0"/>
                  </linearGradient></defs>
                  {row.length>1 && <polygon points={x(ticks-row.length)+",100 "+coords+" 100,100"} fill={"url(#st-wash-"+line+")"}/>}
                  <polyline points={coords} fill="none" vectorEffect="non-scaling-stroke" stroke={color} strokeWidth="2.3" strokeLinejoin="round"/>
                </g>;
              })}
            </svg>
            {Array.from({length:ticks},(_,i)=><small key={i} className={s.axis} style={{left:x(i)+"%"}}>{i===ticks-1?"最近":'−'+(ticks-i-1)}</small>)}
            {hover!==null && <div className={s.guide} style={{left:x(hover)+"%"}}/>}
            {visible.map(({points:row,color})=>row.map((p,i)=>{
              const tick=ticks-row.length+i;
              return <Link prefetch={false} key={p.id} href={matrix(semesterId,p)}
                aria-label={p.name+" "+p.date+" "+pct(rate(p))+"，查看作答"}
                className={s.point} data-active={tick===hover || i===row.length-1}
                onFocus={()=>setHover(tick)} onBlur={()=>setHover(null)}
                style={{...styleColor(color),left:x(tick)+"%",bottom:rate(p)+"%"}}/>;
            }))}
            {hover!==null && <div className={s.tooltip} style={hover>=ticks/2 ? {right:"51%"} : {left:"51%"}}>
              {visible.map(({points:row,id,color})=>{
                const p=row[hover-ticks+row.length];
                return p && <div key={id} style={styleColor(color)}><b>{p.name}</b><br/>{p.date} · {p.correct}/{p.submitted}　{pct(rate(p))}</div>;
              })}
            </div>}
          </div>
        </div>
        <div className={s.series}>
          <div className={s.seriesLabel}>最近一讲 <span>较上讲 · 百分点</span></div>
          {lines.map(({id,name,points:row,color})=>{
            const last=row[row.length-1];
            const change=row.length>1 ? rate(last)-rate(row[row.length-2]) : null;
            return <button key={id} style={styleColor(color)} aria-label={name} aria-pressed={visible.some(l=>l.id===id)}
              title={name+" · "+last.date+" · "+last.correct+"/"+last.submitted+"，点击切换显示"}
              onClick={()=>{updateFilter({range, excluded: !chosen.length ? [] : excluded.includes(id) ? excluded.filter(v=>v!==id) : chosen.length>1 ? [...excluded,id] : []});}}>
              <span><i/>{name}</span>
              <strong>{pct(rate(last))}</strong>
              <small data-negative={change!==null && change<0}>{change===null?"—":<>{change>0?<ArrowUpRight/>:change<0?<ArrowDownRight/>:null}{Math.abs(change).toFixed(1)}</>}</small>
            </button>;
          })}
        </div>
      </div> : <div className={s.empty}>本学期尚无关联课次的已交作答 <Link href={"/questions?semesterId="+encodeURIComponent(semesterId)}>查看作答矩阵 →</Link></div>}
      <footer><span>独立正确 / 已交 · 按各班课次对齐</span><button onClick={()=>open(null)}>逐讲研究 <ArrowRight/></button></footer>
    </section>
    {study ? <>
      <Weaknesses data={data} semesterId={semesterId} points={points}/>
      <TeachingStatus data={data} semesterId={semesterId}/>
    </> : <>
    <section>
      <header><h2><ChartPie/>{showRenewal?"续班进度":"作答构成"}</h2>
        {current && complete && <div className={s.switcher}><button aria-pressed={!renewal} onClick={()=>setRenewal(false)}>作答</button><button aria-pressed={renewal} onClick={()=>setRenewal(true)}>续班</button></div>}
      </header>
      {current && showRenewal ? <>
        <div className={s.cycle}>
          <select aria-label="续班周期" value={current.id} onChange={e=>setCycle(e.target.value)}>
            {data.renewal.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <strong>{current.eligible ? pct(current.paid/current.eligible*100) : "—"}</strong>
          <p>已核实成交 {current.paid} / {current.eligible} 人　目标 {current.target} 人</p>
          {current.eligible>0 && <div className={s.gauge}><i style={{width:current.paid/current.eligible*100+"%"}}/>
            {current.target<=current.eligible && <b style={{left:current.target/current.eligible*100+"%"}}/>}</div>}
        </div>
        <footer><span>{current.target>current.paid?"距离目标还差 "+(current.target-current.paid)+" 人":"已达到本期目标"}</span>
          <Link href={"/b4-workspace?"+new URLSearchParams({semesterId,classId:current.classId,panel:"business"})+"#b5-renewal"}>查看续班详情 <ArrowRight/></Link></footer>
      </> : complete ? <>
        <div className={s.composition} onPointerLeave={()=>setHighlight(null)}>
          <div className={s.ring}>
            <svg viewBox="0 0 120 120" role="img" aria-label="已交作答构成">
              {breakdown.map((b,i)=>b.count>0 && <circle key={b.key} pathLength="100" cx="60" cy="60" r="49" fill="none"
                transform="rotate(-90 60 60)" strokeWidth={highlight===i?17:13} stroke={b.color} strokeDasharray={Math.max(b.percent*.8,b.percent-.7)+" 100"}
                strokeDashoffset={-b.offset} onPointerEnter={()=>setHighlight(i)} onClick={()=>open(i)}/>)}
            </svg>
            <span><strong>{focus ? pct(focus.percent) : total.toLocaleString()}</strong>{focus?.label || "已交作答"}</span>
          </div>
          <div className={s.legend}>
            {breakdown.map((b,i)=><button key={b.key} style={styleColor(b.color)} onPointerEnter={()=>setHighlight(i)} onFocus={()=>setHighlight(i)} onBlur={()=>setHighlight(null)} disabled={!b.count} onClick={()=>open(i)}>
              <i/><span>{b.label}</span><b>{b.count}</b><small>{pct(b.percent)}</small>
            </button>)}
          </div>
        </div>
        <footer><span>已选 {visible.length} 个班 · 近 {range} 讲</span><button onClick={()=>open(null)}>查看明细 <ArrowRight/></button></footer>
      </> : <div className={s.empty}>暂无可统计的作答构成</div>}
    </section>
    <section>
      <header><h2><Layers3/>题库能力覆盖</h2><Link href={href}>全库 {data.questionCount.toLocaleString()} 题 <ArrowUpRight/></Link></header>
      {data.tags.length ? <div className={s.tags}>{data.tags.map((t,i)=><Link prefetch={false} href={href+"&"+new URLSearchParams({capability:t.tag})} key={t.tag} title={t.tag+" · "+t.count+" 题"}>
        <span>{t.tag}</span><div><i style={{width:(data.questionCount?t.count/data.questionCount*100:0)+"%",background:colors[i%colors.length]}}/></div><b>{t.count}</b>
      </Link>)}</div> : <div className={s.empty}>暂无有效的能力标注</div>}
      <footer><span>已标注 {data.annotated} 题 · 教师核实 {data.verified} 题</span><Link href={href}>浏览选题 <ArrowRight/></Link></footer>
    </section>
    </>}
    <dialog className={s.detail} ref={detail} aria-label="逐讲研究" onClick={e=>{if(e.target===detail.current)detail.current.close();}}>
      <article>
        <header><h2>{currentPart?.label??"逐讲研究"}</h2><button aria-label="关闭课次明细" onClick={()=>detail.current?.close()}><X/></button></header>
        <p>每位学生每课每题按末次记录统计。仅计已交作答，点选课次查看该课完整矩阵。</p>
        <div className={s.table}>
          <div><span>班级 / 课次</span><b>已交</b>{parts.map(b=><b key={b.key}>{b.label}</b>)}</div>
          {points.filter(p=>!currentPart||p[currentPart.key]>0).sort((a,b)=>b.date.localeCompare(a.date)).map(p=><Link key={p.id} href={matrix(semesterId,p)} prefetch={false}>
            <span>{p.name}<small>{p.date} · {p.code}</small></span><b>{p.submitted}</b>{parts.map(b=><b key={b.key} style={{color:b.key===currentPart?.key ? b.color : undefined}}>{p[b.key]??"—"}</b>)}
          </Link>)}
        </div>
      </article>
    </dialog>
  </div>;
}
