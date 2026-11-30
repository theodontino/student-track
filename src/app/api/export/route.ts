import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import * as XLSX from "xlsx";
import { apiErrorBody, safeApiError } from "@/lib/api-errors";
import {
  disabledDimensions,
  effectiveScores,
  metricEnabled,
  metricDescriptors,
  sessionDisplayLabel,
  type MetricDimension,
} from "@/lib/session-semantics";
import { requireSemesterId, semesterStudentWhere } from "@/services/student-enrollment-service";

function exportMetricValue(
  metric: { scoreA: number | null; scoreB: number | null; scoreC: number | null; scoreD: number | null },
  session: Parameters<typeof metricEnabled>[0],
  dimension: MetricDimension,
) {
  if (!metricEnabled(session, dimension)) return "N/A";
  const score = metric[`score${dimension}` as "scoreA" | "scoreB" | "scoreC" | "scoreD"];
  return score === null ? "未录入" : score;
}

export async function POST(request: NextRequest) {
  try {
    const { startDate, endDate, includeInactive = false, semesterId: requestedSemesterId } = await request.json();
    if (!startDate || !endDate) return NextResponse.json({ error: "请选择时间范围" }, { status: 400 });
    const semesterId = await requireSemesterId(prisma, requestedSemesterId);
    const BATCH_SIZE = 50;
    const sheet1Data: any[] = [];
    const sheet2Data: any[] = [];
    const sheet3Data: any[] = [];
    const sheet4Data: any[] = [];
    const sheet5Data: any[] = [];
    const enrollmentData: any[] = [];
    const availableSessionScope = {
      semesterId,
      OR: [{ classId: null }, { class: { deletedAt: null } }],
    };
    let page = 0;
    let hasMore = true;

    while (hasMore) {
      const batch = await prisma.student.findMany({
        where: semesterStudentWhere({ semesterId, activeOnly: includeInactive !== true ? true : false }),
        skip: page * BATCH_SIZE,
        take: BATCH_SIZE,
        include: {
          enrollments: {
            where: { semesterId, class: { deletedAt: null, semester: { deletedAt: null } } },
            include: { class: { select: { id: true, code: true, name: true } } },
          },
          sessionMetrics: {
            where: { date: { gte: startDate, lte: endDate }, session: availableSessionScope },
            include: {
              session: {
                select: {
                  id: true,
                  code: true,
                  date: true,
                  semesterNumber: true,
                  type: true,
                  lessonNumber: true,
                  displayLabel: true,
                  disabledMetrics: true,
                  metricDescriptors: true,
                },
              },
            },
            orderBy: { date: "desc" },
          },
          events: {
            where: { session: { ...availableSessionScope, date: { gte: startDate, lte: endDate } } },
            include: { session: { select: { date: true, code: true, type: true, lessonNumber: true, displayLabel: true } } }, orderBy: { createdAt: "desc" },
          },
          communications: {
            where: { session: { ...availableSessionScope, date: { gte: startDate, lte: endDate } } },
            include: { session: { select: { date: true, code: true, type: true, lessonNumber: true, displayLabel: true } } }, orderBy: { createdAt: "desc" },
          },
          attendances: {
            where: { session: { ...availableSessionScope, date: { gte: startDate, lte: endDate } } },
            include: { session: { select: { date: true, semesterNumber: true, code: true, type: true, lessonNumber: true, displayLabel: true, disabledMetrics: true, metricDescriptors: true } } },
            orderBy: { session: { date: "desc" } },
          },
          studentLabels: { include: { label: { select: { name: true } } } },
        },
      });

      for (const s of batch as any[]) {
        const enrollment = s.enrollments[0];
        if (!enrollment) continue;
        const klass = enrollment.class;
        const latestRegularMetric = s.sessionMetrics.find((metric: any) => metric.session?.type === "REGULAR");
        const latestRegularScores = latestRegularMetric
          ? effectiveScores(latestRegularMetric, latestRegularMetric.session)
          : null;
        enrollmentData.push({
          "学期ID": semesterId, "学生ID": s.studentId, "姓名": s.name,
          "班级ID": klass.id, "班级编码": klass.code, "班级": klass.name ?? klass.code,
          "花名册状态": enrollment.rosterStatus === "ACTIVE" ? "在读" : "非活跃",
          "状态生效时间": enrollment.statusEffectiveAt.toISOString(),
        });
        sheet1Data.push({
          "姓名": s.name, "班级编码": klass.code, "班级": klass.name ?? klass.code,
          "学号": s.studentId, "性别": s.gender,
          "花名册状态": enrollment.rosterStatus === "ACTIVE" ? "在读" : "非活跃",
          "状态生效时间": enrollment.statusEffectiveAt.toISOString(),
          "标签": (s.studentLabels || []).map((sl: any) => sl.label.name).join(", "),
          "当前状态": latestRegularMetric && latestRegularScores
            ? `A:${exportMetricValue(latestRegularScores, latestRegularMetric.session, "A")} B:${exportMetricValue(latestRegularScores, latestRegularMetric.session, "B")} C:${exportMetricValue(latestRegularScores, latestRegularMetric.session, "C")} D:${exportMetricValue(latestRegularScores, latestRegularMetric.session, "D")}`
            : "无记录",
        });
        for (const m of s.sessionMetrics) {
          const projected = effectiveScores(m, m.session);
          sheet2Data.push({
            "日期": m.date,
            "学生ID": s.studentId,
            "姓名": s.name,
            "课次编码": m.session?.code ?? "未绑定",
            "课次类型": m.session?.type === "CHECKPOINT" ? "CHECKPOINT（检查点证据）" : "REGULAR",
            "课次标签": m.session ? sessionDisplayLabel(m.session) : "未绑定课次",
            "授课编号": m.session?.lessonNumber ?? "",
            "禁用维度": m.session ? disabledDimensions(m.session).join(",") : "",
            "指标说明": m.session ? JSON.stringify(metricDescriptors(m.session)) : "",
            "维度A (学习&测验)": exportMetricValue(projected, m.session, "A"),
            "维度B (精神&纪律)": exportMetricValue(projected, m.session, "B"),
            "维度C (课后任务)": exportMetricValue(projected, m.session, "C"),
            "维度D (考勤)": exportMetricValue(projected, m.session, "D"),
            "原始得分": m.rawScore ?? "",
            "满分": m.maxScore ?? "",
            "测评状态": m.assessmentStatus ?? "未提供",
            "换算规则版本": m.conversionRuleVersion ?? "",
            "操作人": m.operator,
          });
        }
        for (const e of s.events) sheet3Data.push({ "日期": e.session.date, "学生ID": s.studentId, "姓名": s.name, "事件类型": e.type, "事件描述": e.description, "原始文本": e.rawText, "课次编码": e.session.code, "课次类型": e.session.type === "CHECKPOINT" ? "CHECKPOINT（检查点证据）" : "REGULAR", "课次标签": sessionDisplayLabel(e.session) });
        for (const c of s.communications) sheet4Data.push({ "日期": c.session.date, "学生ID": s.studentId, "姓名": s.name, "沟通对象": c.target, "内容摘要": c.summary, "课次编码": c.session.code, "课次类型": c.session.type === "CHECKPOINT" ? "CHECKPOINT（检查点证据）" : "REGULAR", "课次标签": sessionDisplayLabel(c.session) });
        for (const a of s.attendances || []) sheet5Data.push({ "日期": a.session.date, "学生ID": s.studentId, "姓名": s.name, "课次编码": a.session.code, "课次号": a.session.semesterNumber, "课次类型": a.session.type === "CHECKPOINT" ? "CHECKPOINT（检查点证据）" : "REGULAR", "课次标签": sessionDisplayLabel(a.session), "出勤状态": a.present ? "出勤" : "缺勤" });
      }
      page++;
      hasMore = batch.length === BATCH_SIZE;
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1Data), "学生档案");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet2Data), "每日指标历史");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet3Data), "关键事件日志");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet4Data), "家校沟通记录");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet5Data), "考勤记录");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(enrollmentData), "学期班级归属");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    return new NextResponse(buf, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="Student-Track_${semesterId}_${startDate}_${endDate}.xlsx"`,
      },
    });
  } catch (error) {
    console.error("[/api/export] error:", error);
    const failure = safeApiError(error, "导出失败", "api.export");
    return NextResponse.json(apiErrorBody(failure), { status: failure.status });
  }
}
