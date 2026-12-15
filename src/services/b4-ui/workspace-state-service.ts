import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { ServiceError } from "@/services/service-error";

const ALLOWED_LIVE_QUERY_IDS = [
  "b4.metrics.overview",
  "b4.pop.student_live",
  "b4.question_bank.selection_to_lesson",
] as const;

const pinTileSchema = z.strictObject({
  ownerKey: z.string().trim().min(1).default("local_teacher"),
  tabIndex: z.int().nonnegative().max(12).default(0),
  slotIndex: z.int().min(0).max(3).optional(),
  width: z.union([z.literal(1), z.literal(2)]).default(1),
  height: z.union([z.literal(1), z.literal(2)]).default(1),
  title: z.string().trim().min(1).max(120),
  queryId: z.enum(ALLOWED_LIVE_QUERY_IDS),
  scopeParams: z.record(z.string(), z.unknown()),
  explicitStudentSubset: z.boolean().default(false),
  savedViewId: z.string().trim().min(1).optional(),
});

const outlinerPrefsSchema = z.strictObject({
  collapsedGroups: z.array(z.string()).default([]),
  hiddenGroups: z.array(z.string()).default([]),
  groupOrder: z.array(z.string()).default([
    "approvals",
    "commitments",
    "alerts",
    "saved_views",
    "agent_tasks",
  ]),
});

/**
 * Dynamic queryRef guard (Issue #120 review condition):
 * Live class-wide dashboard tiles must NOT permanently freeze active class rosters into explicit studentIds.
 */
export function sanitizeLiveTileScopeParams(
  queryId: (typeof ALLOWED_LIVE_QUERY_IDS)[number],
  scopeParams: Record<string, unknown>,
  explicitStudentSubset: boolean,
): Record<string, unknown> {
  const cleaned = { ...scopeParams };
  // Never freeze point-in-time asOf on live tiles
  delete cleaned.asOf;
  if (queryId === "b4.metrics.overview" && !explicitStudentSubset) {
    delete cleaned.studentIds;
  }
  return cleaned;
}

export async function listDashboardTiles(db: PrismaClient, ownerKey = "local_teacher") {
  const rows = await db.workspaceDashboardTile.findMany({
    where: { ownerKey },
    orderBy: [{ tabIndex: "asc" }, { slotIndex: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => ({
    ...row,
    scopeParams: JSON.parse(row.scopeParamsJson) as Record<string, unknown>,
  }));
}

export async function pinDashboardTile(db: PrismaClient, rawInput: unknown) {
  const input = pinTileSchema.parse(rawInput);
  const existingOnTab = await db.workspaceDashboardTile.findMany({
    where: { ownerKey: input.ownerKey, tabIndex: input.tabIndex },
    orderBy: { slotIndex: "asc" },
  });

  const usedCells = existingOnTab.reduce((sum, t) => sum + t.width * t.height, 0);
  const neededCells = input.width * input.height;
  if (usedCells + neededCells > 4) {
    throw new ServiceError("当前 2×2 页签空间不足 (tab_full)，请切换新页签或移除已有卡片", 409);
  }

  const occupiedSlots = new Set(existingOnTab.map((t) => t.slotIndex));
  let slotIndex = input.slotIndex;
  if (slotIndex === undefined) {
    slotIndex = [0, 1, 2, 3].find((s) => !occupiedSlots.has(s));
    if (slotIndex === undefined) {
      throw new ServiceError("当前 2×2 页签槽位已满 (tab_full)", 409);
    }
  } else if (occupiedSlots.has(slotIndex)) {
    throw new ServiceError(`槽位 ${slotIndex} 已被占用 (needs_reorder)`, 409);
  }

  const cleanScope = sanitizeLiveTileScopeParams(
    input.queryId,
    input.scopeParams,
    input.explicitStudentSubset,
  );

  const created = await db.workspaceDashboardTile.create({
    data: {
      ownerKey: input.ownerKey,
      tabIndex: input.tabIndex,
      slotIndex,
      width: input.width,
      height: input.height,
      title: input.title,
      queryId: input.queryId,
      scopeParamsJson: JSON.stringify(cleanScope),
      savedViewId: input.savedViewId ?? null,
    },
  });

  return {
    ...created,
    scopeParams: cleanScope,
  };
}

export async function removeDashboardTile(db: PrismaClient, id: string, ownerKey = "local_teacher") {
  const existing = await db.workspaceDashboardTile.findFirst({ where: { id, ownerKey } });
  if (!existing) throw new ServiceError("待移除的收藏卡片不存在", 404);
  await db.workspaceDashboardTile.delete({ where: { id: existing.id } });
  return { deletedId: existing.id };
}

export async function getOutlinerPreferences(db: PrismaClient, ownerKey = "local_teacher") {
  const row = await db.workspaceOutlinerPreference.findUnique({ where: { ownerKey } });
  if (!row) return outlinerPrefsSchema.parse({});
  return outlinerPrefsSchema.parse(JSON.parse(row.prefsJson));
}

export async function saveOutlinerPreferences(
  db: PrismaClient,
  rawPrefs: unknown,
  ownerKey = "local_teacher",
) {
  const prefs = outlinerPrefsSchema.parse(rawPrefs);
  await db.workspaceOutlinerPreference.upsert({
    where: { ownerKey },
    update: { prefsJson: JSON.stringify(prefs) },
    create: { ownerKey, prefsJson: JSON.stringify(prefs) },
  });
  return prefs;
}

export async function queryOutlinerLiveFeed(db: PrismaClient, limit = 10) {
  const [approvals, commitments, tasks, savedViews, checkpoints] = await Promise.all([
    db.approvalBatch.findMany({
      where: { status: { in: ["frozen", "approved"] } },
      orderBy: { frozenAt: "desc" },
      take: limit,
      select: { id: true, title: true, batchType: true, status: true, itemCount: true, frozenAt: true },
    }),
    db.teachingCommitment.findMany({
      where: { status: { in: ["active", "overdue"] } },
      orderBy: { dueDate: "asc" },
      take: limit,
      include: { student: { select: { name: true } } },
    }),
    db.teacherTask.findMany({
      where: { status: { not: "DONE" } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, action: true, status: true, dueDate: true },
    }),
    db.savedReportView.findMany({
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: { id: true, name: true, reportKind: true, viewMode: true, updatedAt: true },
    }),
    db.agentCheckpoint.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { jobId: true, revision: true, createdAt: true },
    }),
  ]);

  return {
    approvals: approvals.map((a) => ({
      id: a.id,
      title: a.title,
      meta: `${a.batchType} · ${a.itemCount}项 · ${a.status}`,
    })),
    commitments: commitments.map((c) => ({
      id: c.id,
      title: `${c.student.name}: ${c.action}`,
      meta: `截止 ${c.dueDate}${c.faceValue ? ` · 面值 ${c.faceValue}` : ""}`,
    })),
    alerts: tasks.map((t) => ({
      id: t.id,
      title: t.action,
      meta: t.dueDate ? `待办截止 ${t.dueDate}` : t.status,
    })),
    saved_views: savedViews.map((v) => ({
      id: v.id,
      title: v.name,
      meta: `${v.reportKind} · ${v.viewMode}`,
    })),
    agent_tasks: checkpoints.map((cp) => ({
      id: `${cp.jobId}@r${cp.revision}`,
      title: cp.jobId,
      meta: `修订 r${cp.revision}`,
    })),
  };
}
