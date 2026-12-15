import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HomeFavoriteGrid } from "@/features/b4-ui/HomeFavoriteGrid";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import {
  OUTLINER_GROUPS,
  addPlacementToTab,
  createTab,
  outlinerPrefsSchema,
  packTabPlacements,
  removePlacementFromTab,
  reorderPlacementsInTab,
  reorderTabs,
  sortOutlinerItems,
  type HomeTab,
} from "@/lib/b4-ui/home-grid";

const asOf = Date.UTC(2026, 1, 1);

function makeLiveReport(id: string, title: string, layoutSize: ReportDefinition["layoutSize"]): ReportDefinition {
  return {
    id,
    schemaVersion: "1.0",
    catalogVersion: "st-b4-v1",
    mode: "live",
    title,
    layoutSize,
    generationPreference: "auto",
    queryRef: { queryId: `q.${id}`, params: {}, asOf, ruleVersion: "rule-v1" },
    actionRefs: [],
    components: [{ id: `m-${id}`, kind: "metric_card", label: title, value: 10, status: "ok" }],
  };
}

describe("B4-03B Fixed 2x2 multi-tab home grid & outliner preferences", () => {
  it("packs 1x1, 2x1, 1x2, and 2x2 without overlap and rejects overflow past 2x2", () => {
    const fourSmall = packTabPlacements([
      { placementId: "p1", reportId: "r1", mode: "live", layoutSize: "1x1", title: "A" },
      { placementId: "p2", reportId: "r2", mode: "live", layoutSize: "1x1", title: "B" },
      { placementId: "p3", reportId: "r3", mode: "live", layoutSize: "1x1", title: "C" },
      { placementId: "p4", reportId: "r4", mode: "live", layoutSize: "1x1", title: "D" },
    ]);
    expect(fourSmall.fits).toBe(true);
    if (fourSmall.fits) {
      expect(fourSmall.positioned.map((p) => [p.col, p.row])).toEqual([
        [1, 1],
        [2, 1],
        [1, 2],
        [2, 2],
      ]);
    }

    const fifth = packTabPlacements([
      { placementId: "p1", reportId: "r1", mode: "live", layoutSize: "1x1", title: "A" },
      { placementId: "p2", reportId: "r2", mode: "live", layoutSize: "1x1", title: "B" },
      { placementId: "p3", reportId: "r3", mode: "live", layoutSize: "1x1", title: "C" },
      { placementId: "p4", reportId: "r4", mode: "live", layoutSize: "1x1", title: "D" },
      { placementId: "p5", reportId: "r5", mode: "live", layoutSize: "1x1", title: "Overflow" },
    ]);
    expect(fifth).toEqual({ fits: false, reason: "tab_full", overflowPlacementId: "p5" });

    const twoByTwoPlusOne = packTabPlacements([
      { placementId: "big", reportId: "r-big", mode: "live", layoutSize: "2x2", title: "Big" },
      { placementId: "extra", reportId: "r-ex", mode: "live", layoutSize: "1x1", title: "Extra" },
    ]);
    expect(twoByTwoPlusOne).toEqual({ fits: false, reason: "tab_full", overflowPlacementId: "extra" });

    const mixedPack = packTabPlacements([
      { placementId: "tall", reportId: "r-tall", mode: "live", layoutSize: "1x2", title: "Tall" },
      { placementId: "s1", reportId: "r-s1", mode: "live", layoutSize: "1x1", title: "S1" },
      { placementId: "s2", reportId: "r-s2", mode: "live", layoutSize: "1x1", title: "S2" },
    ]);
    expect(mixedPack.fits).toBe(true);
    if (mixedPack.fits) {
      expect(mixedPack.positioned.map((p) => [p.col, p.row, p.colSpan, p.rowSpan])).toEqual([
        [1, 1, 1, 2],
        [2, 1, 1, 1],
        [2, 2, 1, 1],
      ]);
    }
  });

  it("rejects snapshot reports on home and persists tab/placement ordering cleanly", () => {
    let tabs: HomeTab[] = createTab([], "tab-1", "重点班级");
    tabs = createTab(tabs, "tab-2", "待跟进");

    const rejectedSnapshot = addPlacementToTab(tabs, "tab-1", {
      placementId: "p-snap",
      reportId: "r-snap",
      mode: "snapshot",
      layoutSize: "1x1",
      title: "历史快照",
    });
    expect(rejectedSnapshot).toEqual({ ok: false, reason: "only_live_reports_allowed_on_home" });

    const added1 = addPlacementToTab(tabs, "tab-1", {
      placementId: "p-wide",
      reportId: "r-wide",
      mode: "live",
      layoutSize: "2x1",
      title: "宽卡",
    });
    expect(added1.ok).toBe(true);
    if (!added1.ok) return;

    const added2 = addPlacementToTab(added1.tabs, "tab-1", {
      placementId: "p-small",
      reportId: "r-small",
      mode: "live",
      layoutSize: "1x1",
      title: "小卡",
    });
    expect(added2.ok).toBe(true);
    if (!added2.ok) return;

    const reorderedTabs = reorderTabs(added2.tabs, ["tab-2", "tab-1"]);
    expect(reorderedTabs.map((t) => t.tabId)).toEqual(["tab-2", "tab-1"]);

    const reorderedPlacements = reorderPlacementsInTab(reorderedTabs, "tab-1", ["p-small", "p-wide"]);
    expect(reorderedPlacements.ok).toBe(true);

    const html = renderToStaticMarkup(
      <HomeFavoriteGrid
        tabs={reorderedTabs}
        activeTabId="tab-1"
        reportsById={{
          "r-wide": makeLiveReport("r-wide", "宽卡", "2x1"),
          "r-small": makeLiveReport("r-small", "小卡", "1x1"),
        }}
      />,
    );
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-grid-fixed="2x2"');
    expect(html).toContain("grid-column:1 / span 2");
    expect(html).toContain("宽卡");
    expect(html).toContain("小卡");

    const afterRemove = removePlacementFromTab(reorderedTabs, "tab-1", "p-wide");
    expect(afterRemove.find((t) => t.tabId === "tab-1")?.placements).toHaveLength(1);
  });

  it("validates 5-group outliner preferences and sorts deterministically by manualBlocked -> overdue -> dueAt -> id", () => {
    const prefs = outlinerPrefsSchema.parse({
      order: [...OUTLINER_GROUPS],
      collapsed: ["fixed_live_reports"],
      hidden: [],
    });
    expect(prefs.order).toHaveLength(5);

    const sorted = sortOutlinerItems([
      { id: "task-b", manualBlocked: false, overdue: false, dueAt: 200 },
      { id: "task-a", manualBlocked: false, overdue: false, dueAt: 200 },
      { id: "task-overdue", manualBlocked: false, overdue: true, dueAt: 500 },
      { id: "task-blocked", manualBlocked: true, overdue: false, dueAt: null },
      { id: "task-nodate", manualBlocked: false, overdue: false, dueAt: null },
    ]);
    expect(sorted.map((s) => s.id)).toEqual([
      "task-blocked",
      "task-overdue",
      "task-a",
      "task-b",
      "task-nodate",
    ]);
  });
});

it("requires actual live report identity and size, and distinguishes reorder from full", () => {
  const a = { placementId: "a", reportId: "r", mode: "live", layoutSize: "1x1", title: "A" } as const;
  const tabs = [{ tabId: "t", title: "T", placements: [a] }];
  const live = makeLiveReport("r", "有效报表", "1x1");
  for (const bad of [{ ...live, mode: "snapshot" as const }, { ...live, id: "other" }, { ...live, layoutSize: "2x1" as const }]) {
    const html = renderToStaticMarkup(<HomeFavoriteGrid tabs={tabs} reportsById={{ r: bad }} />);
    expect(html).toContain("收藏报表不可用");
    expect(html).not.toContain("有效报表");
  }
  expect(renderToStaticMarkup(<HomeFavoriteGrid tabs={tabs} reportsById={{}} />)).toContain("收藏报表不可用");
  const b = { ...a, placementId: "b" };
  const c = { ...a, placementId: "c", layoutSize: "1x2" as const };
  expect(packTabPlacements([a, b, c])).toMatchObject({ fits: false, reason: "needs_reorder" });
  expect(packTabPlacements([c, a, b]).fits).toBe(true);
});
