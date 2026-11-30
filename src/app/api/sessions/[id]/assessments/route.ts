import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import {
  getCheckpointAssessments,
  saveCheckpointAssessments,
} from "@/services/checkpoint-assessment-service";
import { ServiceError } from "@/services/service-error";

function noStoreJson(value: unknown) {
  return NextResponse.json(value, { headers: { "Cache-Control": "no-store" } });
}

function assessmentStatusLabel(status: string | null, scoreA: number | null) {
  if (status === "RECORDED") return "已录入";
  if (status === "NOT_COLLECTED") return "未收集";
  if (status === "ABSENT") return "缺考";
  return scoreA !== null ? "仅有A评价" : "未录入";
}

function historyHasDisabledA(snapshot: string | null) {
  if (!snapshot) return false;
  try {
    const parsed = JSON.parse(snapshot) as { disabledMetrics?: unknown };
    return Array.isArray(parsed.disabledMetrics) && parsed.disabledMetrics.includes("A");
  } catch {
    return false;
  }
}

function failure(error: unknown, fallback: string) {
  if (error instanceof ServiceError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  const apiFailure = safeApiError(error, fallback);
  return NextResponse.json(apiErrorBody(apiFailure), { status: apiFailure.status });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const result = await getCheckpointAssessments(id);
    if (request.nextUrl.searchParams.get("format") !== "xlsx") {
      return noStoreJson(result);
    }

    const currentRows = result.roster.map((row) => ({
      "学生ID": row.studentId,
      "姓名": row.name,
      "班级ID": row.classId ?? "",
      "班级编码": row.classCode ?? "",
      "班级": row.className ?? "",
      "花名册状态": row.rosterStatus ?? "未知",
      "可编辑": row.editable ? "是" : "否",
      "原始得分": row.rawScore ?? "",
      "满分": row.maxScore ?? "",
      "测评状态": row.assessmentStatus ?? "",
      "测评状态（显示）": assessmentStatusLabel(row.assessmentStatus, row.scoreA),
      "A（换算）": result.session.disabledMetrics.includes("A") ? "N/A" : row.scoreA ?? "",
      "保存的A原值": row.scoreA ?? "",
      "换算规则版本": row.conversionRuleVersion ?? "",
      "课次编码": result.session.code,
      "课次日期": result.session.date,
      "课次类型": result.session.type,
      "课次标签": result.session.displayLabel ?? "",
      "禁用维度": result.session.disabledMetrics.join(","),
      "指标说明": JSON.stringify(result.session.metricDescriptors),
    }));
    const historyRows = result.roster.flatMap((row) => row.history.map((history) => ({
      "学生ID": row.studentId,
      "姓名": row.name,
      "原始得分": history.rawScore ?? "",
      "满分": history.maxScore ?? "",
      "测评状态": history.assessmentStatus ?? "",
      "测评状态（显示）": assessmentStatusLabel(history.assessmentStatus, history.scoreA),
      "A（换算）": historyHasDisabledA(history.sessionConfigSnapshot) ? "N/A" : history.scoreA ?? "",
      "保存的A原值": history.scoreA ?? "",
      "换算规则版本": history.conversionRuleVersion ?? "",
      "归档时间": history.archivedAt,
      "变更类型": history.changeType,
      "配置快照": history.sessionConfigSnapshot ?? "",
    })));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(currentRows), "检查点成绩");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(historyRows), "成绩历史");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    return new NextResponse(buffer, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="Student-Track_${result.session.code}_assessment.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return failure(error, "读取检查点测评失败");
  }
}

async function save(request: NextRequest, params: Promise<{ id: string }>) {
  try {
    const { id } = await params;
    const body = await request.json() as { results?: unknown };
    return noStoreJson(await saveCheckpointAssessments(id, body?.results));
  } catch (error) {
    return failure(error, "保存检查点测评失败");
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return save(request, context.params);
}

// POST is kept as a small compatibility alias for clients that model batch
// fact confirmation as a create operation. Both methods share the same
// idempotent, transaction-backed implementation.
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return save(request, context.params);
}
