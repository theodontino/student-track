import { prisma } from "@/lib/prisma";
import { usesAttendance } from "@/lib/session-semantics";
import { recalculateScoreDForStudents } from "@/lib/scoreD";
import { ServiceError } from "@/services/service-error";
import { invalidateFeedbackPlans } from "@/services/feedback-plan-invalidation-service";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";

export interface AttendanceUpdate {
  studentId: string;
  present: boolean;
}

/** Updates a session's attendance and derived D scores in one transaction. */
export async function updateSessionAttendance(sessionId: string, updates: AttendanceUpdate[]) {
  if (!sessionId || !Array.isArray(updates)) throw new ServiceError("参数错误", 400);
  if (updates.length === 0) throw new ServiceError("请提供至少一项考勤修改", 400);

  return prisma.$transaction(async (tx) => {
    const session = await tx.classSession.findUnique({
      where: { id: sessionId },
      select: { id: true, semesterId: true, classId: true, date: true, type: true, disabledMetrics: true },
    });
    if (!session) throw new ServiceError("课次不存在", 404);
    if (!usesAttendance(session)) throw new ServiceError("该节点不使用考勤", 400);
    await assertSessionAvailable(session.id, tx);

    const studentIds = Array.from(new Set(updates.map((update) => update.studentId)));
    if (studentIds.length !== updates.length) throw new ServiceError("同一学生不能在一次考勤提交中重复出现", 400);
    if (
      studentIds.some((id) => typeof id !== "string" || !id)
      || updates.some((update) => typeof update.present !== "boolean")
    ) {
      throw new ServiceError("考勤数据格式错误", 400);
    }

    const validStudentCount = await tx.student.count({
      where: {
        id: { in: studentIds },
        ...(session.classId ? {
          OR: [
            { enrollments: { some: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" } } },
            { attendances: { some: { sessionId } } },
            { sessionMetrics: { some: { sessionId } } },
            { events: { some: { sessionId } } },
            { communications: { some: { sessionId } } },
          ],
        } : {}),
      },
    });
    if (validStudentCount !== studentIds.length) {
      throw new ServiceError("学生不存在或不属于当前课次班级", 400);
    }

    const changedStudentIds: string[] = [];
    for (const update of updates) {
      const previous = await tx.attendance.findUnique({
        where: { sessionId_studentId: { sessionId, studentId: update.studentId } },
        select: { present: true },
      });
      if (previous?.present === update.present) continue;
      await tx.attendance.upsert({
        where: { sessionId_studentId: { sessionId, studentId: update.studentId } },
        create: { sessionId, studentId: update.studentId, present: update.present },
        update: { present: update.present },
      });
      changedStudentIds.push(update.studentId);
    }
    if (changedStudentIds.length === 0) return { success: true, duplicate: true };
    await recalculateScoreDForStudents({
      semesterId: session.semesterId,
      studentIds: changedStudentIds,
      classId: session.classId,
      targetSessionId: session.id,
      targetDate: session.date,
      createMissingForTargetSession: true,
      updateExistingInSemester: true,
    }, tx);
    await invalidateFeedbackPlans({
      classId: session.classId ?? undefined,
      semesterId: session.semesterId,
      sessionId: session.id,
      studentIds: changedStudentIds,
    }, tx);
    return { success: true };
  }, { timeout: 15_000 });
}
