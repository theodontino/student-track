import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-errors";
import { logStudentEnrollmentTransfer } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { changeStudentEnrollmentClass } from "@/services/student-enrollment-service";
import type { StudentRosterImportRow } from "@/services/student-roster-import-service";

type DbClient = PrismaClient | Prisma.TransactionClient;

export type StudentRosterChange =
  | { kind: "class_created"; classCode: string; className: string }
  | { kind: "class_name_filled"; classCode: string; className: string }
  | { kind: "class_name_kept"; classCode: string; before: string; source: string }
  | { kind: "student_created"; studentId: string; name: string; gender: string; classCode: string }
  | { kind: "profile_changed"; studentId: string; before: { name: string; gender: string }; after: { name: string; gender: string } }
  | { kind: "enrollment_created"; studentId: string; fromClassCode: null; classCode: string }
  | { kind: "transfer"; studentId: string; fromClassCode: string; classCode: string }
  | { kind: "roster_reactivated"; studentId: string; classCode: string };

export interface StudentRosterWritePreview {
  semesterId: string;
  rowCount: number;
  rowsFingerprint: string;
  previewFingerprint: string;
  blocked: boolean;
  errors: string[];
  changes: StudentRosterChange[];
  summary: {
    classesCreated: number;
    studentsCreated: number;
    profilesUpdated: number;
    enrollmentsCreated: number;
    transfers: number;
    rosterReactivated: number;
    unchanged: number;
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function clean(value: unknown) {
  return String(value ?? "").trim();
}

export function normalizeStudentRosterRows(rows: StudentRosterImportRow[]) {
  return rows.map((row, index): StudentRosterImportRow => ({
    rowNumber: Number.isInteger(row.rowNumber) && row.rowNumber > 0 ? row.rowNumber : index + 1,
    name: clean(row.name),
    classCode: clean(row.classCode),
    className: clean(row.className),
    studentId: clean(row.studentId),
    gender: clean(row.gender),
    subject: clean(row.subject),
    teacher: clean(row.teacher),
  }));
}

function actionableChanges(changes: StudentRosterChange[]) {
  return changes.filter((change) => change.kind !== "class_name_kept");
}

export async function previewStudentRosterWrite(
  input: { semesterId: string; rows: StudentRosterImportRow[] },
  db: DbClient = prisma,
): Promise<StudentRosterWritePreview> {
  await assertSemesterAvailable(input.semesterId, db);
  const rows = normalizeStudentRosterRows(input.rows);
  const errors: string[] = [];
  const seen = new Map<string, StudentRosterImportRow>();
  for (const row of rows) {
    if (!row.name || !row.classCode || !row.studentId || (row.gender && !["男", "女", "未知"].includes(row.gender))) {
      errors.push(`第 ${row.rowNumber} 行：姓名、班级编号和学号必须完整；性别只能是男、女或未知`);
      continue;
    }
    const previous = seen.get(row.studentId);
    if (previous) {
      if (previous.classCode !== row.classCode) errors.push(`第 ${row.rowNumber} 行：学生 ${row.studentId} 在名单中出现多个班级`);
      else if (previous.name !== row.name || (previous.gender && row.gender && previous.gender !== row.gender)) {
        errors.push(`第 ${row.rowNumber} 行：学生 ${row.studentId} 在名单中的姓名或性别不一致`);
      } else errors.push(`第 ${row.rowNumber} 行：学生 ${row.studentId} 在名单中重复`);
    } else seen.set(row.studentId, row);
  }

  const validRows = rows.filter((row) => row.name && row.classCode && row.studentId && (!row.gender || ["男", "女", "未知"].includes(row.gender)));
  const uniqueStudentIds = [...new Set(validRows.map((row) => row.studentId))];
  const uniqueClassCodes = [...new Set(validRows.map((row) => row.classCode))];
  const [students, classes] = await Promise.all([
    db.student.findMany({
      where: { studentId: { in: uniqueStudentIds } },
      select: {
        id: true, studentId: true, name: true, gender: true, updatedAt: true,
        enrollments: { where: { semesterId: input.semesterId }, select: {
          classId: true, rosterStatus: true, statusEffectiveAt: true,
          class: { select: { code: true } },
        } },
      },
    }),
    db.class.findMany({
      where: { semesterId: input.semesterId, code: { in: uniqueClassCodes } },
      select: { id: true, code: true, name: true, deletedAt: true },
    }),
  ]);
  const studentByNumber = new Map(students.map((student) => [student.studentId, student]));
  const classByCode = new Map(classes.map((klass) => [klass.code, klass]));
  const changes: StudentRosterChange[] = [];

  for (const code of uniqueClassCodes) {
    const source = validRows.find((row) => row.classCode === code)!;
    const existing = classByCode.get(code);
    if (existing?.deletedAt) errors.push(`班级 ${code} 位于回收站，请先恢复或更换班级编号`);
    else if (!existing) changes.push({ kind: "class_created", classCode: code, className: source.className });
    else if (!existing.name && source.className) changes.push({ kind: "class_name_filled", classCode: code, className: source.className });
    else if (existing.name && source.className && existing.name !== source.className) {
      changes.push({ kind: "class_name_kept", classCode: code, before: existing.name, source: source.className });
    }
  }

  for (const row of validRows) {
    const student = studentByNumber.get(row.studentId);
    const enrollment = student?.enrollments[0];
    if (!student) {
      changes.push({ kind: "student_created", studentId: row.studentId, name: row.name,
        gender: row.gender || "未知", classCode: row.classCode });
      continue;
    }
    const nextGender = row.gender || student.gender;
    if (student.name !== row.name || student.gender !== nextGender) {
      changes.push({ kind: "profile_changed", studentId: row.studentId,
        before: { name: student.name, gender: student.gender }, after: { name: row.name, gender: nextGender } });
    }
    if (!enrollment) changes.push({ kind: "enrollment_created", studentId: row.studentId, fromClassCode: null, classCode: row.classCode });
    else if (enrollment.class.code !== row.classCode) changes.push({ kind: "transfer", studentId: row.studentId,
      fromClassCode: enrollment.class.code, classCode: row.classCode });
    if (enrollment?.rosterStatus === "INACTIVE") changes.push({ kind: "roster_reactivated", studentId: row.studentId, classCode: row.classCode });
  }

  const rowsFingerprint = fingerprint(rows.map(({ rowNumber: _rowNumber, subject: _subject, teacher: _teacher, ...row }) => row));
  const state = {
    classes: classes.map((klass) => ({ ...klass, deletedAt: klass.deletedAt?.toISOString() ?? null })),
    students: students.map((student) => ({
      id: student.id, studentId: student.studentId, name: student.name, gender: student.gender,
      updatedAt: student.updatedAt.toISOString(),
      enrollment: student.enrollments[0] ? {
        classId: student.enrollments[0].classId, classCode: student.enrollments[0].class.code,
        rosterStatus: student.enrollments[0].rosterStatus,
        statusEffectiveAt: student.enrollments[0].statusEffectiveAt.toISOString(),
      } : null,
    })),
  };
  const summary = {
    classesCreated: changes.filter((change) => change.kind === "class_created").length,
    studentsCreated: changes.filter((change) => change.kind === "student_created").length,
    profilesUpdated: changes.filter((change) => change.kind === "profile_changed").length,
    enrollmentsCreated: changes.filter((change) => change.kind === "enrollment_created").length,
    transfers: changes.filter((change) => change.kind === "transfer").length,
    rosterReactivated: changes.filter((change) => change.kind === "roster_reactivated").length,
    unchanged: Math.max(0, validRows.length - new Set(actionableChanges(changes)
      .filter((change) => "studentId" in change).map((change) => change.studentId)).size),
  };
  return {
    semesterId: input.semesterId,
    rowCount: rows.length,
    rowsFingerprint,
    previewFingerprint: fingerprint({ semesterId: input.semesterId, rowsFingerprint, state }),
    blocked: errors.length > 0,
    errors,
    changes,
    summary,
  };
}

export async function commitStudentRosterWrite(input: {
  semesterId: string;
  rows: StudentRosterImportRow[];
  expectedRowsFingerprint: string;
  expectedPreviewFingerprint: string;
}) {
  const normalizedRows = normalizeStudentRosterRows(input.rows);
  const result = await prisma.$transaction(async (tx) => {
    const preview = await previewStudentRosterWrite({ semesterId: input.semesterId, rows: normalizedRows }, tx);
    if (preview.blocked) throw new ApiError("名单存在阻断项，请修正后重新预览", 409, "conflict", false, preview);
    if (preview.rowsFingerprint !== input.expectedRowsFingerprint) {
      throw new ApiError("名单内容已变化，请重新预览", 409, "conflict", false, preview);
    }
    if (preview.previewFingerprint !== input.expectedPreviewFingerprint) {
      if (actionableChanges(preview.changes).length === 0) return { preview, duplicate: true, transfers: [] };
      throw new ApiError("名单或现有学生资料已变化，请重新预览", 409, "conflict", false, preview);
    }

    const classByCode = new Map<string, { id: string }>();
    for (const code of [...new Set(normalizedRows.map((row) => row.classCode))]) {
      const source = normalizedRows.find((row) => row.classCode === code)!;
      const existing = await tx.class.findUnique({ where: { semesterId_code: { semesterId: input.semesterId, code } }, select: { id: true } });
      if (existing && source.className) {
        await tx.class.updateMany({ where: { id: existing.id, OR: [{ name: null }, { name: "" }] }, data: { name: source.className } });
      }
      const klass = existing ?? await tx.class.create({ data: {
        semesterId: input.semesterId, code, name: source.className || null,
      }, select: { id: true } });
      classByCode.set(code, klass);
    }

    let studentsCreated = 0;
    let profilesUpdated = 0;
    let enrollmentsUpdated = 0;
    const transfers: Array<{
      studentId: string;
      studentName: string;
      previousClass: { id: string; code: string; name: string | null };
      currentClass: { id: string; code: string; name: string | null };
    }> = [];
    for (const row of normalizedRows) {
      const klass = classByCode.get(row.classCode)!;
      const existing = await tx.student.findUnique({ where: { studentId: row.studentId }, select: { id: true, name: true, gender: true } });
      const nextGender = row.gender || existing?.gender || "未知";
      const student = existing
        ? await tx.student.update({ where: { id: existing.id }, data: { name: row.name, gender: nextGender }, select: { id: true } })
        : await tx.student.create({ data: { name: row.name, studentId: row.studentId, gender: nextGender }, select: { id: true } });
      if (!existing) studentsCreated++;
      else if (existing.name !== row.name || existing.gender !== nextGender) profilesUpdated++;
      const transition = await changeStudentEnrollmentClass(tx, {
        studentId: student.id, semesterId: input.semesterId, classId: klass.id,
      }, { createIfMissing: true, activateExisting: true });
      if (transition.changed && transition.previousClass) transfers.push({
        studentId: student.id, studentName: row.name,
        previousClass: transition.previousClass, currentClass: transition.enrollment.class,
      });
      enrollmentsUpdated++;
    }
    return { preview, duplicate: false, transfers,
      summary: { studentsCreated, profilesUpdated, enrollmentsUpdated, classesTouched: classByCode.size } };
  });
  for (const transfer of result.transfers) await logStudentEnrollmentTransfer({ semesterId: input.semesterId, ...transfer });
  return {
    semesterId: input.semesterId,
    rowCount: normalizedRows.length,
    rowsFingerprint: result.preview.rowsFingerprint,
    duplicate: result.duplicate,
    ...(result.duplicate ? { summary: { studentsCreated: 0, profilesUpdated: 0, enrollmentsUpdated: 0, classesTouched: 0 } } : { summary: result.summary! }),
  };
}
