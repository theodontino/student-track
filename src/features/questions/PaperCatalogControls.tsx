"use client";
import { useState } from "react";
import { initialPaperCatalogFilter,type PaperCatalogFilter,type PaperCatalogSummary,type TagCount } from "@/lib/contracts/paper-catalog";

const split=(s:string)=>[...new Set(s.split(/[,，、\n]/).map(t=>t.trim()).filter(Boolean))];
const field="w-full rounded border border-slate-300 px-2 py-1.5 text-sm";
const selected=(tags:string[],tag:string)=>tags.includes(tag)?tags.filter(t=>t!==tag):[...tags,tag];
export const catalogReasons:Record<string,string>={
  version_missing:"固定版本缺失",missing_answer:"答案待补",excluded_knowledge_tag:"含禁选知识",
  beyond_covered_prerequisites:"超出已学先备",prerequisite_scope_unconfirmed:"先备范围尚未确认",
  selected_tag_unverified:"选定标签未经教师核实",missing_prerequisite_check:"先备尚未核实",
  missing_prerequisite_knowledge:"先备知识记录缺失",unverified_critical_diagram:"关键图意未核实",
  unreadable_diagram:"题图无法辨认",missing_diagram_asset:"题图缺失",unresolved_formula:"公式待恢复",
  stale_version_check:"核实对应旧版本",prerequisite_check_conflict:"先备核实冲突",
};
function TagTree({tags,chosen,onToggle}:{tags:TagCount[];chosen:string[];onToggle:(tag:string)=>void}){
  const [search,setSearch]=useState("");
  const groups=new Map<string,TagCount[]>();
  // Only explicit paths in teacher/imported knowledge tags define hierarchy.
  // Flat tags are not assigned an invented syllabus position.
  for(const t of tags.filter(t=>t.tag.toLowerCase().includes(search.trim().toLowerCase()))){
    const parts=t.tag.split(/\s*[>›→]\s*/);
    const group=parts.length>1?parts[0]!:"未分层知识标签";
    groups.set(group,[...(groups.get(group)??[]),t]);
  }
  return <div className="space-y-1">
    <input aria-label="搜索知识树" className={field} value={search} onChange={e=>setSearch(e.target.value)} placeholder="检索知识节点"/>
    <div className="max-h-60 overflow-auto">
      {[...groups].map(([group,rows])=><details key={group} open={Boolean(search)||rows.length<=12}>
        <summary className="cursor-pointer text-sm">{group} · {rows.length}节点</summary>
        {rows.map(t=><label className="block py-1 pl-4 text-sm" key={t.tag}><input type="checkbox" checked={chosen.includes(t.tag)}
          onChange={()=>onToggle(t.tag)}/> {t.tag} ({t.teacherCount}/{t.count}教师确认)</label>)}
      </details>)}
      {!groups.size&&<p className="text-xs text-slate-500">暂无相符知识标签</p>}
    </div>
  </div>;
}
export default function PaperCatalogControls({summary,scope,onChange}:{summary:PaperCatalogSummary|undefined;scope:PaperCatalogFilter;onChange:(next:PaperCatalogFilter)=>void}){
  const [capSearch,setCapSearch]=useState("");
  const [coverageLimit,setCoverageLimit]=useState(30);
  const patch=(p:Partial<PaperCatalogFilter>)=>onChange({...scope,...p});
  return <section id="paper-catalog" className="space-y-3 rounded-lg border border-slate-300 p-4 text-sm">
    <h2 className="text-base font-semibold">题库资产总览</h2>
    {summary?<><div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[
        ["名义题量",summary.nominal],["当前筛选命中",summary.scopeMatched],["已核实先备/图意",summary.verified],
        ["当前范围可用",summary.usable],["已有语义标注",summary.annotated],["教师确认标注",summary.teacherAnnotated],
        ["已有完整解析",summary.analysisComplete],["待加工题",summary.pending],
        ["最近30日新增",summary.newLast30Days],["正式试卷 / 修订",summary.papers+" / "+summary.paperRevisions],
        ["实际提交作答",summary.submittedResponses],["实际使用记录",summary.actualUsage],
      ].map(([label,value])=><div key={label} className="rounded border p-2"><p className="text-xs text-slate-500">{label}</p><strong className="text-lg tabular-nums">{value}</strong></div>)}
    </div>
    <p className="text-xs text-slate-600">全库口径：名义题目、当前版本标注、先备/图意核实、实际提交和使用；仅“筛选命中”与“当前范围可用”按以下条件计算。可用表示通过当前语义/教学范围门禁，不等于文件已完成排版或已实际授课。最近30日为仍在库的新建题数，不是净增量。</p>
    <p className="text-xs text-slate-500">数据时间 {new Date(summary.asOf).toLocaleString("zh-CN")}；未标注、未核实不自动计为已掌握。</p></>:<p>正在核对资产与当前范围…</p>}
    <div className="grid gap-3 md:grid-cols-2">
      <div className="space-y-1"><h3 className="font-medium">知识树</h3><TagTree tags={summary?.knowledge??[]} chosen={scope.focusTags} onToggle={tag=>patch({focusTags:selected(scope.focusTags,tag)})}/></div>
      <div className="space-y-1"><h3 className="font-medium">能力标签</h3><input aria-label="搜索能力标签" className={field} value={capSearch} onChange={e=>setCapSearch(e.target.value)} placeholder="检索能力"/>
        <div className="max-h-60 overflow-auto">{summary?.capability.filter(t=>t.tag.toLowerCase().includes(capSearch.trim().toLowerCase())).map(t=><label className="block py-1" key={t.tag}>
          <input type="checkbox" checked={scope.capabilityTags.includes(t.tag)} onChange={()=>patch({capabilityTags:selected(scope.capabilityTags,t.tag)})}/> {t.tag} ({t.teacherCount}/{t.count}教师确认)
        </label>)}</div></div>
    </div>
    <details><summary className="font-medium cursor-pointer">教学范围与筛选</summary><div className="grid gap-2 mt-2 sm:grid-cols-2">
      <label>教学用途<select className={field} value={scope.lessonMode} onChange={e=>patch({lessonMode:e.target.value==="preview"?"preview":"sync"})}><option value="sync">同步巩固</option><option value="preview">预习探索</option></select></label>
      <label>题目资产等级<select className={field} value={scope.level??""} onChange={e=>patch({level:e.target.value||undefined})}><option value="">全部等级</option>{summary?.levels.map(l=><option key={l} value={l}>{l}</option>)}</select></label>
      <label>来源材料<select className={field} value={scope.materialIds?.[0]??""} onChange={e=>patch({materialIds:e.target.value?[e.target.value]:undefined})}><option value="">全部来源</option>{summary?.materials.map(m=><option key={m.id} value={m.id}>{m.title} · {m.usageScope}</option>)}</select></label>
      <label>禁选知识（逗号分隔）<input className={field} key={"exclude:"+scope.excludedKnowledgeTags.join("|")} defaultValue={scope.excludedKnowledgeTags.join("，")} onBlur={e=>patch({excludedKnowledgeTags:split(e.target.value)})}/></label>
      <label><input type="checkbox" checked={scope.coveredPrerequisites!==undefined} onChange={e=>patch({coveredPrerequisites:e.target.checked?[]:undefined})}/> 已明确核对先备范围</label>
      {scope.coveredPrerequisites!==undefined&&<label>已学先备标签<input className={field} key={"covered:"+scope.coveredPrerequisites.join("|")} defaultValue={scope.coveredPrerequisites.join("，")} onBlur={e=>patch({coveredPrerequisites:split(e.target.value)})}/></label>}
    </div></details>
    <div className="flex flex-wrap gap-3 items-center">
      <label><input type="checkbox" checked={scope.usableOnly} onChange={e=>patch({usableOnly:e.target.checked})}/> 仅显示当前范围可用题</label>
      <button className="rounded border px-2 py-1" onClick={()=>onChange({...initialPaperCatalogFilter,searchText:scope.searchText})}>清除筛选</button>
      <span className="text-xs text-slate-500">已选 {scope.focusTags.length} 个知识节点、{scope.capabilityTags.length} 个能力标签</span>
    </div>
    {summary&&<details><summary className="font-medium cursor-pointer">知识 × 能力覆盖（{summary.coverage.length} 个有记录组合）</summary>
      <div className="max-h-72 overflow-auto"><table className="w-full text-left"><thead><tr><th>知识</th><th>能力</th><th>题数</th><th>双标签教师核实</th></tr></thead><tbody>
        {summary.coverage.slice(0,coverageLimit).map(c=><tr key={JSON.stringify([c.knowledge,c.capability])} className="border-t">
          <td><button className="underline" onClick={()=>patch({focusTags:[c.knowledge],capabilityTags:[c.capability]})}>{c.knowledge}</button></td><td>{c.capability}</td><td>{c.count}</td><td>{c.teacherCount}</td>
        </tr>)}
      </tbody></table>{summary.coverage.length>coverageLimit&&<button className="underline" onClick={()=>setCoverageLimit(n=>n+50)}>展开更多组合</button>}</div>
      <p className="text-xs text-slate-500">按当前版本题目去重，同一题可覆盖多个组合；点击知识名称筛选该知识与能力交集。</p>
    </details>}
  </section>;
}
