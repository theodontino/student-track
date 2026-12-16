"use client";

import { useState } from "react";
import { DynamicReportRenderer } from "@/features/b4-ui/DynamicReportRenderer";
import { parseReportDefinition, type ActionRef, type ReportDefinition } from "@/lib/b4-ui/catalog";
import { packTabPlacements, type HomeTab } from "@/lib/b4-ui/home-grid";

export type HomeFavoriteGridProps = {
  presentation?:{density:"chat"|"dashboard"|"outliner";preference:"minimal"|"auto"|"rich"};
  tabs: readonly HomeTab[];
  reportsById: Readonly<Record<string, ReportDefinition>>;
  hideTabs?: boolean;
  activeTabId?: string;
  liveMetaByReportId?: Readonly<Record<string, { dataFingerprint: string; asOf: number; ruleVersion: string }>>;
  onSelectTab?: (tabId: string) => void;
  onRemovePlacement?: (tabId: string, placementId: string) => void;
  onDrilldown?: (id: string) => void;
  onAction?: (action: ActionRef) => void;
};

export function HomeFavoriteGrid({
  presentation,
  tabs,
  reportsById,
  hideTabs,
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

  const original = packTabPlacements(activeTab.placements);
  // Older rows recorded slot order without reserving the covered cells.
  const packed = original.fits ? original : packTabPlacements(
    activeTab.placements.map(p => ({ ...p, slotIndex: undefined })),
  );

  function handleTabClick(tabId: string) {
    setLocalTabId(tabId);
    onSelectTab?.(tabId);
  }

  return (
    <section aria-label="首页固定收藏网格" className="space-y-3">
      {!hideTabs && <div role="tablist" aria-label="收藏页签" className="flex flex-wrap gap-2">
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
      </div>}

      {!packed.fits ? (
        <div role="alert" className="rounded border border-amber-400 p-3 text-sm">
          {packed.reason === "needs_reorder" ? "当前排列无法放入全部模块，请调整模块顺序。" : "当前页签 2×2 网格空间已满，无法容纳更多模块，请切换或新建页签。"}
          {onRemovePlacement && activeTab.placements.map(p => (
            <button type="button" key={p.placementId} onClick={() => onRemovePlacement(activeTab.tabId, p.placementId)}>
              移除 {p.title}
            </button>
          ))}
        </div>
      ) : (
        <div
          data-grid-fixed="2x2"
          className="grid grid-cols-2 grid-rows-2 gap-3"
          style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridTemplateRows: "repeat(2, minmax(0, 1fr))" }}
        >
          {packed.positioned.map(({ placement, col, row, colSpan, rowSpan }) => {
            const parsed = parseReportDefinition(reportsById[placement.reportId]);
            const report = parsed.ok && parsed.value.id === placement.reportId &&
              parsed.value.mode === "live" && parsed.value.layoutSize === placement.layoutSize
              ? parsed.value : null;
            return (
              <div
                key={placement.placementId}
                data-placement-id={placement.placementId}
                data-layout-size={placement.layoutSize}
                style={{
                  gridColumn: `${col} / span ${colSpan}`,
                  gridRow: `${row} / span ${rowSpan}`,
                }}
                className="flex min-w-0 flex-col gap-2 overflow-auto"
              >
                {onRemovePlacement && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      aria-label={`移出本页 ${placement.title}`}
                      onClick={() => onRemovePlacement(activeTab.tabId, placement.placementId)}
                      className="text-xs underline"
                    >
                      移出本页
                    </button>
                  </div>
                )}
                {report ? <DynamicReportRenderer key={JSON.stringify(report.queryRef)}
                  definition={presentation?{...report,generationPreference:presentation.preference}:report}
                  density={presentation?.density??"dashboard"}
                  liveMeta={liveMetaByReportId?.[placement.reportId]}
                  onDrilldown={onDrilldown}
                  onAction={onAction}
                /> : <div role="alert">收藏报表不可用：缺失、非实时报表或布局版本不一致。</div>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
