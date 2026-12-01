import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { assertClassAvailable, assertSemesterAvailable, assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { ServiceError } from "@/services/service-error";
import { createClassSession, getClassSessionCreationOptions } from "@/services/session-service";
import { sessionConfigFingerprint } from "@/lib/session-config-fingerprint";
import { classProfileFingerprint, semesterProfileFingerprint } from "@/lib/academic-profile-fingerprint";
import { groupLessonLinkFingerprint } from "@/lib/group-lesson-link-fingerprint";

export type AcademicAgentOperation = Extract<AgentOperation, { operation:
  "get_semester" | "get_class" | "list_classes" | "list_students" | "get_student" |
  "list_sessions" | "get_session" | "preview_session_creation" | "create_session"
}>;

function completed(operation: AcademicAgentOperation["operation"], resource: unknown, next: string[]) {
  return { operation, state: "completed" as const, resource, next, retryable: false };
}

async function requireClassInSemester(classId: string, semesterId: string) {
  await assertClassAvailable(classId);
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { semesterId: true } });
  if (klass?.semesterId !== semesterId) throw new ApiError("班级不属于当前学期", 409, "conflict", false);
}

async function requirePageCursor(
  cursor: string | undefined,
  exists: (cursor: string) => Promise<boolean>,
) {
  if (cursor && !(await exists(cursor))) throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
}

function page<T extends { id: string }>(rows: T[], size: number) {
  const items = rows.slice(0, size);
  return { items, nextCursor: rows.length > size ? items[items.length - 1].id : null };
}

function parseJson(value: string) {
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

export async function runAgentAcademicOperation(input: AcademicAgentOperation) {
  try {
    if (input.operation === "get_semester") {
      await assertSemesterAvailable(input.semesterId);
      const semester = await prisma.semester.findUniqueOrThrow({
        where: { id: input.semesterId },
        select: { id: true, name: true, startDate: true, endDate: true, createdAt: true },
      });
      const [classCount, regularSessionCount, checkpointCount, activeStudentCount] = await Promise.all([
        prisma.class.count({ where: { semesterId: input.semesterId, deletedAt: null } }),
        prisma.classSession.count({ where: { semesterId: input.semesterId, type: "REGULAR", OR: [{ classId: null }, { class: { deletedAt: null } }] } }),
        prisma.classSession.count({ where: { semesterId: input.semesterId, type: "CHECKPOINT", OR: [{ classId: null }, { class: { deletedAt: null } }] } }),
        prisma.studentClassEnrollment.count({ where: { semesterId: input.semesterId, rosterStatus: "ACTIVE", class: { deletedAt: null } } }),
      ]);
      return completed(input.operation, { ...semester, profileFingerprint: semesterProfileFingerprint(semester),
        classCount, regularSessionCount, checkpointCount, activeStudentCount }, ["update_semester", "create_class", "list_classes", "list_students", "list_sessions"]);
    }

    if (input.operation === "get_class") {
      await assertClassAvailable(input.classId);
      const klass = await prisma.class.findUniqueOrThrow({ where: { id: input.classId },
        select: { id: true, semesterId: true, code: true, name: true, nextLessonNumber: true,
          _count: { select: { enrollments: true, sessions: true } } },
      });
      const { _count, ...profile } = klass;
      return completed(input.operation, { ...profile, profileFingerprint: classProfileFingerprint(profile),
        enrollmentCount: _count.enrollments, sessionCount: _count.sessions }, ["update_class", "list_students"]);
    }

    if (input.operation === "list_classes") {
      await assertSemesterAvailable(input.semesterId);
      const where = { semesterId: input.semesterId, deletedAt: null } as const;
      await requirePageCursor(input.cursor, async (cursor) => Boolean(await prisma.class.findFirst({ where: { ...where, id: cursor }, select: { id: true } })));
      const size = input.limit ?? 50;
      const rows = await prisma.class.findMany({
        where, orderBy: [{ code: "asc" }, { id: "asc" }], take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, semesterId: true, code: true, name: true, nextLessonNumber: true,
          _count: { select: { enrollments: { where: { rosterStatus: "ACTIVE" } }, sessions: true } } },
      });
      const result = page(rows.map(({ _count, ...klass }) => ({ ...klass, activeStudentCount: _count.enrollments, sessionCount: _count.sessions })), size);
      return completed(input.operation, { classes: result.items, nextCursor: result.nextCursor }, ["get_class", "create_student", "list_students", "list_sessions"]);
    }

    if (input.operation === "list_students") {
      await assertSemesterAvailable(input.semesterId);
      if (input.classId) await requireClassInSemester(input.classId, input.semesterId);
      const where = { semesterId: input.semesterId, class: { deletedAt: null },
        ...(input.classId ? { classId: input.classId } : {}),
        ...(input.scope !== "all" ? { rosterStatus: "ACTIVE" as const } : {}),
      };
      await requirePageCursor(input.cursor, async (cursor) => Boolean(await prisma.studentClassEnrollment.findFirst({ where: { ...where, id: cursor }, select: { id: true } })));
      const size = input.limit ?? 50;
      const rows = await prisma.studentClassEnrollment.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, classId: true, rosterStatus: true, statusEffectiveAt: true,
          class: { select: { code: true, name: true } },
          student: { select: { id: true, studentId: true, name: true, gender: true } } },
      });
      const result = page(rows, size);
      return completed(input.operation, { students: result.items.map(({ student, classId, class: klass, rosterStatus, statusEffectiveAt }) => ({
        ...student, classId, class: klass, rosterStatus, statusEffectiveAt,
      })), nextCursor: result.nextCursor }, ["create_student", "get_student"]);
    }

    if (input.operation === "get_student") {
      await assertSemesterAvailable(input.semesterId);
      const student = await prisma.student.findUnique({ where: { id: input.studentId },
        select: { id: true, studentId: true, name: true, gender: true, createdAt: true, updatedAt: true,
          studentLabels: { select: { label: { select: { id: true, name: true } } } },
          enrollments: { where: { semesterId: input.semesterId, class: { deletedAt: null } },
            select: { id: true, classId: true, rosterStatus: true, statusEffectiveAt: true, class: { select: { code: true, name: true } } } } },
      });
      if (!student) throw new ApiError("学生不存在", 404, "not_found", false);
      const { studentLabels, enrollments, ...profile } = student;
      return completed(input.operation, { ...profile, enrollment: enrollments[0] ?? null, labels: studentLabels.map(({ label }) => label) }, ["update_student", "set_student_labels", "transfer_student", "set_student_roster_status", "list_sessions"]);
    }

    if (input.operation === "list_sessions") {
      await assertSemesterAvailable(input.semesterId);
      if (input.classId) await requireClassInSemester(input.classId, input.semesterId);
      const where = { semesterId: input.semesterId,
        ...(input.classId ? { classId: input.classId } : { OR: [{ classId: null }, { class: { deletedAt: null } }] }),
        ...(input.type ? { type: input.type } : {}),
      };
      await requirePageCursor(input.cursor, async (cursor) => Boolean(await prisma.classSession.findFirst({ where: { ...where, id: cursor }, select: { id: true } })));
      const size = input.limit ?? 50;
      const rows = await prisma.classSession.findMany({
        where, orderBy: [{ date: "desc" }, { code: "desc" }], take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, code: true, semesterId: true, classId: true, type: true, date: true,
          semesterNumber: true, lessonNumber: true, displayLabel: true,
          class: { select: { code: true, name: true } } },
      });
      const result = page(rows, size);
      return completed(input.operation, { sessions: result.items, nextCursor: result.nextCursor }, ["get_session", "list_work"]);
    }

    if (input.operation === "get_session") {
      await assertSessionAvailable(input.sessionId);
      const session = await prisma.classSession.findUnique({ where: { id: input.sessionId },
        select: { id: true, code: true, semesterId: true, classId: true, type: true, date: true,
          semesterNumber: true, lessonNumber: true, displayLabel: true, disabledMetrics: true, metricDescriptors: true,
          commonMaterialConfirmedAt: true, createdAt: true,
          class: { select: { code: true, name: true } },
          groupLessonSession: { select: { groupLessonId: true, syncStatus: true, differenceSummary: true,
            comparable: true, updatedAt: true } },
          _count: { select: { attendances: true, sessionMetrics: true, events: true, communications: true } } },
      });
      if (!session) throw new ApiError("课次不存在", 404, "not_found", false);
      const { disabledMetrics, metricDescriptors, _count, ...details } = session;
      return completed(input.operation, { ...details, disabledMetrics: parseJson(disabledMetrics), metricDescriptors: parseJson(metricDescriptors),
        configFingerprint: sessionConfigFingerprint(session), groupLessonLinkFingerprint: groupLessonLinkFingerprint(session.id, session.groupLessonSession),
        factCounts: _count }, ["list_work", "get_session_group_progress"]);
    }

    if (input.operation === "preview_session_creation") {
      await assertSemesterAvailable(input.semesterId);
      if (input.classId) await requireClassInSemester(input.classId, input.semesterId);
      const options = await getClassSessionCreationOptions({ semesterId: input.semesterId, classId: input.classId, date: input.date });
      return completed(input.operation, options, ["create_session"]);
    }

    await assertSemesterAvailable(input.semesterId);
    if (input.classId) await requireClassInSemester(input.classId, input.semesterId);
    const session = await createClassSession({
      semesterId: input.semesterId, classId: input.classId, date: input.date,
      requestKey: input.requestKey, groupProgressIntent: input.groupProgressIntent,
      commonMaterialLessonNumber: input.commonMaterialLessonNumber, config: input.config,
    });
    await prisma.systemLog.create({ data: { action: "agent.create_session", targetType: "ClassSession", targetId: session.id, detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
    return completed(input.operation, session, ["get_session", "list_work"]);
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
