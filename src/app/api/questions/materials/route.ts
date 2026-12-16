import {importWebArchive} from "@/services/webarchive-intake";
import { NextRequest, NextResponse } from "next/server";
import { ApiError } from "@/lib/api-errors";
import { SourceKindSchema } from "@/lib/contracts/question-bank";
import { IngestSourceMaterialOpSchema } from "@/lib/contracts/question-bank-agent-ops";
import { prisma } from "@/lib/prisma";
import { decodeBase64Strict, questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { ingestSourceMaterial, parseStoredMaterialMeta } from "@/services/question-capture-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MaterialPostJsonSchema = IngestSourceMaterialOpSchema.omit({ operation: true });

export async function GET(request: NextRequest) {
  try {
    const limitRaw = request.nextUrl.searchParams.get("limit");
    const limit = Math.min(200, Math.max(1, Number.parseInt(limitRaw ?? "50", 10) || 50));

    const rows = await prisma.sourceMaterial.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        sha256: true,
        title: true,
        sourceKind: true,
        fileAssetId: true,
        mimeType: true,
        pageCount: true,
        usageScope: true,
        originNote: true,
        pagesJson: true,
        createdAt: true,
      },
    });

    const items = rows.map((row) => {
      const meta = parseStoredMaterialMeta(row.pagesJson);
      return {
        id: row.id,
        sha256: row.sha256,
        title: row.title,
        sourceKind: SourceKindSchema.parse(row.sourceKind),
        fileAssetId: row.fileAssetId,
        mimeType: row.mimeType,
        pageCount: row.pageCount,
        usageScope: row.usageScope,
        originNote: row.originNote,
        needsManualRegion: meta.needsManualRegion,
        manualRegionReason: meta.manualRegionReason,
        pageRasterAssetIds: meta.pageRasterAssetIds,
        parsedQuestionCount: meta.questions.length,
        pages: meta.pages,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "获取原始材料列表失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File) || file.size < 1) {
        throw new ApiError("请上传真实试卷或图片文件", 400, "invalid_request", false);
      }
      if (/\.webarchive$/i.test(file.name)) {
        if(file.size>64*1024*1024)throw new ApiError("网页归档最大 64 MB",413);
        return NextResponse.json(await importWebArchive(Buffer.from(await file.arrayBuffer())));
      }
      const titleRaw = form.get("title");
      const title = typeof titleRaw === "string" && titleRaw.trim() ? titleRaw.trim() : file.name;
      if (!title) {
        throw new ApiError("材料标题不能为空", 400, "invalid_request", false);
      }
      const sourceKindRaw = form.get("sourceKind");
      const sourceKind = typeof sourceKindRaw === "string" && sourceKindRaw.trim()
        ? SourceKindSchema.parse(sourceKindRaw.trim())
        : undefined;
      const originNoteRaw = form.get("originNote");
      const usageScopeRaw = form.get("usageScope");
      const pageFiles = form.getAll("pageImages").filter((f): f is File => f instanceof File && f.size > 0);
      const pageImages = await Promise.all(pageFiles.map(async (f) => Buffer.from(await f.arrayBuffer())));
      const buffer = Buffer.from(await file.arrayBuffer());

      const result = await ingestSourceMaterial({
        title,
        sourceKind,
        mimeType: file.type || "application/octet-stream",
        buffer,
        pageImages: pageImages.length > 0 ? pageImages : undefined,
        originNote: typeof originNoteRaw === "string" && originNoteRaw.trim() ? originNoteRaw.trim() : undefined,
        usageScope: typeof usageScopeRaw === "string" && usageScopeRaw.trim() ? usageScopeRaw.trim() : undefined,
      });
      return NextResponse.json(result, {
        status: result.deduplicated ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const body = MaterialPostJsonSchema.parse(await request.json().catch(() => null));
    const buffer = decodeBase64Strict(body.contentBase64, "contentBase64");
    const pageImages = body.pageImagesBase64?.map((item, idx) =>
      decodeBase64Strict(item, `pageImagesBase64[${idx}]`),
    );

    const result = await ingestSourceMaterial({
      title: body.title,
      sourceKind: body.sourceKind,
      mimeType: body.mimeType,
      buffer,
      pageImages,
      originNote: body.originNote,
      usageScope: body.usageScope,
    });

    return NextResponse.json(result, {
      status: result.deduplicated ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return questionBankRouteError(error, "录入原始材料失败");
  }
}
