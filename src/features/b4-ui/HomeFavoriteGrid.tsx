"use client";

import { useState } from "react";
import { DynamicReportRenderer } from "@/features/b4-ui/DynamicReportRenderer";
import type { ActionRef, ReportDefinition } from "@/lib/b4-ui/catalog";
import { packTabPlacements, type HomeTab } from "@/lib/b4-ui/home-grid";

export type HomeFavoriteGridProps = {
  tabs: readonly HomeTab[];
  reportsById: Readonly<Record<string, ReportDefinition>>;
  activeTabId?: string;
  liveMetaByReportId?: Readonly<Record<string, { dataFingerprint: string; asOf: number; ruleVersion: string }>>;
  onSelectTab?: (tabId: string) => void;
  onRemovePlacement?: (tabId: string, placementId: string) => void;
  onDrilldown?: (id: string) => void;
  onAction?: (action: ActionRef) => void;
};

export function HomeFavoriteGrid({
  tabs,
  reportsById,
  activeTabId,
  liveMetaByReportId,
  onSelectTab,
  onRemovePlacement,
  onDrilldown,
  onAction,
}: HomeFavoriteGridProps) {
  const [localTabId, setLocalTabId] = useState(tabs[0]?.tabId ?? "");
  const currentTabId = activeTabId ?? localTabId;
  const activeTab = tabs.find((t) => t.tabId === currentTabId) ?? tabs[0];

  if (!activeTab) {
    return (
      <section className="rounded border border-[var(--color-border)] p-4 text-sm">
        暂无首页收藏页签，请先新建页签并收藏实时报表。
      </section>
    );
  }

  const packed = packTabPlacements(activeTab.placements);

  function handleTabClick(tabId: string) {
    setLocalTabId(tabId);
    onSelectTab?.(tabId);
  }

  return (
    <section aria-label="首页固定收藏网格" className="space-y-3">
      <div role="tablist" aria-label="收藏页签" className="flex flex-wrap gap-2">
        {tabs.map((tab) => {
          const selected = tab.tabId === activeTab.tabId;
          return (
            <button
              key={tab.tabId}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => handleTabClick(tab.tabId)}
              className={`rounded border px-3 py-1 text-sm ${selected ? "font-semibold" : "opacity-80"}`}
            >
              {tab.title}
            </button>
          );
        })}
      </div>

      {!packed.fits ? (
        <div role="alert" className="rounded border border-amber-400 p-3 text-sm">
          当前页签 2×2 网格空间已满，无法容纳更多模块，请切换或新建页签。
        </div>
      ) : (
        <div
          data-grid-fixed="2x2"
          className="grid grid-cols-2 grid-rows-2 gap-3"
          style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridTemplateRows: "repeat(2, minmax(0, 1fr))" }}
        >
          {packed.positioned.map(({ placement, col, row, colSpan, rowSpan }) => {
            const report = reportsById[placement.reportId];
            return (
              <div
                key={placement.placementId}
                data-placement-id={placement.placementId}
                data-layout-size={placement.layoutSize}
                style={{
                  gridColumn: `${col} / span ${colSpan}`,
                  gridRow: `${row} / span ${rowSpan}`,
                }}
                className="flex flex-col gap-2"
              >
                {onRemovePlacement && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => onRemovePlacement(activeTab.tabId, placement.placementId)}
                      className="text-xs underline"
                    >
                      移出本页
                    </button>
                  </div>
                )}
                <DynamicReportRenderer
                  definition={report}
                  density="dashboard"
                  liveMeta={liveMetaByReportId?.[placement.reportId]}
                  onDrilldown={onDrilldown}
                  onAction={onAction}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
