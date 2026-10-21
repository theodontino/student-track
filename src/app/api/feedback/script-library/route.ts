import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  appendFeedbackScriptLibrary,
  FeedbackScriptLibraryConflictError,
  getFeedbackScriptLibrary,
  previewFeedbackScriptLibraryAppendForSemester,
  replaceFeedbackScriptLibrary,
  saveFeedbackScriptLibrary,
} from "@/services/feedback-script-library-service";
import { ApiError, apiErrorBody } from "@/lib/api-errors";
import { ServiceError } from "@/services/service-error";

function errorResponse(error: unknown, fallback: string) {
  if (error instanceof ApiError) return NextResponse.json(apiErrorBody(error), { status: error.status });
  if (error instanceof FeedbackScriptLibraryConflictError) {
    return NextResponse.json({ error: error.message, code: "append_conflicts", preview: error.preview }, { status: error.status });
  }
  if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
  return NextResponse.json(
    { error: error instanceof Error ? error.message : fallback },
    { status: 400 },
  );
}

export async function GET(request: NextRequest) {
  try {
    const semesterId = request.nextUrl.searchParams.get("semesterId")?.trim() || "";
    const sessionCode = request.nextUrl.searchParams.get("sessionCode")?.trim() || undefined;
    if (!semesterId) return NextResponse.json({ error: "请选择学期" }, { status: 400 });
    return NextResponse.json(await getFeedbackScriptLibrary(prisma, semesterId, sessionCode));
  } catch (error) {
    console.error("[/api/feedback/script-library] get error:", error);
    return errorResponse(error, "获取话术库失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    const isJson = contentType.includes("application/json");
    const jsonBody = isJson ? await request.json().catch(() => ({})) as Record<string, unknown> : null;
    const formData = isJson ? null : await request.formData();
    const value = (key: string) => isJson ? jsonBody?.[key] : formData?.get(key);
    const mode = String(value("mode") ?? value("action") ?? "").trim().toLowerCase();
    const semesterId = String(value("semesterId") || "").trim();
    const sessionCode = String(value("sessionCode") || "").trim() || undefined;
    const replaceExisting = value("replaceExisting") === true || value("replaceExisting") === "true";
    const fileValue = value("file");
    const file = fileValue instanceof File ? fileValue : null;
    if (!semesterId) return NextResponse.json({ error: "请选择学期" }, { status: 400 });

    const payloadValue = value("payload") ?? value("previewPayload");
    let payload: unknown = undefined;
    if (payloadValue !== undefined && payloadValue !== null && payloadValue !== "") {
      try {
        payload = typeof payloadValue === "string" ? JSON.parse(payloadValue) : payloadValue;
      } catch {
        return NextResponse.json({ error: "导入材料预览格式无效，请重新选择文件" }, { status: 400 });
      }
    }
    const decisionsValue = value("decisions") ?? value("conflictDecisions");
    let decisions: unknown = undefined;
    if (decisionsValue !== undefined && decisionsValue !== null && decisionsValue !== "") {
      try {
        decisions = typeof decisionsValue === "string" ? JSON.parse(decisionsValue) : decisionsValue;
      } catch {
        return NextResponse.json({ error: "课次冲突处理选择格式无效" }, { status: 400 });
      }
    }

    if (mode === "preview" || mode === "append_preview" || mode === "append-preview") {
      if (!(file instanceof File)) return NextResponse.json({ error: "请选择话术库 Excel" }, { status: 400 });
      if (file.name.split(".").pop()?.toLowerCase() !== "xlsx") {
        return NextResponse.json({ error: "仅支持 .xlsx 文件" }, { status: 400 });
      }
      const preview = await previewFeedbackScriptLibraryAppendForSemester(prisma, semesterId, await file.arrayBuffer());
      return NextResponse.json({ mode: "append_preview", preview });
    }

    if (mode === "append" || mode === "append_commit" || mode === "append-commit") {
      if (payload === undefined && !(file instanceof File)) return NextResponse.json({ error: "请选择话术库 Excel" }, { status: 400 });
      if (file instanceof File && file.name.split(".").pop()?.toLowerCase() !== "xlsx") {
        return NextResponse.json({ error: "仅支持 .xlsx 文件" }, { status: 400 });
      }
      const source = payload === undefined ? await file!.arrayBuffer() : payload;
      const result = await appendFeedbackScriptLibrary(prisma, semesterId, source as ArrayBuffer | Parameters<typeof appendFeedbackScriptLibrary>[2], decisions as Parameters<typeof appendFeedbackScriptLibrary>[3], sessionCode);
      return NextResponse.json(result);
    }

    if (mode === "replace" || mode === "replace_commit" || mode === "replace-commit") {
      if (payload === undefined && !(file instanceof File)) return NextResponse.json({ error: "请选择话术库 Excel" }, { status: 400 });
      if (file instanceof File && file.name.split(".").pop()?.toLowerCase() !== "xlsx") {
        return NextResponse.json({ error: "仅支持 .xlsx 文件" }, { status: 400 });
      }
      if (!replaceExisting) return NextResponse.json({ error: "整体替换需要明确确认" }, { status: 409 });
      const source = payload === undefined ? await file!.arrayBuffer() : payload;
      return NextResponse.json(await replaceFeedbackScriptLibrary(prisma, semesterId, source as ArrayBuffer | Parameters<typeof replaceFeedbackScriptLibrary>[2], sessionCode));
    }

    if (!(file instanceof File)) return NextResponse.json({ error: "请选择话术库 Excel" }, { status: 400 });
    if (file.name.split(".").pop()?.toLowerCase() !== "xlsx") {
      return NextResponse.json({ error: "仅支持 .xlsx 文件" }, { status: 400 });
    }
    return NextResponse.json(await saveFeedbackScriptLibrary(
      prisma,
      semesterId,
      await file.arrayBuffer(),
      sessionCode,
      replaceExisting,
    ));
  } catch (error) {
    console.error("[/api/feedback/script-library] save error:", error);
    return errorResponse(error, "导入话术库失败");
  }
}
