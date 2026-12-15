"use client";

import { useEffect, useState } from "react";
import {
  OUTLINER_GROUPS,
  outlinerPrefsSchema,
  sortOutlinerItems,
  type OutlinerGroupKey,
  type OutlinerPrefs,
  type OutlinerSortableItem,
} from "@/lib/b4-ui/home-grid";

const STORAGE_KEY = "st:b4:outliner-prefs:v1";

const DEFAULT_PREFS: OutlinerPrefs = {
  order: [...OUTLINER_GROUPS],
  collapsed: [],
  hidden: [],
};

const GROUP_LABELS: Record<OutlinerGroupKey, string> = {
  agent_tasks: "Agent 任务",
  teacher_interventions: "人工待办 / 干预（前十）",
  service_commitments: "服务承诺",
  upcoming_lessons: "近期教学安排",
  fixed_live_reports: "固定实时报告",
};

export type B4OutlinerEntry = OutlinerSortableItem & {
  title: string;
  meta: string;
  href?: string;
};

export type B4OutlinerPanelProps = {
  itemsByGroup: Record<OutlinerGroupKey, readonly B4OutlinerEntry[]>;
};

export function B4OutlinerPanel({ itemsByGroup }: B4OutlinerPanelProps) {
  const [prefs, setPrefs] = useState<OutlinerPrefs>(DEFAULT_PREFS);
  const [showHiddenManager, setShowHiddenManager] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = outlinerPrefsSchema.safeParse(JSON.parse(raw));
      if (parsed.success) setPrefs(parsed.data);
    } catch {
      // Ignore malformed client UI preferences.
    }
  }, []);

  function savePrefs(next: OutlinerPrefs) {
    setPrefs(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors in private browsing.
    }
  }

  function toggleCollapse(group: OutlinerGroupKey) {
    const collapsed = prefs.collapsed.includes(group)
      ? prefs.collapsed.filter((g) => g !== group)
      : [...prefs.collapsed, group];
    savePrefs({ ...prefs, collapsed });
  }

  function toggleHidden(group: OutlinerGroupKey) {
    const hidden = prefs.hidden.includes(group)
      ? prefs.hidden.filter((g) => g !== group)
      : [...prefs.hidden, group];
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
    <aside
      aria-label="右侧简表 Outliner"
      data-region="outliner"
      className="space-y-3 rounded border border-[var(--color-border)] p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm">教学简表</strong>
        <button
          type="button"
          onClick={() => setShowHiddenManager((v) => !v)}
          className="underline"
        >
          {showHiddenManager ? "完成管理" : `分组 (${prefs.hidden.length} 隐藏)`}
        </button>
      </div>

      {showHiddenManager && (
        <div className="flex flex-wrap gap-1 rounded border border-[var(--color-border)] p-2">
          {prefs.order.map((g) => {
            const isHidden = prefs.hidden.includes(g);
            return (
              <button
                key={g}
                type="button"
                onClick={() => toggleHidden(g)}
                className="rounded border px-2 py-0.5"
              >
                {isHidden ? `显示 ${GROUP_LABELS[g]}` : `隐藏 ${GROUP_LABELS[g]}`}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-2">
        {prefs.order
          .filter((g) => !prefs.hidden.includes(g))
          .map((group) => {
            const collapsed = prefs.collapsed.includes(group);
            const rawItems = itemsByGroup[group] ?? [];
            const sorted = sortOutlinerItems(rawItems);
            const visible = group === "teacher_interventions" ? sorted.slice(0, 10) : sorted;

            return (
              <section key={group} data-outliner-group={group} className="rounded border border-[var(--color-border)] p-2">
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() => toggleCollapse(group)}
                    className="font-semibold text-left"
                  >
                    {collapsed ? "▸" : "▾"} {GROUP_LABELS[group]} ({sorted.length})
                  </button>
                  <div className="flex gap-1">
                    <button type="button" aria-label={`上移 ${GROUP_LABELS[group]}`} onClick={() => moveGroup(group, -1)}>
                      ↑
                    </button>
                    <button type="button" aria-label={`下移 ${GROUP_LABELS[group]}`} onClick={() => moveGroup(group, 1)}>
                      ↓
                    </button>
                  </div>
                </div>

                {!collapsed && (
                  <div className="mt-2 space-y-1">
                    {visible.length === 0 ? (
                      <p className="opacity-70">
                        {group === "agent_tasks" || group === "service_commitments"
                          ? "待正式持久化任务/承诺表接入"
                          : "当前范围无待办项"}
                      </p>
                    ) : (
                      visible.map((item) => (
                        <div key={item.id} className="flex items-start justify-between gap-2 border-t pt-1">
                          <span className="truncate">
                            {item.manualBlocked ? "[人工阻塞] " : item.overdue ? "[逾期] " : ""}
                            {item.title}
                          </span>
                          <span className="shrink-0 opacity-75">{item.meta}</span>
                        </div>
                      ))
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
