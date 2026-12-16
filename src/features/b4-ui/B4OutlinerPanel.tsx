"use client";

import { Bot, CalendarDays, ChevronDown, ChevronRight, Handshake, ListChecks, ChartNoAxesCombined, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import {
  OUTLINER_GROUPS,
  sortOutlinerItems,
  type OutlinerGroupKey,
  type OutlinerPrefs,
  type OutlinerSortableItem,
} from "@/lib/b4-ui/home-grid";
import styles from "./B4OutlinerPanel.module.css";

const DEFAULT_PREFS: OutlinerPrefs = {
  order: [...OUTLINER_GROUPS],
  collapsed: [],
  hidden: [],
};

const GROUP_ICONS = {agent_tasks: Bot, teacher_interventions: ListChecks, service_commitments: Handshake, upcoming_lessons: CalendarDays, fixed_live_reports: ChartNoAxesCombined};
const GROUP_LABELS: Record<OutlinerGroupKey, string> = {
  agent_tasks: "Agent 任务",
  teacher_interventions: "待办与干预",
  service_commitments: "服务承诺",
  upcoming_lessons: "教学安排",
  fixed_live_reports: "固定报表",
};

export type B4OutlinerEntry = OutlinerSortableItem & {
  title: string;
  meta: string;
  href?: string;
  progress?: { value: number; total: number };
};

export type B4OutlinerPanelProps = {
  prefs?: OutlinerPrefs;
  onSave?: (prefs: OutlinerPrefs) => void;
  disabled?: boolean;
  itemsByGroup: Record<OutlinerGroupKey, readonly B4OutlinerEntry[]>;
};

export function B4OutlinerPanel({ itemsByGroup, prefs: saved, onSave, disabled }: B4OutlinerPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [local, setPrefs] = useState<OutlinerPrefs>(DEFAULT_PREFS);
  const [showHiddenManager, setShowHiddenManager] = useState(false);
  const prefs = saved ?? local;

  function savePrefs(next: OutlinerPrefs) {
    if (disabled) return;
    if (onSave) onSave(next);
    else setPrefs(next);
  }

  function toggleCollapse(group: OutlinerGroupKey) {
    const collapsed = prefs.collapsed.includes(group)
      ? prefs.collapsed.filter((g) => g !== group)
      : [...prefs.collapsed, group];
    savePrefs({ ...prefs, collapsed });
  }

  function toggleHidden(group: OutlinerGroupKey) {
    const hidden = prefs.hidden.includes(group) ? prefs.hidden.filter((g) => g !== group) : [...prefs.hidden, group];
    savePrefs({ ...prefs, hidden });
  }

  function moveGroup(group: OutlinerGroupKey, delta: -1 | 1) {
    const idx = prefs.order.indexOf(group);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= prefs.order.length) return;
    const order = [...prefs.order];
    [order[idx], order[nextIdx]] = [order[nextIdx]!, order[idx]!];
    savePrefs({ ...prefs, order });
  }

  return (
    <aside aria-label="右侧简表 Outliner" data-region="outliner" className={styles.panel}>
      <div className={styles.heading}>
        <strong>教学简表</strong>
        <button type="button" aria-label={showHiddenManager ? "完成管理" : "管理分组"} title="管理分组" onClick={() => setShowHiddenManager((v) => !v)} className={styles.textButton}>
          {showHiddenManager ? "完成管理" : <SlidersHorizontal size={15}/>}
        </button>
      </div>

      {showHiddenManager && (
        <div className={styles.manager} aria-label="分组管理">
          {prefs.order.map((group, index) => {
            const isHidden = prefs.hidden.includes(group);
            return (
              <div key={group} className={styles.managerRow}>
                <span>{GROUP_LABELS[group]}</span>
                <div className={styles.controls}>
                  <button
                    type="button"
                    aria-label={`上移 ${GROUP_LABELS[group]}`}
                    disabled={disabled || index === 0}
                    onClick={() => moveGroup(group, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`下移 ${GROUP_LABELS[group]}`}
                    disabled={disabled || index === prefs.order.length - 1}
                    onClick={() => moveGroup(group, 1)}
                  >
                    ↓
                  </button>
                  <button type="button" disabled={disabled} onClick={() => toggleHidden(group)}>
                    {isHidden ? "显示" : "隐藏"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className={styles.groups}>
        {prefs.order
          .filter((group) => !prefs.hidden.includes(group))
          .map((group) => {
            const Icon = GROUP_ICONS[group];
            const collapsed = prefs.collapsed.includes(group);
            const sorted = sortOutlinerItems(itemsByGroup[group] ?? []);
            const visible = group === "teacher_interventions" && !expanded ? sorted.slice(0, 10) : sorted;
            return (
              <section key={group} data-outliner-group={group} className={styles.group}>
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  disabled={disabled}
                  onClick={() => toggleCollapse(group)}
                  className={styles.groupHeader}
                >
                  <span>
                    <Icon size={16} />{GROUP_LABELS[group]}
                  </span>
                  <span className={styles.count}>{sorted.length}{collapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}</span>
                </button>
                {!collapsed && (
                  <div className={styles.items}>
                    {visible.length === 0 ? (
                      <p className={styles.empty}>
                        {group === "agent_tasks" ? "暂无可核实的任务记录" : "暂无记录"}
                      </p>
                    ) : (
                      visible.map((item) => (
                        <div key={item.id} className={styles.item} title={item.title + " · " + item.meta}>
                          <span className={styles.title} title={item.title}>
                            {item.manualBlocked && <span className={styles.status}>需人工处理 · </span>}
                            {item.overdue && <span className={styles.status}>已逾期 · </span>}
                            {item.href ? <a href={item.href}>{item.title}</a> : item.title}
                          </span>
                          <span className={styles.meta} title={item.meta}>{item.dueAt && /^截止 |^待办截止 /.test(item.meta)
                            ? new Date(item.dueAt).toLocaleDateString("zh-CN", {month:"2-digit",day:"2-digit",timeZone:"UTC"})
                            : item.meta === "pending" ? "待办" : item.meta}</span>
                          {item.progress && item.progress.total > 0 && (
                            <progress aria-label={item.title} value={item.progress.value} max={item.progress.total} />
                          )}
                        </div>
                      ))
                    )}
                    {group === "teacher_interventions" && sorted.length > 10 && (
                      <button className={styles.textButton} onClick={() => setExpanded(!expanded)}>
                        {expanded ? "仅看前十" : "展开全部 " + sorted.length + " 项"}
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
      </div>
    </aside>
  );
}
