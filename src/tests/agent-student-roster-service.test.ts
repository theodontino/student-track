import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentStudentRosterOperation } from "@/services/agent-student-roster-service";
import type { StudentRosterWritePreview } from "@/services/student-roster-write-service";
import { TEST_FIXTURE } from "../../scripts/test-fixture-data";

const sourceClassCode = "TEST-AGENT-ROSTER-SOURCE";
const targetClassCode = "TEST-AGENT-ROSTER-TARGET";
const existingNumber = "TEST-AGENT-ROSTER-001";
const newNumber = "TEST-AGENT-ROSTER-002";

afterEach(async () => {
  await prisma.student.deleteMany({ where: { studentId: { in: [existingNumber, newNumber] } } });
  await prisma.class.deleteMany({ where: {
    semesterId: TEST_FIXTURE.semester.id,
    code: { in: [sourceClassCode, targetClassCode] },
  } });
});

describe("agent student roster import", () => {
  it("previews profile, transfer and reactivation changes, commits once, and makes retries stable", async () => {
    const sourceClass = await prisma.class.create({ data: {
      semesterId: TEST_FIXTURE.semester.id, code: sourceClassCode, name: "合成原班",
    } });
    const existing = await prisma.student.create({ data: {
      studentId: existingNumber, name: "旧姓名", gender: "未知",
      enrollments: { create: {
        semesterId: TEST_FIXTURE.semester.id, classId: sourceClass.id, rosterStatus: "INACTIVE",
      } },
    } });
    const rows = [
      { studentNumber: existingNumber, name: "更新姓名", gender: "女" as const,
        classCode: targetClassCode, className: "合成目标班" },
      { studentNumber: newNumber, name: "新增学生", classCode: targetClassCode, className: "合成目标班" },
    ];

    const preview = await runAgentStudentRosterOperation({
      operation: "preview_student_roster_import", semesterId: TEST_FIXTURE.semester.id, rows,
    });
    expect(preview.state).toBe("completed");
    const previewResource = preview.resource as StudentRosterWritePreview;
    expect(previewResource.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "class_created", classCode: targetClassCode }),
      expect.objectContaining({ kind: "profile_changed", studentId: existingNumber }),
      expect.objectContaining({ kind: "transfer", studentId: existingNumber, fromClassCode: sourceClassCode }),
      expect.objectContaining({ kind: "roster_reactivated", studentId: existingNumber }),
      expect.objectContaining({ kind: "student_created", studentId: newNumber }),
    ]));

    const committed = await runAgentStudentRosterOperation({
      operation: "commit_student_roster_import",
      semesterId: TEST_FIXTURE.semester.id,
      rows,
      expectedRowsFingerprint: previewResource.rowsFingerprint,
      expectedPreviewFingerprint: previewResource.previewFingerprint,
      teacherConfirmedPreview: true,
    });
    expect(committed.resource).toMatchObject({ duplicate: false, summary: {
      studentsCreated: 1, profilesUpdated: 1, enrollmentsUpdated: 2, classesTouched: 1,
    } });
    await expect(prisma.student.findUniqueOrThrow({ where: { id: existing.id }, include: {
      enrollments: { where: { semesterId: TEST_FIXTURE.semester.id }, include: { class: true } },
    } })).resolves.toMatchObject({ name: "更新姓名", gender: "女",
      enrollments: [expect.objectContaining({ rosterStatus: "ACTIVE", class: expect.objectContaining({ code: targetClassCode }) })],
    });

    const retry = await runAgentStudentRosterOperation({
      operation: "commit_student_roster_import",
      semesterId: TEST_FIXTURE.semester.id,
      rows,
      expectedRowsFingerprint: previewResource.rowsFingerprint,
      expectedPreviewFingerprint: previewResource.previewFingerprint,
      teacherConfirmedPreview: true,
    });
    expect((retry.resource as { duplicate: boolean }).duplicate).toBe(true);
  });

  it("blocks duplicate source rows and refuses a commit after current roster state changes", async () => {
    const duplicate = await runAgentStudentRosterOperation({
      operation: "preview_student_roster_import",
      semesterId: TEST_FIXTURE.semester.id,
      rows: [
        { studentNumber: newNumber, name: "同一学生", classCode: targetClassCode },
        { studentNumber: newNumber, name: "同一学生", classCode: targetClassCode },
      ],
    });
    expect(duplicate.state).toBe("needs_attention");
    expect((duplicate.resource as StudentRosterWritePreview).errors[0]).toContain("名单中重复");

    const rows = [{ studentNumber: newNumber, name: "新增学生", classCode: targetClassCode }];
    const preview = await runAgentStudentRosterOperation({
      operation: "preview_student_roster_import", semesterId: TEST_FIXTURE.semester.id, rows,
    });
    const previewResource = preview.resource as StudentRosterWritePreview;
    await prisma.class.create({ data: {
      semesterId: TEST_FIXTURE.semester.id, code: targetClassCode, name: "另一个操作刚创建的班级",
    } });
    await expect(runAgentStudentRosterOperation({
      operation: "commit_student_roster_import",
      semesterId: TEST_FIXTURE.semester.id,
      rows,
      expectedRowsFingerprint: previewResource.rowsFingerprint,
      expectedPreviewFingerprint: previewResource.previewFingerprint,
      teacherConfirmedPreview: true,
    })).rejects.toMatchObject({ status: 409, code: "conflict" });
    await expect(prisma.student.findUnique({ where: { studentId: newNumber } })).resolves.toBeNull();
  });
});
