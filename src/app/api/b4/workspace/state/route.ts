import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  getOutlinerPreferences,
  moveFavorite,workspacePresentation,workspaceResources,updatePresentation,
  listDashboardTiles,
  pinDashboardTile,
  queryOutlinerLiveFeed,
  removeDashboardTile,
  saveOutlinerPreferences,
} from "@/services/b4-ui/workspace-state-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("presentation"),patch:z.strictObject({
    density:z.enum(["chat","dashboard","outliner"]).optional(),preference:z.enum(["minimal","auto","rich"]).optional(),
    alert:z.strictObject({key:z.string().min(1).max(512),state:z.enum(["seen","deferred","false_positive","handled"])}).optional(),
  })}),
  z.strictObject({action:z.literal("move"),id:z.string().min(1),direction:z.union([z.literal(1),z.literal(-1)]),wholeTab:z.boolean()}),
  z.object({ action: z.literal("pin_tile"), tile: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("remove_tile"), id: z.string().min(1) }),
  z.object({ action: z.literal("save_outliner_prefs"), prefs: z.unknown() }),
]);

export async function GET() {
  try {
    const [tiles, outlinerPrefs, outlinerFeed,presentation,resources] = await Promise.all([
      listDashboardTiles(prisma),
      getOutlinerPreferences(prisma),
      queryOutlinerLiveFeed(prisma),workspacePresentation(prisma),workspaceResources(prisma),
    ]);
    return NextResponse.json(
      { tiles, outlinerPrefs, outlinerFeed,presentation,resources },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return questionBankRouteError(error, "加载工作台持久化状态失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = postSchema.parse(body);

    switch (parsed.action) {
      case "presentation":
        await updatePresentation(prisma,parsed.patch);
        return NextResponse.json({ok:true});
      case "move":
        await moveFavorite(prisma,parsed.id,parsed.direction,parsed.wholeTab);
        return NextResponse.json({ok:true});
      case "pin_tile": {
        const tile = await pinDashboardTile(prisma, { ...parsed.tile, ownerKey: "local_teacher" });
        return NextResponse.json({ tile }, { status: 201 });
      }
      case "remove_tile": {
        const result = await removeDashboardTile(prisma, parsed.id);
        return NextResponse.json(result);
      }
      case "save_outliner_prefs": {
        const outlinerPrefs = await saveOutlinerPreferences(prisma, parsed.prefs);
        return NextResponse.json({ outlinerPrefs });
      }
    }
  } catch (error) {
    return questionBankRouteError(error, "保存工作台状态失败");
  }
}
