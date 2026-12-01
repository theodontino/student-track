import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import { requireSemesterId } from "@/services/student-enrollment-service";
import {
  analyzeStudentRosterRows,
  parseStudentRosterWorkbook,
  selectStudentRosterRows,
  type StudentRosterImportRow,
} from "@/services/student-roster-import-service";
import { commitStudentRosterWrite, previewStudentRosterWrite } from "@/services/student-roster-write-service";

function fileFingerprint(buffer: ArrayBuffer) {
  return createHash("sha256").update(Buffer.from(buffer)).digest("hex");
}

function selectedClassCodes(formData: FormData) {
  const raw = formData.get("selectedClassCodes");
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string" && Boolean(value.trim())) : [];
  } catch {
    return [];
  }
}

function selectionKey(classCodes: string[] | null) {
  return classCodes === null ? "all" : JSON.stringify([...new Set(classCodes)].sort());
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    const semesterRaw = formData.get("semesterId");
    const semesterId = await requireSemesterId(prisma, typeof semesterRaw === "string" ? semesterRaw : undefined);
    if (!(file instanceof File)) return NextResponse.json({ error: "请上传文件" }, { status: 400 });
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (extension !== "xlsx" && extension !== "csv") return NextResponse.json({ error: "仅支持 .xlsx 或 .csv 文件" }, { status: 400 });
    const buffer = await file.arrayBuffer();
    const fingerprint = fileFingerprint(buffer);
    const parsed = parseStudentRosterWorkbook(buffer, extension);
    if (parsed.error) return NextResponse.json({ error: parsed.error, blocked: true, fingerprint }, { status: 400 });
    const mode = String(formData.get("mode") || "preview");
    const selection = selectedClassCodes(formData);
    if (mode === "analyze") {
      return NextResponse.json({ success: true, mode: "analyze", semesterId, fingerprint, ...analyzeStudentRosterRows(parsed.rows, parsed.detectedColumns) });
    }
    if (selection && selection.length === 0) return NextResponse.json({ error: "请至少选择一个班级", blocked: true, fingerprint }, { status: 400 });
    const rows = selectStudentRosterRows(parsed.rows, selection ?? []);
    if (rows.length === 0) return NextResponse.json({ error: "所选范围没有可导入的学生", blocked: true, fingerprint }, { status: 400 });
    const preview = await previewStudentRosterWrite({ rows, semesterId });
    const currentSelectionKey = selectionKey(selection);
    if (mode !== "confirm") return NextResponse.json({
      success: !preview.blocked,
      ...(preview.blocked ? { error: "预览存在阻断项，请按明细修正后重试" } : {}),
      mode: "preview",
      fingerprint,
      selectionKey: currentSelectionKey,
      previewStateFingerprint: preview.previewFingerprint,
      previewRowsFingerprint: preview.rowsFingerprint,
      ...preview,
    }, { status: preview.blocked ? 409 : 200 });
    if (preview.blocked) return NextResponse.json({ error: "预览存在阻断项，未写入", mode: "preview", fingerprint, ...preview }, { status: 409 });
    const previewSemesterId = formData.get("previewSemesterId");
    if (previewSemesterId !== null && String(previewSemesterId) !== semesterId) return NextResponse.json({ error: "所选学期已变化，请重新预览", code: "semester_mismatch" }, { status: 409 });
    if (String(formData.get("previewFingerprint") || "") !== fingerprint) return NextResponse.json({ error: "文件已变化，请重新预览", code: "fingerprint_mismatch" }, { status: 409 });
    if (String(formData.get("previewSelectionKey") || "") !== currentSelectionKey) return NextResponse.json({ error: "所选班级已变化，请重新预览", code: "selection_mismatch" }, { status: 409 });
    const previewStateFingerprint = String(formData.get("previewStateFingerprint") || "");
    const previewRowsFingerprint = String(formData.get("previewRowsFingerprint") || "");
    if (!previewStateFingerprint || !previewRowsFingerprint) return NextResponse.json({ error: "缺少名单预览凭证，请重新预览", code: "preview_required" }, { status: 409 });
    const result = await commitStudentRosterWrite({ semesterId, rows,
      expectedRowsFingerprint: previewRowsFingerprint, expectedPreviewFingerprint: previewStateFingerprint });
    return NextResponse.json({ success: true, mode: "committed", semesterId, fingerprint, total: rows.length,
      duplicate: result.duplicate, ...result.summary });
  } catch (error) {
    console.error("[/api/students/import] error:", error);
    if (error instanceof ServiceError && error.status < 500) return NextResponse.json({ error: error.message }, { status: error.status });
    const failure = safeApiError(error, "导入失败，请检查文件格式", "api.student_import");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}
