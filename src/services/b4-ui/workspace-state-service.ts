import { checkpointIndex } from "./task-surface";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { OUTLINER_GROUPS, packTabPlacements, type HomePlacement } from "@/lib/b4-ui/home-grid";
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
  groupOrder: z.array(z.string()).default([...OUTLINER_GROUPS]),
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
  return db.$transaction(async (tx) => {
    const existingOnTab = await tx.workspaceDashboardTile.findMany({
      where: { ownerKey: input.ownerKey, tabIndex: input.tabIndex },
      orderBy: { slotIndex: "asc" },
    });

    const usedCells = existingOnTab.reduce((sum, t) => sum + t.width * t.height, 0);
    const neededCells = input.width * input.height;
    if (usedCells + neededCells > 4) {
      throw new ServiceError("当前 2×2 页签空间不足 (tab_full)，请切换新页签或移除已有卡片", 409);
    }

    const placements: HomePlacement[] = existingOnTab.map(t => ({
      placementId: t.id, reportId: t.id, title: t.title, mode: "live",
      layoutSize: `${t.width}x${t.height}` as HomePlacement["layoutSize"],
      slotIndex: t.slotIndex,
    }));
    const next: HomePlacement = {
      placementId: "new", reportId: input.queryId, title: input.title, mode: "live",
      layoutSize: `${input.width}x${input.height}`,
      slotIndex: input.slotIndex,
    };
    const packed = packTabPlacements([...placements, next]);
    if (!packed.fits) throw new ServiceError("槽位冲突或尺寸不合适 (needs_reorder)，请更换页签", 409);
    const position = packed.positioned[placements.length]!;
    const slotIndex = (position.row - 1) * 2 + position.col - 1;

    const cleanScope = sanitizeLiveTileScopeParams(
      input.queryId,
      input.scopeParams,
      input.explicitStudentSubset,
    );

    const created = await tx.workspaceDashboardTile.create({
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
  });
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
  const [jobs, approvals, commitments, tasks, workIds, savedViews] = await Promise.all([
    checkpointIndex(db,limit),
    db.approvalBatch.findMany({
      where: { status: { in: ["frozen", "approved"] } },
      orderBy: { frozenAt: "desc" },
      take: limit,
      select: { id: true, title: true, batchType: true, status: true, itemCount: true, frozenAt: true },
    }),
    db.teachingCommitment.findMany({
      where: { status: { in: ["active", "overdue", "partial_delivered"] } },
      orderBy: { dueDate: "asc" },
      take: limit,
      include: { student: { select: { name: true } } },
    }),
    db.teacherTask.findMany({
      where: { status: "pending" },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, action: true, status: true, dueDate: true },
    }),
    db.$queryRaw<Array<{id:string}>>`SELECT w.id FROM TeachingWorkRecord w
      WHERE w.kind='intervention' AND w.status IN ('candidate','planned','in_progress','awaiting_review')
      AND NOT EXISTS (SELECT 1 FROM TeachingWorkRecord newer WHERE newer.workKey=w.workKey AND newer.revision>w.revision)
      AND EXISTS (SELECT 1 FROM StudentClassEnrollment e JOIN "Class" c ON c.id=e.classId
        JOIN Semester s ON s.id=e.semesterId WHERE e.studentId=w.studentId AND e.semesterId=w.semesterId
        AND e.rosterStatus='ACTIVE' AND c.deletedAt IS NULL AND s.deletedAt IS NULL)
      ORDER BY w.recordedAt DESC,w.id ASC LIMIT ${limit}`,
    db.savedReportView.findMany({
      where: { viewMode: "live" },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: { id: true, name: true, reportKind: true, viewMode: true, updatedAt: true },
    }),
  ]);

  const work = workIds.length ? await db.teachingWorkRecord.findMany({
    where:{id:{in:workIds.map(w=>w.id)}},
    include:{student:{select:{name:true,enrollments:{where:{rosterStatus:"ACTIVE",class:{deletedAt:null},semester:{deletedAt:null}},
      select:{semesterId:true,classId:true}}}}},orderBy:{recordedAt:"desc"},take:limit,
  }):[];
  const independent = work.flatMap(w=>{
    const enrollment=w.student.enrollments.find(e=>e.semesterId===w.semesterId);
    if(!enrollment)return [];
    return [{id:w.id,title:w.student.name+" · "+w.title,meta:({candidate:"未批准候选",planned:"待落实",in_progress:"落实中",awaiting_review:"待效果评估"} as Record<string,string>)[w.status]??w.status,
      dueAt:w.dueAt?.getTime()??null,manualBlocked:w.status==="candidate"||w.status==="awaiting_review",
      href:"/teaching?view=interventions&"+new URLSearchParams({semesterId:w.semesterId,classId:enrollment.classId,studentId:w.studentId})+"#b5-student-work"}];
  });
  return {
    independent_interventions:independent,
    approvals: approvals.map((a) => ({
      id: a.id,
      title: a.title,
      meta: `${a.batchType} · ${a.itemCount}项 · ${a.status}`,
    })),
    commitments: commitments.map((c) => ({
      id: c.id,
      title: `${c.student.name}: ${c.action}`,
      dueAt: c.effectiveDueAt?.getTime() ?? Date.parse(c.dueDate.length === 10 ? c.dueDate + "T23:59:59.999Z" : c.dueDate),
      studentId: c.studentId,
      meta: `截止 ${c.effectiveDueAt?.toISOString().slice(0, 10) ?? c.dueDate}${c.promiseConfirmedAt ? ` · 已确认承诺 · 面值 ${c.faceValue ?? "未知"}` : " · 旧候选未确认"}`,
    })),
    alerts: tasks.map((t) => ({
      id: t.id,
      title: t.action,
      dueAt: t.dueDate ? Date.parse(t.dueDate + "T23:59:59.999Z") : null,
      meta: t.dueDate ? `待办截止 ${t.dueDate}` : t.status,
    })),
    saved_views: savedViews.map((v) => ({
      id: v.id,
      title: v.name,
      meta: `${v.reportKind} · ${v.viewMode}`,
    })),
    // Historical checkpoints are not authoritative live Agent task states.
    agent_tasks: jobs,
  };
}

export async function moveFavorite(db:PrismaClient,id:string,direction:-1|1,wholeTab:boolean){
  return db.$transaction(async tx=>{
    const ownerKey="local_teacher";
    const rows=await tx.workspaceDashboardTile.findMany({where:{ownerKey},orderBy:[{tabIndex:"asc"},{slotIndex:"asc"}]});
    const tile=rows.find(t=>t.id===id);
    if(!tile)throw new ServiceError("收藏已变化",409);
    const tabs=[...new Set(rows.map(t=>t.tabIndex))];
    const tab=rows.filter(t=>t.tabIndex===tile.tabIndex);
    if(wholeTab){
      const dest=tabs[tabs.indexOf(tile.tabIndex)+direction];
      if(dest===undefined)throw new ServiceError("已到页签边界",409);
      await tx.workspaceDashboardTile.updateMany({where:{ownerKey,tabIndex:dest},data:{tabIndex:tile.tabIndex}});
      await tx.workspaceDashboardTile.updateMany({where:{ownerKey,id:{in:tab.map(t=>t.id)}},data:{tabIndex:dest}});
      return;
    }
    const index=tab.indexOf(tile);
    if(!tab[index+direction])throw new ServiceError("已到卡片边界",409);
    tab.splice(index,1);
    tab.splice(index+direction,0,tile);
    const packed=packTabPlacements(tab.map(t=>({placementId:t.id,reportId:t.id,title:t.title,mode:"live",
      layoutSize:(t.width+"x"+t.height) as HomePlacement["layoutSize"]})));
    if(!packed.fits)throw new ServiceError("该顺序无法放入 2×2 页签",409);
    for(const [i,t] of tab.entries()){
      const {row,col}=packed.positioned[i]!;
      await tx.workspaceDashboardTile.update({where:{id:t.id},data:{slotIndex:(row-1)*2+col-1}});
    }
  });
}

export const presentationSchema=z.strictObject({
  density:z.enum(["chat","dashboard","outliner"]).default("dashboard"),
  preference:z.enum(["minimal","auto","rich"]).default("auto"),
  alerts:z.array(z.strictObject({key:z.string().max(512),state:z.enum(["seen","deferred","false_positive","handled"]),at:z.number()})).max(200).default([]),
});
export async function workspacePresentation(db:PrismaClient){
  const existing=await db.workspaceOutlinerPreference.findUnique({where:{ownerKey:"local_teacher:presentation"}});
  return presentationSchema.parse(existing?JSON.parse(existing.prefsJson):{});
}
export async function updatePresentation(db:PrismaClient,patch:{density?:"chat"|"dashboard"|"outliner";preference?:"minimal"|"auto"|"rich";alert?:{key:string;state:"seen"|"deferred"|"false_positive"|"handled"}}){
  const ownerKey="local_teacher:presentation";
  return db.$transaction(async tx=>{
    const row=await tx.workspaceOutlinerPreference.findUnique({where:{ownerKey}});
    const prev=presentationSchema.parse(row?JSON.parse(row.prefsJson):{});
    const {alert,...view}=patch;
    const alerts=alert?[{...alert,at:Date.now()},...prev.alerts.filter(a=>a.key!==alert.key)].slice(0,200):prev.alerts;
    const prefsJson=JSON.stringify(presentationSchema.parse({...prev,...view,alerts}));
    await tx.workspaceOutlinerPreference.upsert({where:{ownerKey},create:{ownerKey,prefsJson},update:{prefsJson}});
  });
}

export async function workspaceResources(db:PrismaClient){
  const [bank,tasks,feedback]=await Promise.all([
    db.$queryRaw<{total:bigint;annotated:bigint;teacher:bigint}[]>`SELECT COUNT(DISTINCT q.id) AS total,
      COUNT(DISTINCT a.questionId) AS annotated,
      COUNT(DISTINCT CASE WHEN a.source='teacher' THEN q.id END) AS teacher
      FROM Question q LEFT JOIN QuestionAnnotation a ON a.questionId=q.id AND a.isActive=1
      AND (a.questionVersionId IS NULL OR a.questionVersionId=q.currentVersionId)
      AND a.dimension NOT IN ('prerequisite_check','image_semantics') WHERE q.currentVersionId IS NOT NULL`,
    db.teacherTask.groupBy({by:["status"],where:{class:{deletedAt:null,semester:{deletedAt:null}}},_count:true}),
    db.feedbackPlanItem.count({where:{status:"needs_review",plan:{archivedAt:null,semester:{deletedAt:null},OR:[{classId:null},{class:{deletedAt:null}}]}}}),
  ]);
  return {total:Number(bank[0]?.total??0),annotated:Number(bank[0]?.annotated??0),teacher:Number(bank[0]?.teacher??0),
    pending:tasks.find(t=>t.status==="pending")?._count??0,completed:tasks.find(t=>t.status==="completed")?._count??0,feedback,asOf:Date.now()};
}
