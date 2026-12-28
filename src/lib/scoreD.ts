import { StudentRosterStatus, type Prisma } from "@/generated/prisma/client";
import { calculateAttendanceScore } from "@/config/rules";
import { usesAttendance } from "@/lib/session-semantics";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import { prisma } from "@/lib/prisma";

interface RecalculateScoreDOptions {
  semesterId: string;
  studentIds?: string[];
  classId?: string | null;
  targetSessionId?: string | null;
  targetDate?: string;
  createMissingForTargetSession?: boolean;
  updateExistingInSemester?: boolean;
}

/** D uses the student's explicit term attendance, including before a transfer.
 * Each metric is recalculated as of its own session date. Disabled D values are
 * retained, while existing eligible later metrics reflect corrected attendance.
 */
export async function recalculateScoreDForStudents({
  semesterId, studentIds, classId, targetSessionId,
  createMissingForTargetSession = false, updateExistingInSemester = false,
}: RecalculateScoreDOptions, db: Prisma.TransactionClient = prisma) {
  const target = targetSessionId ? await db.classSession.findUnique({ where: { id: targetSessionId } }) : null;
  if (targetSessionId && (!target || (!usesAttendance(target) && !updateExistingInSemester))) return 0;
  const ids = [...new Set((studentIds ?? []).filter(Boolean))];
  if (studentIds && !ids.length) return 0;
  const enrollmentScope = {
    semesterId,
    ...(classId ? { classId } : {}),
    ...(ids.length ? {} : { rosterStatus: StudentRosterStatus.ACTIVE }),
  };
  const students = await db.student.findMany({
    where: {
      ...(ids.length ? { id: { in: ids } } : {}),
      // Explicit callers have already checked identities. Keep historical
      // students even after a transfer/deactivation or a facts-clear operation.
      ...(ids.length ? {} : targetSessionId ? { OR: [
        { enrollments: { some: enrollmentScope } },
        { sessionMetrics: { some: { sessionId: targetSessionId } } },
        { attendances: { some: { sessionId: targetSessionId } } },
      ] } : { enrollments: { some: enrollmentScope } }),
    },
    select: { id: true },
  });
  // The class scopes whose students are affected, not which of that student's
  // attendance records count. This matches the semester-summary denominator.
  const sessions = (await db.classSession.findMany({
    where: { semesterId, type: "REGULAR", semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }] },
    select: { id: true, date: true, type: true, disabledMetrics: true },
  })).filter(usesAttendance);
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const sessionIds = [...sessionById.keys()];
  let changed = 0;
  for (const student of students) {
    const attendance = await db.attendance.findMany({
      where: { studentId: student.id, sessionId: { in: sessionIds } },
      select: { present: true, sessionId: true },
    });
    function scoreAt(date: string) {
      const rows = attendance.filter((row) => sessionById.get(row.sessionId)!.date <= date);
      return calculateAttendanceScore(rows.filter((row) => row.present).length, rows.length);
    }
    const metrics = await db.sessionMetric.findMany({
      where: { studentId: student.id, sessionId: { in: updateExistingInSemester ? sessionIds : targetSessionId && sessionById.has(targetSessionId) ? [targetSessionId] : [] } },
    });
    for (const metric of metrics) {
      const date = sessionById.get(metric.sessionId!)!.date;
      const scoreD = scoreAt(date);
      if (metric.scoreD === scoreD) continue;
      await archiveMetricBeforeUpdate(metric.id, "update", db);
      await db.sessionMetric.update({ where: { id: metric.id }, data: { scoreD } });
      changed++;
    }
    if (targetSessionId && target && sessionById.has(targetSessionId) && createMissingForTargetSession && !metrics.some((metric) => metric.sessionId === targetSessionId)) {
      await db.sessionMetric.create({ data: {
        studentId: student.id, sessionId: targetSessionId, date: target.date,
        scoreA: null, scoreB: null, scoreC: null, scoreD: scoreAt(target.date), operator: "system",
      } });
      changed++;
    }
  }
  return changed;
}
