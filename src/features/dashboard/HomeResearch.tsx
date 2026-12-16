import Link from "next/link";
import { UsersRound, ScanSearch, NotebookTabs, ArrowRight } from "lucide-react";
import type { DashboardReports } from "@/services/b4-ui/dashboard-reports";
import { initialPaperCatalogFilter } from "@/lib/contracts/paper-catalog";
import s from "./LiveBoard.module.css";

type Props = { semesterId:string; data:DashboardReports; points:DashboardReports["series"][number] };
function groupByStudent({data,points}:Props) {
  const index=new Map(points.map((p,i)=>[p.id,{...p,i}]));
  const people = new Map<string,DashboardReports["research"]["people"]>();
  data.research.people.forEach(person=>{
    const point=index.get(person.sessionId);
    if(!point)return;
    const key=JSON.stringify([point.classId,person.id]);
    const rows=people.get(key)??[];
    rows.push(person);
    people.set(key,rows);
  });
  return Array.from(people.values()).flatMap(rows=>{
    rows.sort((a,b)=>index.get(b.sessionId)!.i-index.get(a.sessionId)!.i);
    if(rows.length<2)return [];
    const [current,prior]=rows;
    const change=(current.correct/current.count-prior.correct/prior.count)*100;
    const point=index.get(current.sessionId)!;
    return [{current,prior,change,point}];
  }).sort((a,b)=>Math.abs(b.change)-Math.abs(a.change));
}

export function StudentChanges(props:Props) {
  const rows=groupByStudent(props);
  return <section>
    <header><h2><UsersRound/>学生近期变化</h2><Link href={"/dashboard/students?"+new URLSearchParams({semesterId:props.semesterId})}>学生仪表 <ArrowRight/></Link></header>
    {rows.length ? <div className={s.researchRows}>
      {rows.map(({current,prior,change,point})=><Link prefetch={false} key={current.id+"-"+point.id}
        href={"/students/"+encodeURIComponent(current.id)+"?"+new URLSearchParams({semesterId:props.semesterId,panel:"work"})}>
        <strong>{current.name}</strong>
        <small title={point.name}>{point.name}</small>
        <span>{prior.correct}/{prior.count} → {current.correct}/{current.count}</span>
        <b data-tone={change<0?"negative":change>0?"positive":"neutral"}>{change>0?"+":""}{change.toFixed(1)}</b>
      </Link>)}
    </div>:<div className={s.empty}>当前范围尚无同班两讲已交作答可对照</div>}
    <footer>每人最近两次有提交的课次 · 独立正确率变化（百分点）</footer>
  </section>;
}

export function Weaknesses({data,points,semesterId}:Props) {
  const active=new Set(points.map(p=>p.id));
  const groups=new Map<string,DashboardReports["research"]["pairs"][number]>();
  for (const row of data.research.pairs) {
    if(!active.has(row.sessionId))continue;
    const key=JSON.stringify([row.knowledge,row.capability]);
    const result=groups.get(key);
    if(result) { result.wrong+=row.wrong; result.count+=row.count; }
    else groups.set(key,{...row});
  }
  const rows=Array.from(groups.values()).sort((a,b)=>b.wrong-a.wrong||b.count-a.count);
  return <section>
    <header><h2><ScanSearch/>知识与能力薄弱分布</h2><Link href={"/questions/library?view=assets&"+new URLSearchParams({semesterId})}>资产地图 <ArrowRight/></Link></header>
    {rows.length ? <div className={s.weakness}>
      {rows.map(({knowledge,capability,count,wrong})=><Link key={JSON.stringify([knowledge,capability])} prefetch={false}
        title={knowledge+" × "+capability+" · 查看题库当前版本匹配题"}
        href={"/questions/library?"+new URLSearchParams({semesterId,filters:JSON.stringify({...initialPaperCatalogFilter,focusTags:[knowledge],capabilityTags:[capability]})})}>
        <span>{knowledge.split("/").at(-1)}</span>
        <small>{capability}</small>
        <i><b style={{width:wrong/count*100+"%"}}/></i>
        <strong>{wrong}/{count}</strong>
      </Link>)}
    </div>:<div className={s.empty}>还没有同时具备知识和能力标注的已判定作答</div>}
    <footer>错误或部分正确 / 已判定 · 多标签分别统计</footer>
  </section>;
}

export function TeachingStatus({data,semesterId}:{data:DashboardReports;semesterId:string}) {
  const term=new URLSearchParams({semesterId});
  const total=data.completed+data.pending;
  const links=[
    {title:"待落实教师任务",count:data.pending,href:"/dashboard/students?"+term},
    {title:"待审核反馈",count:data.feedback,href:"/approvals?"+term},
    {title:"课堂巡堂标记",count:data.marks,href:"/step-inbox?"+term}
  ];
  return <section>
    <header><h2><NotebookTabs/>教学落实</h2><Link href={"/teaching?"+term}>教学安排 <ArrowRight/></Link></header>
    <div className={s.execution}>
      <div>教师任务完成 <strong>{total ? data.completed+" / "+total : "暂无记录"}</strong></div>
      {total>0 && <progress value={data.completed} max={total}/>}
      {links.map(row=><Link key={row.title} href={row.href}>{row.title}<b>{row.count}</b><ArrowRight/></Link>)}
    </div>
    <footer>本学期 · 任务仅统计关联计划的待办与已完成项</footer>
  </section>;
}
