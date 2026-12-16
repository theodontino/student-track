import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { parseStoredMaterialMeta, reparsePdfSourceMaterial } from "@/services/question-capture-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const material = await prisma.sourceMaterial.findUnique({
      where: { id },
      select: { id: true, title: true, fileAssetId: true, pageCount: true, sourceKind: true, pagesJson: true },
    });
    if (!material) return NextResponse.json({ error: "来源材料不存在" }, { status: 404 });
    const appearances = await prisma.questionSourceAppearance.findMany({
      where: { materialId: id },
      select: { questionNo: true },
    });
    const parsed = parseStoredMaterialMeta(material.pagesJson);
    return NextResponse.json({
      material: {
        id: material.id,
        title: material.title,
        fileAssetId: material.fileAssetId,
        pageCount: material.pageCount,
        sourceKind: material.sourceKind,
      },
      questions: parsed.questions,
      pages: parsed.pages.map((page) => ({ pageNumber: page.pageNumber, width: page.width, height: page.height })),
      pageRasterAssetIds: parsed.pageRasterAssetIds,
      needsManualRegion: parsed.needsManualRegion,
      manualRegionReason: parsed.manualRegionReason,
      capturedQuestionNos: appearances.map((item) => item.questionNo),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取收题候选失败");
  }
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const result = await reparsePdfSourceMaterial(id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "重新识别来源材料失败");
  }
}
