"use client";

import { useState } from "react";
import { BookOpen, ChevronRight, FolderOpen, Layers3, Search, SlidersHorizontal, Tags, X } from "lucide-react";
import { initialPaperCatalogFilter, type PaperCatalogFilter, type PaperCatalogSummary, type TagCount } from "@/lib/contracts/paper-catalog";
import styles from "./QuestionArea.module.css";

const split = (value: string) => [...new Set(value.split(/[,，、\n]/).map((tag) => tag.trim()).filter(Boolean))].slice(0, 50);
const tagPath = /(?:\s*[>›→]\s*|\s+\/\s+)/;
const toggle = (tags: string[], tag: string) => tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag].slice(0, 50);
export const catalogReasons: Record<string, string> = {
  version_missing: "固定版本缺失", missing_answer: "答案待补", excluded_knowledge_tag: "含禁选知识",
  beyond_covered_prerequisites: "超出已学先备", prerequisite_scope_unconfirmed: "先备范围尚未确认",
  selected_tag_unverified: "选定标签未经教师核实", missing_prerequisite_check: "先备尚未核实",
  missing_prerequisite_knowledge: "先备知识记录缺失", unverified_critical_diagram: "关键图意未核实",
  unreadable_diagram: "题图无法辨认", missing_diagram_asset: "题图缺失", unresolved_formula: "公式待恢复",
  stale_version_check: "核实对应旧版本", prerequisite_check_conflict: "先备核实冲突",
  missing_teacher_verification: "先备尚未由教师核实",
};

export function leafTag(tag: string) {
  return tag.split(tagPath).filter(Boolean).at(-1) ?? tag;
}

export function sourceScopeLabel(scope: string) {
  return ({ private_teaching: "私人教学", teacher_only: "仅教师使用", unrestricted: "无使用限制", public: "公开", classroom_only: "限课堂使用" } as Record<string, string>)[scope] ?? scope;
}

type TreeBranch = { label: string; tag?: TagCount; children: Map<string, TreeBranch>; };

function treeBranches(tags: TagCount[]) {
  const roots = new Map<string, TreeBranch>();
  for (const tag of tags) {
    const path = tag.tag.split(tagPath).filter(Boolean);
    const segments = path.length > 1 ? path : ["未分层知识", tag.tag];
    let level = roots;
    segments.forEach((label, index) => {
      const key = segments.length === 2 && index === 0 && path.length === 1 ? "flat" : `node:${label}`;
      const branch = level.get(key) ?? { label, children: new Map<string, TreeBranch>() };
      if (index === segments.length - 1) branch.tag = tag;
      level.set(key, branch);
      level = branch.children;
    });
  }
  return roots;
}

function KnowledgeBranch({ branch, chosen, onToggle, expanded }: { branch: TreeBranch; chosen: string[]; onToggle: (tag: string) => void; expanded: boolean }) {
  const tag = branch.tag;
  const count = tag && <span className={styles.treeCount} title={`教师确认 ${tag.teacherCount} / ${tag.count} 题`}>{tag.count}</span>;
  const leaf = tag && <button type="button" className={styles.treeNode} aria-pressed={chosen.includes(tag.tag)} onClick={() => onToggle(tag.tag)} title={tag.tag}>
    <span className={styles.treeNodeLabel}>{branch.label}</span>{count}
  </button>;
  if (!branch.children.size) return leaf;
  return <details className={styles.treeBranch} open={expanded || branch.children.size < 8}>
    <summary><ChevronRight size={12} aria-hidden="true" /><FolderOpen size={13} aria-hidden="true" /><span className={styles.treeNodeLabel}>{branch.label}</span></summary>
    <div className={styles.treeChildren}>
      {leaf}
      {[...branch.children].map(([key, child]) => <KnowledgeBranch key={key} branch={child} chosen={chosen} onToggle={onToggle} expanded={expanded} />)}
    </div>
  </details>;
}

export function KnowledgeTree({ summary, scope, onChange }: { summary?: PaperCatalogSummary; scope: PaperCatalogFilter; onChange: (next: PaperCatalogFilter) => void }) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const needle = search.trim().toLowerCase();
  const branches = treeBranches(summary?.knowledge.filter((entry) => entry.tag.toLowerCase().includes(needle)) ?? []);
  return <aside className={styles.tree} aria-label="知识筛选" data-expanded={expanded}>
    <div className={`${styles.treeHeading} ${styles.desktopTreeHeading}`}><h2><Layers3 size={15} aria-hidden="true" />知识树</h2>{scope.focusTags.length > 0 && <span className={styles.tag}>{scope.focusTags.length}</span>}</div>
    <button type="button" className={styles.mobileTreeHeading} onClick={() => setExpanded((open) => !open)} aria-expanded={expanded} aria-controls="paper-knowledge-tree">
      <Layers3 size={15} aria-hidden="true" /><strong>知识树</strong>{scope.focusTags.length > 0 && <span className={styles.tag}>{scope.focusTags.length}</span>}<ChevronRight size={14} aria-hidden="true" />
    </button>
    <div className={styles.treeContent} id="paper-knowledge-tree">
    <label className={styles.search}><Search size={13} aria-hidden="true" /><input type="search" aria-label="搜索知识树" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="查找节点" /></label>
    <div className={styles.treeScroll}>
      <button type="button" className={styles.treeAll} aria-pressed={!scope.focusTags.length} onClick={() => onChange({ ...scope, focusTags: [] })}>
        <BookOpen size={13} aria-hidden="true" /><span className={styles.treeNodeLabel}>全部知识</span>
      </button>
      {[...branches].map(([key, branch]) => <KnowledgeBranch key={key} branch={branch} chosen={scope.focusTags} onToggle={(tag) => onChange({ ...scope, focusTags: toggle(scope.focusTags, tag) })} expanded={Boolean(needle)} />)}
      {!branches.size && <p className={styles.treeEmpty}>{summary ? "暂无相符知识标签" : "正在读取知识树…"}</p>}
    </div>
    </div>
  </aside>;
}

export default function PaperCatalogControls({ summary, scope, onChange }: { summary?: PaperCatalogSummary; scope: PaperCatalogFilter; onChange: (next: PaperCatalogFilter) => void }) {
  const patch = (value: Partial<PaperCatalogFilter>) => onChange({ ...scope, ...value });
  const hasFilters = scope.focusTags.length || scope.capabilityTags.length || scope.materialIds?.length || scope.level || scope.excludedKnowledgeTags.length || scope.lessonMode !== "sync" || scope.coveredPrerequisites !== undefined || scope.usableOnly;
  return <section className={styles.filters} aria-label="题目筛选">
    <div className={styles.filterRow}>
      <label className={styles.search}><Search size={15} aria-hidden="true" /><input type="search" aria-label="搜索题库" maxLength={200} value={scope.searchText} onChange={(event) => patch({ searchText: event.target.value })} placeholder="搜索题干、标签、答案或来源" /></label>
      <select aria-label="能力标签" className={styles.field} value="" onChange={(event) => patch({ capabilityTags: toggle(scope.capabilityTags, event.target.value) })}>
        <option value="" disabled>能力{scope.capabilityTags.length ? ` · ${scope.capabilityTags.length}` : ""}</option>
        {summary?.capability.map((tag) => <option key={tag.tag} value={tag.tag}>{scope.capabilityTags.includes(tag.tag) ? "✓ " : ""}{tag.tag} · {tag.count}</option>)}
      </select>
      <select aria-label="来源材料" className={styles.field} value={scope.materialIds?.[0] ?? ""} onChange={(event) => patch({ materialIds: event.target.value ? [event.target.value] : undefined })}>
        <option value="">全部来源</option>{summary?.materials.map((material) => <option key={material.id} value={material.id}>{material.title} · {sourceScopeLabel(material.usageScope)}</option>)}
      </select>
    </div>
    <div className={styles.filterRow}>
      <details className={styles.filterDetails}>
        <summary className={styles.button}><SlidersHorizontal size={14} aria-hidden="true" />教学筛选</summary>
        <div className={styles.filterSettings}>
          <label>教学用途<select className={styles.field} value={scope.lessonMode} onChange={(event) => patch({ lessonMode: event.target.value === "preview" ? "preview" : "sync" })}><option value="sync">同步巩固</option><option value="preview">预习探索</option></select></label>
          <label>题目资产等级<select className={styles.field} value={scope.level ?? ""} onChange={(event) => patch({ level: event.target.value || undefined })}><option value="">全部等级</option>{summary?.levels.map((level) => <option key={level} value={level}>{level}</option>)}</select></label>
          <label>禁选知识<input className={styles.field} key={`exclude:${scope.excludedKnowledgeTags.join("|")}`} defaultValue={scope.excludedKnowledgeTags.join("，")} placeholder="逗号分隔，离开输入框应用" onBlur={(event) => patch({ excludedKnowledgeTags: split(event.target.value) })} /></label>
          <label className={styles.check}><input type="checkbox" checked={scope.coveredPrerequisites !== undefined} onChange={(event) => patch({ coveredPrerequisites: event.target.checked ? [] : undefined })} />已核对先备范围</label>
          {scope.coveredPrerequisites !== undefined && <label>已学先备标签<input className={styles.field} key={`covered:${scope.coveredPrerequisites.join("|")}`} defaultValue={scope.coveredPrerequisites.join("，")} placeholder="逗号分隔，离开输入框应用" onBlur={(event) => patch({ coveredPrerequisites: split(event.target.value) })} /></label>}
        </div>
      </details>
      <label className={styles.check}><input type="checkbox" checked={scope.usableOnly} onChange={(event) => patch({ usableOnly: event.target.checked })} />仅当前范围可用</label>
      {Boolean(hasFilters) && <button className={`${styles.quiet} ${styles.filterClear}`} type="button" onClick={() => onChange({ ...initialPaperCatalogFilter, searchText: scope.searchText })}>清除筛选</button>}
    </div>
    {(scope.focusTags.length > 0 || scope.capabilityTags.length > 0) && <div className={styles.filterChips}>
      {scope.focusTags.map((tag) => <button className={styles.tag} type="button" key={tag} title={`移除知识筛选：${tag}`} onClick={() => patch({ focusTags: toggle(scope.focusTags, tag) })}><Tags size={11} aria-hidden="true" />{leafTag(tag)}<X size={11} aria-hidden="true" /></button>)}
      {scope.capabilityTags.map((tag) => <button className={styles.tag} data-type="capability" type="button" key={tag} title={`移除能力筛选：${tag}`} onClick={() => patch({ capabilityTags: toggle(scope.capabilityTags, tag) })}>{tag}<X size={11} aria-hidden="true" /></button>)}
    </div>}
  </section>;
}
