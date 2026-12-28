import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { classProfileFingerprint, semesterProfileFingerprint } from "@/lib/academic-profile-fingerprint";
import { logStudentEnrollmentTransfer } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { assertClassInSemester, transferStudentEnrollment } from "@/services/student-enrollment-service";
import { ServiceError } from "@/services/service-error";

export type AcademicMaintenanceAgentOperation = Extract<AgentOperation, { operation:
  "create_semester" | "create_class" | "create_student" | "update_semester" | "update_class" |
  "update_student" | "set_student_labels" | "transfer_student" | "set_student_roster_status"
}>;

function stableId(kind: string, requestKey: string) {
  return `ag-${kind}-${createHash("sha256").update(`${kind}\0${requestKey}`).digest("hex").slice(0, 32)}`;
}

function isUniqueConstraint(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

function validDate(value: string) {
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

async function audit(operation: string, targetType: string, targetId: string) {
  await prisma.systemLog.create({ data: { action: `agent.${operation}`, targetType, targetId,
    detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
}

async function createSemester(input: Extract<AcademicMaintenanceAgentOperation, { operation: "create_semester" }>) {
  if (!validDate(input.startDate) || !validDate(input.endDate) || input.startDate > input.endDate) {
    throw new ApiError("学期起止日期无效", 400, "invalid_request", false);
  }
  const id = stableId("semester", input.requestKey);
  let created = false;
  try {
    await prisma.semester.create({ data: { id, name: input.name, startDate: input.startDate, endDate: input.endDate } });
    created = true;
  } catch (error) { if (!isUniqueConstraint(error)) throw error; }
  const semester = await prisma.semester.findUniqueOrThrow({ where: { id },
    select: { id: true, name: true, startDate: true, endDate: true, deletedAt: true } });
  if (semester.deletedAt) throw new ApiError("学期位于回收站，当前不可用", 409, "scope_in_recycle_bin", false);
  if (semester.name !== input.name || semester.startDate !== input.startDate || semester.endDate !== input.endDate) {
    throw new ApiError("同一创建键已用于其他学期内容", 409, "conflict", false);
  }
  if (created) await audit(input.operation, "Semester", id);
  return { operation: input.operation, state: "completed" as const,
    resource: { id, name: semester.name, startDate: semester.startDate, endDate: semester.endDate, duplicate: !created },
    next: ["get_semester", "create_class"], retryable: false };
}

async function createClass(input: Extract<AcademicMaintenanceAgentOperation, { operation: "create_class" }>) {
  await assertSemesterAvailable(input.semesterId);
  const id = stableId("class", input.requestKey);
  const name = input.name?.trim() || null;
  let created = false;
  try {
    await prisma.class.create({ data: { id, semesterId: input.semesterId, code: input.code, name } });
    created = true;
  } catch (error) { if (!isUniqueConstraint(error)) throw error; }
  const klass = await prisma.class.findUnique({ where: { id },
    select: { id: true, semesterId: true, code: true, name: true, deletedAt: true } });
  if (!klass) throw new ApiError("该学期内班级编号已存在", 409, "conflict", false);
  if (klass.deletedAt) throw new ApiError("班级位于回收站，当前不可用", 409, "scope_in_recycle_bin", false);
  if (klass.semesterId !== input.semesterId || klass.code !== input.code || klass.name !== name) {
    throw new ApiError("同一创建键已用于其他班级内容", 409, "conflict", false);
  }
  if (created) await audit(input.operation, "Class", id);
  return { operation: input.operation, state: "completed" as const,
    resource: { id, semesterId: klass.semesterId, code: klass.code, name: klass.name, duplicate: !created },
    next: ["list_classes", "create_student"], retryable: false };
}

async function createStudent(input: Extract<AcademicMaintenanceAgentOperation, { operation: "create_student" }>) {
  await assertClassInSemester(prisma, input.classId, input.semesterId);
  const id = stableId("student", input.requestKey);
  let created = false;
  try {
    await prisma.student.create({ data: { id, studentId: input.studentNumber, name: input.name, gender: input.gender,
      enrollments: { create: { semesterId: input.semesterId, classId: input.classId } },
    } });
    created = true;
  } catch (error) { if (!isUniqueConstraint(error)) throw error; }
  const student = await prisma.student.findUnique({ where: { id },
    select: { id: true, studentId: true, name: true, gender: true,
      enrollments: { where: { semesterId: input.semesterId }, select: { classId: true, rosterStatus: true, statusEffectiveAt: true } },
    } });
  if (!student) throw new ApiError("学号已存在", 409, "conflict", false);
  if (student.studentId !== input.studentNumber || student.name !== input.name || student.gender !== input.gender
    || student.enrollments[0]?.classId !== input.classId) {
    throw new ApiError("同一创建键已用于其他学生内容或归属已变化", 409, "conflict", false);
  }
  if (created) await audit(input.operation, "Student", id);
  return { operation: input.operation, state: "completed" as const, resource: {
    id, studentId: student.studentId, name: student.name, gender: student.gender,
    enrollment: student.enrollments[0], duplicate: !created,
  }, next: ["get_student"], retryable: false };
}

async function updateSemester(input: Extract<AcademicMaintenanceAgentOperation, { operation: "update_semester" }>) {
  if (Object.keys(input.changes).length === 0) throw new ApiError("请提供要修改的学期字段", 400, "invalid_request", false);
  const result = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(input.semesterId, tx);
    const current = await tx.semester.findUniqueOrThrow({ where: { id: input.semesterId },
      select: { id: true, name: true, startDate: true, endDate: true } });
    const next = { ...current, ...input.changes };
    if (!validDate(next.startDate) || !validDate(next.endDate) || next.startDate > next.endDate) {
      throw new ApiError("学期起止日期无效", 400, "invalid_request", false);
    }
    if (semesterProfileFingerprint(next) === semesterProfileFingerprint(current)) {
      return { semester: current, duplicate: true };
    }
    if (semesterProfileFingerprint(current) !== input.expectedProfileFingerprint) {
      throw new ApiError("学期资料已变化，请重新读取", 409, "conflict", false);
    }
    const changed = await tx.semester.updateMany({
      where: { id: current.id, name: current.name, startDate: current.startDate, endDate: current.endDate },
      data: input.changes,
    });
    if (changed.count !== 1) throw new ApiError("学期资料已变化，请重新读取", 409, "conflict", false);
    return { semester: next, duplicate: false };
  });
  if (!result.duplicate) await audit(input.operation, "Semester", input.semesterId);
  return { operation: input.operation, state: "completed" as const, resource: {
    ...result.semester, profileFingerprint: semesterProfileFingerprint(result.semester), duplicate: result.duplicate,
  }, next: ["get_semester"], retryable: false };
}

async function updateClass(input: Extract<AcademicMaintenanceAgentOperation, { operation: "update_class" }>) {
  if (Object.keys(input.changes).length === 0) throw new ApiError("请提供要修改的班级字段", 400, "invalid_request", false);
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.class.findUnique({ where: { id: input.classId },
      select: { id: true, semesterId: true, code: true, name: true } });
    if (!current) throw new ApiError("班级不存在", 404, "not_found", false);
    await assertClassInSemester(tx, input.classId, current.semesterId);
    const next = { ...current, ...input.changes, name: input.changes.name === undefined ? current.name : input.changes.name || null };
    if (classProfileFingerprint(next) === classProfileFingerprint(current)) return { klass: current, duplicate: true };
    if (classProfileFingerprint(current) !== input.expectedProfileFingerprint) {
      throw new ApiError("班级资料已变化，请重新读取", 409, "conflict", false);
    }
    const changed = await tx.class.updateMany({ where: { id: current.id, semesterId: current.semesterId,
      code: current.code, name: current.name }, data: { code: next.code, name: next.name } });
    if (changed.count !== 1) throw new ApiError("班级资料已变化，请重新读取", 409, "conflict", false);
    return { klass: next, duplicate: false };
  });
  if (!result.duplicate) await audit(input.operation, "Class", input.classId);
  return { operation: input.operation, state: "completed" as const, resource: {
    ...result.klass, profileFingerprint: classProfileFingerprint(result.klass), duplicate: result.duplicate,
  }, next: ["get_class"], retryable: false };
}

async function updateStudent(input: Extract<AcademicMaintenanceAgentOperation, { operation: "update_student" }>) {
  if (Object.keys(input.changes).length === 0) throw new ApiError("请提供要修改的学生字段", 400, "invalid_request", false);
  const result = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(input.semesterId, tx);
    const current = await tx.student.findUnique({ where: { id: input.studentId },
      select: { id: true, studentId: true, name: true, gender: true, updatedAt: true,
        enrollments: { where: { semesterId: input.semesterId }, select: { classId: true } } },
    });
    if (!current) throw new ApiError("学生不存在", 404, "not_found", false);
    if (!current.enrollments[0]) throw new ApiError("学生在所选学期没有班级归属", 409, "conflict", false);
    await assertClassInSemester(tx, current.enrollments[0].classId, input.semesterId);
    const next = { name: input.changes.name ?? current.name,
      studentId: input.changes.studentNumber ?? current.studentId, gender: input.changes.gender ?? current.gender };
    if (next.name === current.name && next.studentId === current.studentId && next.gender === current.gender) {
      return { student: { id: current.id, studentId: current.studentId, name: current.name,
        gender: current.gender, updatedAt: current.updatedAt }, duplicate: true };
    }
    if (current.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new ApiError("学生资料已变化，请重新读取", 409, "conflict", false);
    }
    const changed = await tx.student.updateMany({ where: { id: current.id, updatedAt: current.updatedAt },
      data: { ...next, updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)) } });
    if (changed.count !== 1) throw new ApiError("学生资料已变化，请重新读取", 409, "conflict", false);
    const student = await tx.student.findUniqueOrThrow({ where: { id: input.studentId },
      select: { id: true, studentId: true, name: true, gender: true, updatedAt: true } });
    return { student, duplicate: false };
  });
  if (!result.duplicate) await audit(input.operation, "Student", input.studentId);
  return { operation: input.operation, state: "completed" as const,
    resource: { ...result.student, duplicate: result.duplicate }, next: ["get_student"], retryable: false };
}

async function setStudentLabels(input: Extract<AcademicMaintenanceAgentOperation, { operation: "set_student_labels" }>) {
  const labelNames = [...new Set(input.labelNames)].sort();
  const result = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(input.semesterId, tx);
    const current = await tx.student.findUnique({ where: { id: input.studentId }, select: {
      id: true, updatedAt: true,
      enrollments: { where: { semesterId: input.semesterId }, select: { classId: true } },
      studentLabels: { select: { label: { select: { name: true } } } },
    } });
    if (!current) throw new ApiError("学生不存在", 404, "not_found", false);
    if (!current.enrollments[0]) throw new ApiError("学生在所选学期没有班级归属", 409, "conflict", false);
    await assertClassInSemester(tx, current.enrollments[0].classId, input.semesterId);
    const existing = current.studentLabels.map(({ label }) => label.name).sort();
    if (JSON.stringify(existing) === JSON.stringify(labelNames)) {
      return { labels: existing, updatedAt: current.updatedAt, duplicate: true };
    }
    if (current.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new ApiError("学生标签已变化，请重新读取", 409, "conflict", false);
    }
    const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
    const changed = await tx.student.updateMany({ where: { id: current.id, updatedAt: current.updatedAt }, data: { updatedAt } });
    if (changed.count !== 1) throw new ApiError("学生标签已变化，请重新读取", 409, "conflict", false);
    await tx.studentLabel.deleteMany({ where: { studentId: input.studentId } });
    for (const name of labelNames) {
      const label = await tx.label.upsert({ where: { name }, update: {}, create: { name } });
      await tx.studentLabel.create({ data: { studentId: input.studentId, labelId: label.id } });
    }
    return { labels: labelNames, updatedAt, duplicate: false };
  });
  if (!result.duplicate) await audit(input.operation, "Student", input.studentId);
  return { operation: input.operation, state: "completed" as const, resource: result,
    next: ["get_student"], retryable: false };
}

async function transferStudent(input: Extract<AcademicMaintenanceAgentOperation, { operation: "transfer_student" }>) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.studentClassEnrollment.findUnique({
      where: { studentId_semesterId: { studentId: input.studentId, semesterId: input.semesterId } },
      select: { classId: true },
    });
    if (!current) throw new ServiceError("学生在所选学期没有班级归属", 404);
    await assertClassInSemester(tx, current.classId, input.semesterId);
    if (current.classId === input.classId) return { duplicate: true, currentClassId: current.classId, previousClass: null };
    if (current.classId !== input.expectedClassId) throw new ServiceError("学生班级归属已变化，请重新读取", 409);
    const transition = await transferStudentEnrollment(tx, {
      studentId: input.studentId, semesterId: input.semesterId, classId: input.classId,
    });
    return { duplicate: !transition.changed, currentClassId: transition.enrollment.classId,
      previousClass: transition.previousClass, currentClass: transition.enrollment.class };
  });
  if (!result.duplicate && result.previousClass && result.currentClass) {
    await logStudentEnrollmentTransfer({ studentId: input.studentId, semesterId: input.semesterId,
      previousClass: result.previousClass, currentClass: result.currentClass });
    await audit(input.operation, "Student", input.studentId);
  }
  return { operation: input.operation, state: "completed" as const,
    resource: { studentId: input.studentId, semesterId: input.semesterId, classId: result.currentClassId,
      previousClass: result.previousClass, duplicate: result.duplicate }, next: ["get_student"], retryable: false };
}

async function setRosterStatus(input: Extract<AcademicMaintenanceAgentOperation, { operation: "set_student_roster_status" }>) {
  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.studentClassEnrollment.findUnique({
      where: { studentId_semesterId: { studentId: input.studentId, semesterId: input.semesterId } },
    });
    if (!current) throw new ServiceError("学生在所选学期没有班级归属", 404);
    await assertClassInSemester(tx, current.classId, input.semesterId);
    if (current.rosterStatus === input.status) return { enrollment: current, duplicate: true };
    if (current.statusEffectiveAt.toISOString() !== input.expectedStatusEffectiveAt) {
      throw new ServiceError("花名册状态已变化，请重新读取", 409);
    }
    const effectiveAt = new Date(Math.max(Date.now(), current.statusEffectiveAt.getTime() + 1));
    const changed = await tx.studentClassEnrollment.updateMany({
      where: { id: current.id, rosterStatus: current.rosterStatus, statusEffectiveAt: current.statusEffectiveAt },
      data: { rosterStatus: input.status, statusEffectiveAt: effectiveAt },
    });
    if (changed.count !== 1) throw new ServiceError("花名册状态已变化，请重新读取", 409);
    const enrollment = await tx.studentClassEnrollment.findUniqueOrThrow({ where: { id: current.id } });
    return { enrollment, duplicate: false };
  });
  if (!result.duplicate) await audit(input.operation, "Student", input.studentId);
  return { operation: input.operation, state: "completed" as const, resource: {
    studentId: input.studentId, semesterId: input.semesterId, classId: result.enrollment.classId,
    rosterStatus: result.enrollment.rosterStatus, statusEffectiveAt: result.enrollment.statusEffectiveAt,
    duplicate: result.duplicate,
  }, next: ["get_student"], retryable: false };
}

export async function runAgentAcademicMaintenanceOperation(input: AcademicMaintenanceAgentOperation) {
  try {
    if (input.operation === "create_semester") return await createSemester(input);
    if (input.operation === "create_class") return await createClass(input);
    if (input.operation === "create_student") return await createStudent(input);
    if (input.operation === "update_semester") return await updateSemester(input);
    if (input.operation === "update_class") return await updateClass(input);
    if (input.operation === "update_student") return await updateStudent(input);
    if (input.operation === "set_student_labels") return await setStudentLabels(input);
    if (input.operation === "transfer_student") return await transferStudent(input);
    return await setRosterStatus(input);
  } catch (error) {
    if (isUniqueConstraint(error)) throw new ApiError("编号已存在，请重新读取后选择", 409, "conflict", false);
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
