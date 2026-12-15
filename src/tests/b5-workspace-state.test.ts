import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  getOutlinerPreferences,
  listDashboardTiles,
  pinDashboardTile,
  queryOutlinerLiveFeed,
  removeDashboardTile,
  saveOutlinerPreferences,
} from "@/services/b4-ui/workspace-state-service";

const OWNER = "b5-ws-test-teacher";

afterEach(async () => {
  await prisma.workspaceDashboardTile.deleteMany({ where: { ownerKey: OWNER } });
  await prisma.workspaceOutlinerPreference.deleteMany({ where: { ownerKey: OWNER } });
});

describe("B5-05 Dashboard live favorite persistence & Outliner live feed", () => {
  it("strips frozen class-wide studentIds & asOf on live tiles, enforces 2x2 capacity, and persists Outliner prefs & live feed", async () => {
    const t1 = await pinDashboardTile(prisma, {
      ownerKey: OWNER,
      tabIndex: 0,
      width: 2,
      height: 1,
      title: "高一化学总览",
      queryId: "b4.metrics.overview",
      scopeParams: {
        semesterId: "sem-1",
        classIds: ["cls-1"],
        studentIds: ["stu-1", "stu-2"], // must be stripped for live class-wide tile
        asOf: 1700000000000, // must be stripped
      },
    });
    expect(t1.scopeParams.studentIds).toBeUndefined();
    expect(t1.scopeParams.asOf).toBeUndefined();
    expect(t1.slotIndex).toBe(0);

    // Explicit student subset is allowed when explicitly flagged
    const t2 = await pinDashboardTile(prisma, {
      ownerKey: OWNER,
      tabIndex: 0,
      width: 2,
      height: 1,
      title: "重点关注小组",
      queryId: "b4.metrics.overview",
      explicitStudentSubset: true,
      scopeParams: { semesterId: "sem-1", classIds: ["cls-1"], studentIds: ["stu-1"] },
    });
    expect(t2.scopeParams.studentIds).toEqual(["stu-1"]);

    // Tab 0 is now full (2+2 = 4 cells) -> next tile rejected with tab_full
    await expect(
      pinDashboardTile(prisma, {
        ownerKey: OWNER,
        tabIndex: 0,
        width: 1,
        height: 1,
        title: "溢出卡片",
        queryId: "b4.metrics.overview",
        scopeParams: { semesterId: "sem-1", classIds: ["cls-1"] },
      }),
    ).rejects.toThrow(/tab_full/);

    const listed = await listDashboardTiles(prisma, OWNER);
    expect(listed).toHaveLength(2);

    await removeDashboardTile(prisma, t1.id, OWNER);
    expect(await listDashboardTiles(prisma, OWNER)).toHaveLength(1);

    // Outliner preferences round-trip
    await saveOutlinerPreferences(
      prisma,
      {
        collapsedGroups: ["agent_tasks"],
        hiddenGroups: [],
        groupOrder: ["approvals", "alerts", "commitments", "saved_views", "agent_tasks"],
      },
      OWNER,
    );
    const loadedPrefs = await getOutlinerPreferences(prisma, OWNER);
    expect(loadedPrefs.collapsedGroups).toEqual(["agent_tasks"]);
    expect(loadedPrefs.groupOrder[1]).toBe("alerts");

    // Live feed queries all 5 business groups without error
    const feed = await queryOutlinerLiveFeed(prisma);
    expect(Array.isArray(feed.approvals)).toBe(true);
    expect(Array.isArray(feed.commitments)).toBe(true);
    expect(Array.isArray(feed.alerts)).toBe(true);
    expect(Array.isArray(feed.saved_views)).toBe(true);
    expect(Array.isArray(feed.agent_tasks)).toBe(true);
  });
});
