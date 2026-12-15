import { z } from "zod";
import { REPORT_LAYOUT_SIZES, type ReportLayoutSize } from "@/lib/b4-ui/catalog";

export const GRID_COLS = 2;
export const GRID_ROWS = 2;

const nonEmpty = z.string().trim().min(1);

export const placementInputSchema = z.strictObject({
  placementId: nonEmpty,
  slotIndex: z.int().min(0).max(3).optional(),
  reportId: nonEmpty,
  mode: z.enum(["live", "snapshot"]),
  layoutSize: z.enum(REPORT_LAYOUT_SIZES),
  title: nonEmpty,
});

export const placementSchema = placementInputSchema.extend({
  mode: z.literal("live"),
});

export const homeTabSchema = z.strictObject({
  tabId: nonEmpty,
  title: nonEmpty,
  placements: z.array(placementSchema),
});

export type HomePlacement = z.output<typeof placementSchema>;
export type HomeTab = z.output<typeof homeTabSchema>;

const LAYOUT_SPANS: Record<ReportLayoutSize, { colSpan: number; rowSpan: number }> = {
  "1x1": { colSpan: 1, rowSpan: 1 },
  "2x1": { colSpan: 2, rowSpan: 1 },
  "1x2": { colSpan: 1, rowSpan: 2 },
  "2x2": { colSpan: 2, rowSpan: 2 },
};

export type PositionedPlacement = {
  placement: HomePlacement;
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
};

function packInOrder(
  rawPlacements: readonly HomePlacement[],
):
  | { fits: true; positioned: PositionedPlacement[] }
  | { fits: false; reason: "tab_full"; overflowPlacementId: string } {
  const occupied = Array.from({ length: GRID_ROWS }, () => Array<boolean>(GRID_COLS).fill(false));
  const positioned: PositionedPlacement[] = [];

  for (const raw of rawPlacements) {
    const placement = placementSchema.parse(raw);
    const { colSpan, rowSpan } = LAYOUT_SPANS[placement.layoutSize];
    let placed = false;

    for (let r = 0; r <= GRID_ROWS - rowSpan && !placed; r++) {
      for (let c = 0; c <= GRID_COLS - colSpan && !placed; c++) {
        if (placement.slotIndex !== undefined && placement.slotIndex !== r * GRID_COLS + c) continue;
        let free = true;
        for (let dr = 0; dr < rowSpan && free; dr++) {
          for (let dc = 0; dc < colSpan; dc++) {
            if (occupied[r + dr]![c + dc]) {
              free = false;
              break;
            }
          }
        }
        if (free) {
          for (let dr = 0; dr < rowSpan; dr++) {
            for (let dc = 0; dc < colSpan; dc++) occupied[r + dr]![c + dc] = true;
          }
          positioned.push({ placement, col: c + 1, row: r + 1, colSpan, rowSpan });
          placed = true;
        }
      }
    }

    if (!placed) {
      return { fits: false, reason: "tab_full", overflowPlacementId: placement.placementId };
    }
  }

  return { fits: true, positioned };
}

// Preserve the teacher's selected order. Distinguish fragmentation from real capacity.
export function packTabPlacements(rawPlacements: readonly HomePlacement[]) {
  const result = packInOrder(rawPlacements);
  if (result.fits) return result;
  const area = (p: HomePlacement) => LAYOUT_SPANS[p.layoutSize].colSpan * LAYOUT_SPANS[p.layoutSize].rowSpan;
  const largestFirst = [...rawPlacements].sort((a, b) => area(b) - area(a));
  if (packInOrder(largestFirst).fits)
    return { ...result, reason: "needs_reorder" as const };
  return result;
}

export function addPlacementToTab(
  rawTabs: readonly HomeTab[],
  tabId: string,
  rawPlacement: unknown,
):
  | { ok: true; tabs: HomeTab[] }
  | { ok: false; reason: "only_live_reports_allowed_on_home" | "tab_not_found" | "duplicate_placement" | "tab_full" | "needs_reorder" } {
  const input = placementInputSchema.parse(rawPlacement);
  if (input.mode !== "live") return { ok: false, reason: "only_live_reports_allowed_on_home" };
  const tabs = z.array(homeTabSchema).parse(rawTabs);
  const idx = tabs.findIndex((t) => t.tabId === tabId);
  if (idx === -1) return { ok: false, reason: "tab_not_found" };

  const target = tabs[idx]!;
  if (target.placements.some((p) => p.placementId === input.placementId)) {
    return { ok: false, reason: "duplicate_placement" };
  }
  const nextPlacements = [...target.placements, { ...input, mode: "live" as const }];
  const packed = packTabPlacements(nextPlacements);
  if (!packed.fits) return { ok: false, reason: packed.reason };

  const nextTabs = [...tabs];
  nextTabs[idx] = { ...target, placements: nextPlacements };
  return { ok: true, tabs: nextTabs };
}

export function createTab(tabs: readonly HomeTab[], tabId: string, title: string): HomeTab[] {
  const cleanId = nonEmpty.parse(tabId);
  const cleanTitle = nonEmpty.parse(title);
  if (tabs.some((t) => t.tabId === cleanId)) throw new Error(`Duplicate home tab: ${cleanId}`);
  return [...tabs, { tabId: cleanId, title: cleanTitle, placements: [] }];
}

export function removePlacementFromTab(tabs: readonly HomeTab[], tabId: string, placementId: string): HomeTab[] {
  return tabs.map((t) =>
    t.tabId === tabId ? { ...t, placements: t.placements.filter((p) => p.placementId !== placementId) } : t,
  );
}

export function reorderTabs(tabs: readonly HomeTab[], orderedTabIds: readonly string[]): HomeTab[] {
  const byId = new Map(tabs.map((t) => [t.tabId, t]));
  if (orderedTabIds.length !== tabs.length || new Set(orderedTabIds).size !== tabs.length) {
    throw new Error("Tab reorder must include every existing tab exactly once");
  }
  return orderedTabIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Unknown tab in reorder: ${id}`);
    return found;
  });
}

export function reorderPlacementsInTab(
  tabs: readonly HomeTab[],
  tabId: string,
  orderedPlacementIds: readonly string[],
): { ok: true; tabs: HomeTab[] } | { ok: false; reason: "tab_not_found" | "invalid_order" | "tab_full" | "needs_reorder" } {
  const idx = tabs.findIndex((t) => t.tabId === tabId);
  if (idx === -1) return { ok: false, reason: "tab_not_found" };
  const target = tabs[idx]!;
  if (
    orderedPlacementIds.length !== target.placements.length ||
    new Set(orderedPlacementIds).size !== target.placements.length
  ) {
    return { ok: false, reason: "invalid_order" };
  }
  const byId = new Map(target.placements.map((p) => [p.placementId, p]));
  const reordered: HomePlacement[] = [];
  for (const id of orderedPlacementIds) {
    const found = byId.get(id);
    if (!found) return { ok: false, reason: "invalid_order" };
    reordered.push(found);
  }
  const packed = packTabPlacements(reordered);
  if (!packed.fits) return { ok: false, reason: packed.reason };
  const next = [...tabs];
  next[idx] = { ...target, placements: reordered };
  return { ok: true, tabs: next };
}

export const OUTLINER_GROUPS = [
  "agent_tasks",
  "teacher_interventions",
  "service_commitments",
  "upcoming_lessons",
  "fixed_live_reports",
] as const;

export type OutlinerGroupKey = (typeof OUTLINER_GROUPS)[number];

export const outlinerPrefsSchema = z
  .strictObject({
    order: z.array(z.enum(OUTLINER_GROUPS)).length(OUTLINER_GROUPS.length),
    collapsed: z.array(z.enum(OUTLINER_GROUPS)),
    hidden: z.array(z.enum(OUTLINER_GROUPS)),
  })
  .refine((p) => new Set(p.order).size === OUTLINER_GROUPS.length, "Outliner group order must be unique");

export type OutlinerPrefs = z.output<typeof outlinerPrefsSchema>;

export type OutlinerSortableItem = {
  id: string;
  manualBlocked: boolean;
  overdue: boolean;
  dueAt: number | null;
};

export function sortOutlinerItems<T extends OutlinerSortableItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.manualBlocked !== b.manualBlocked) return a.manualBlocked ? -1 : 1;
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.dueAt !== b.dueAt) {
      if (a.dueAt === null) return 1;
      if (b.dueAt === null) return -1;
      return a.dueAt - b.dueAt;
    }
    return a.id.localeCompare(b.id);
  });
}

export type SavedOutlinerPrefs = {
  collapsedGroups: string[];
  hiddenGroups: string[];
  groupOrder: string[];
};

// Older rows used separate approval/task keys for the same intervention group.
export function restoreOutlinerPrefs(saved: SavedOutlinerPrefs): OutlinerPrefs {
  const aliases = new Map<string, OutlinerGroupKey>([
    ["approvals", "teacher_interventions"], ["alerts", "teacher_interventions"],
    ["commitments", "service_commitments"], ["saved_views", "fixed_live_reports"],
  ]);
  function groups(keys: string[]) {
    const result = new Set<OutlinerGroupKey>();
    for (const key of keys) {
      const group = aliases.get(key) ?? OUTLINER_GROUPS.find(g => g === key);
      if (group) result.add(group);
    }
    return [...result];
  }
  return {
    order: groups([...saved.groupOrder, ...OUTLINER_GROUPS]),
    collapsed: groups(saved.collapsedGroups),
    hidden: groups(saved.hiddenGroups),
  };
}
