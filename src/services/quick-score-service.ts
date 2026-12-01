import { normalizeDimensionScore, normalizeScoreA } from "@/config/rules";
import { metricEnabled, usesAttendance } from "@/lib/session-semantics";
import { prisma } from "@/lib/prisma";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import { logAction } from "@/lib/logger";
import { recalculateScoreDForStudents } from "@/lib/scoreD";
import { ServiceError } from "@/services/service-error";
import { invalidateFeedbackPlans } from "@/services/feedback-plan-invalidation-service";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";

export interface QuickScoreEntry {
  studentId: string;
  date?: string;
  scoreA?: number | null;
  scoreB?: number | null;
  scoreC?: number | null;
  note?: string;
}

export interface QuickAttendanceEntry {
  studentId: string;
  present: boolean;
}

export interface SubmitQuickScoresInput {
  scores?: QuickScoreEntry[];
  sessionCode?: string;
  attendances?: QuickAttendanceEntry[];
}

function normalizeScore(value: unknown, dimension: "A" | "B" | "C") {
  if (value === null) return null;
  const score = dimension === "A" ? normalizeScoreA(value) : normalizeDimensionScore(value);
  if (score === null) throw new ServiceError("评分必须是有效数字", 400);
  return score;
}

function checkpointActiveRosterWhere(session: { semesterId: string; classId: string | null }) {
  return {
    semesterId: session.semesterId,
    rosterStatus: "ACTIVE" as const,
    ...(session.classId ? { classId: session.classId } : {}),
    class: { deletedAt: null, semester: { deletedAt: null } },
  };
}

/**
 * Persists one quick-score submission atomically, including metric history,
 * classroom notes, attendance, and the derived D score.
 */
export async function submitQuickScores(input: SubmitQuickScoresInput) {
  const scores = input.scores ?? [];
  if (!Array.isArray(scores)) throw new ServiceError("评分数据格式错误", 400);
  if (input.attendances !== undefined && !Array.isArray(input.attendances)) {
    throw new ServiceError("考勤数据格式错误", 400);
  }
  if (scores.length === 0 && !(input.sessionCode && input.attendances?.length)) {
    throw new ServiceError("请提交至少一项评分、考勤或备注修改", 400);
  }
  if (new Set(scores.map((score) => score.studentId)).size !== scores.length
      || (input.attendances && new Set(input.attendances.map((entry) => entry.studentId)).size !== input.attendances.length)) {
    throw new ServiceError("同一学生不能在一次评分或考勤提交中重复出现", 400);
  }

  const result = await prisma.$transaction(async (tx) => {
    const session = input.sessionCode
      ? await tx.classSession.findUnique({
          where: { code: input.sessionCode },
          select: { id: true, semesterId: true, classId: true, date: true, type: true, disabledMetrics: true },
        })
      : null;
    if (input.sessionCode && !session) throw new ServiceError("课次不存在", 404);
    if (session) await assertSessionAvailable(session.id, tx);
    if (session && input.attendances?.length && !usesAttendance(session)) {
      throw new ServiceError("该节点不使用考勤", 400);
    }

    const submittedStudentIds = Array.from(new Set([
      ...scores.map((score) => score.studentId),
      ...(input.attendances ?? []).map((attendance) => attendance.studentId),
    ]));
    if (submittedStudentIds.some((id) => typeof id !== "string" || !id)) {
      throw new ServiceError("学生 ID 不能为空", 400);
    }

    const validStudentCount = await tx.student.count({
      where: session?.type === "CHECKPOINT"
        ? {
            id: { in: submittedStudentIds },
            enrollments: { some: checkpointActiveRosterWhere(session) },
          }
        : {
            id: { in: submittedStudentIds },
            ...(session?.classId ? {
              OR: [
                { enrollments: { some: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" } } },
                { sessionMetrics: { some: { sessionId: session.id } } },
                { attendances: { some: { sessionId: session.id } } },
                { events: { some: { sessionId: session.id } } },
                { communications: { some: { sessionId: session.id } } },
              ],
            } : {}),
          },
    });
    if (validStudentCount !== submittedStudentIds.length) {
      if (session?.type === "CHECKPOINT") {
        throw new ServiceError("存在不属于当前课次学期班级 ACTIVE 花名册的学生", 409);
      }
      throw new ServiceError("学生不存在或不属于当前课次班级", 400);
    }

    const logEntries: QuickScoreEntry[] = [];
    const changedStudentIds = new Set<string>();

    for (const entry of scores) {
      for (const dimension of ["A", "B", "C"] as const) {
        if (entry[`score${dimension}`] !== undefined && !metricEnabled(session, dimension)) {
          throw new ServiceError(`${dimension} 已设为不适用，启用后才能修改`, 400);
        }
      }
      if (!session && !entry.date) throw new ServiceError("无课次评分必须提供日期", 400);
      const changes = {
        ...(entry.scoreA !== undefined ? { scoreA: normalizeScore(entry.scoreA, "A") } : {}),
        ...(entry.scoreB !== undefined ? { scoreB: normalizeScore(entry.scoreB, "B") } : {}),
        ...(entry.scoreC !== undefined ? { scoreC: normalizeScore(entry.scoreC, "C") } : {}),
      };
      const hasScores = Object.keys(changes).length > 0;
      const note = entry.note?.trim();
      if (!hasScores && !(note && session)) throw new ServiceError("请提供要修改的评分或课次备注", 400);
      const initialScores = { scoreA: null, scoreB: null, scoreC: null, ...changes };
      const metricDate = session?.date ?? entry.date!;

      if (hasScores && session) {
        const existing = await tx.sessionMetric.findUnique({
          where: { studentId_sessionId: { studentId: entry.studentId, sessionId: session.id } },
        });
        if (entry.scoreA !== undefined && existing?.assessmentStatus) {
          throw new ServiceError("该 A 由原始成绩计算，请修改原始得分与满分", 400);
        }
        if (!existing || Object.entries(changes).some(([key, value]) => existing[key as keyof typeof changes] !== value)) {
          if (existing) await archiveMetricBeforeUpdate(existing.id, "update", tx);
          await tx.sessionMetric.upsert({
            where: { studentId_sessionId: { studentId: entry.studentId, sessionId: session.id } },
            create: {
              studentId: entry.studentId,
              date: metricDate,
              sessionId: session.id,
              ...initialScores,
              operator: "quickScore",
            },
            update: changes,
          });
          changedStudentIds.add(entry.studentId);
          logEntries.push({ studentId: entry.studentId, ...changes });
        }
      } else if (hasScores) {
        const existing = await tx.sessionMetric.findFirst({
          where: { studentId: entry.studentId, date: metricDate, sessionId: null },
          orderBy: { createdAt: "desc" },
        });
        if (existing && Object.entries(changes).some(([key, value]) => existing[key as keyof typeof changes] !== value)) {
          await archiveMetricBeforeUpdate(existing.id, "update", tx);
          await tx.sessionMetric.update({ where: { id: existing.id }, data: changes });
          changedStudentIds.add(entry.studentId);
          logEntries.push({ studentId: entry.studentId, ...changes });
        } else if (!existing) {
          await tx.sessionMetric.create({
            data: {
              studentId: entry.studentId,
              date: metricDate,
              sessionId: null,
              ...initialScores,
              operator: "quickScore",
            },
          });
          changedStudentIds.add(entry.studentId);
          logEntries.push({ studentId: entry.studentId, ...changes });
        }
      }

      if (note && session) {
        const eventKey = { studentId: entry.studentId, sessionId: session.id, description: note };
        const existingEvent = await tx.event.findUnique({ where: { studentId_sessionId_description: eventKey }, select: { id: true } });
        if (!existingEvent) {
          await tx.event.create({ data: {
            studentId: entry.studentId,
            sessionId: session.id,
            type: "课堂表现",
            description: note,
            rawText: note,
          } });
          changedStudentIds.add(entry.studentId);
        }
      }
    }

    if (session && input.attendances?.length) {
      for (const attendance of input.attendances) {
        if (typeof attendance.present !== "boolean") {
          throw new ServiceError("考勤状态必须是布尔值", 400);
        }
        const previous = await tx.attendance.findUnique({
          where: { sessionId_studentId: { sessionId: session.id, studentId: attendance.studentId } },
          select: { present: true },
        });
        if (previous?.present === attendance.present) continue;
        await tx.attendance.upsert({
          where: {
            sessionId_studentId: {
              sessionId: session.id,
              studentId: attendance.studentId,
            },
          },
          create: {
            sessionId: session.id,
            studentId: attendance.studentId,
            present: attendance.present,
          },
          update: { present: attendance.present },
        });
        changedStudentIds.add(attendance.studentId);
      }

    }

    // A newly entered A/B/C row also needs D from existing explicit attendance.
    // A note-only submission must not create a metric, and an empty attendance
    // array must not accidentally recalculate/create rows for the entire class.
    const metricStudentIds = [...new Set([
      ...scores.filter((entry) => entry.scoreA !== undefined || entry.scoreB !== undefined || entry.scoreC !== undefined).map((entry) => entry.studentId),
      ...(input.attendances ?? []).map((entry) => entry.studentId),
    ])];
    const derivedChanges = session && usesAttendance(session) && metricStudentIds.length
      ? await recalculateScoreDForStudents({
        semesterId: session.semesterId,
        studentIds: metricStudentIds,
        classId: session.classId,
        targetSessionId: session.id,
        targetDate: session.date,
        createMissingForTargetSession: true,
        updateExistingInSemester: Boolean(input.attendances?.length),
      }, tx)
      : 0;

    if (session && (changedStudentIds.size || derivedChanges)) {
      await invalidateFeedbackPlans({
        classId: session.classId ?? undefined,
        semesterId: session.semesterId,
        sessionId: session.id,
        studentIds: derivedChanges ? submittedStudentIds : [...changedStudentIds],
      }, tx);
    }

    return {
      count: scores.length,
      attUpdated: session ? input.attendances?.length ?? 0 : 0,
      logEntries,
      duplicate: changedStudentIds.size === 0 && derivedChanges === 0,
    };
  });

  for (const entry of result.logEntries) {
    void logAction({
      action: "score.updated",
      targetType: "Student",
      targetId: entry.studentId,
      detail: { ...entry, operator: "quickScore", sessionCode: input.sessionCode },
    });
  }

  return { success: true, count: result.count, attUpdated: result.attUpdated, duplicate: result.duplicate };
}
