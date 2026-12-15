import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  getOutlinerPreferences,
  listDashboardTiles,
  pinDashboardTile,
  queryOutlinerLiveFeed,
  removeDashboardTile,
  saveOutlinerPreferences,
} from "@/services/b4-ui/workspace-state-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pin_tile"), tile: z.record(z.string(), z.unknown()) }),
  z.object({ action: z.literal("remove_tile"), id: z.string().min(1) }),
  z.object({ action: z.literal("save_outliner_prefs"), prefs: z.unknown() }),
]);

export async function GET() {
  try {
    const [tiles, outlinerPrefs, outlinerFeed] = await Promise.all([
      listDashboardTiles(prisma),
      getOutlinerPreferences(prisma),
      queryOutlinerLiveFeed(prisma),
    ]);
    return NextResponse.json(
      { tiles, outlinerPrefs, outlinerFeed },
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
