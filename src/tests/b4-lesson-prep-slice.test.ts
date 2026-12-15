import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  listB4LessonPrepSources,
  previewB4LessonPrepSlice,
} from "@/services/b4-ui/lesson-prep-slice-service";
import { planLesson } from "@/services/lesson-plan-service";
import { LessonPlanSchema } from "@/lib/contracts/lesson-plan";
import { createReportSelectionSnapshot } from "@/services/question-matrix-service";

const P = "b4-lp-";

async function cleanupFixture() {
  await prisma.agentCheckpoint.deleteMany({ where: { jobId: { startsWith: `lesson:${P}` } } });
  await prisma.reportSelectionSnapshot.deleteMany({ where: { id: { startsWith: "sel_" } } });
  await prisma.studentQuestionResponse.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.questionAnnotation.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.questionVersion.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.question.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.classSession.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.studentClassEnrollment.deleteMany({ where: { semesterId: `${P}sem` } });
  await prisma.student.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.class.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.semester.deleteMany({ where: { id: `${P}sem` } });
}

async function seedFixture() {
  await prisma.semester.create({
    data: { id: `${P}sem`, name: "2026合成春", startDate: "2026-01-01", endDate: "2026-07-01" },
  });
  await prisma.class.create({
    data: { id: `${P}cls-1`, semesterId: `${P}sem`, code: `${P}C1`, name: "实验一班" },
  });
  await prisma.student.create({
    data: { id: `${P}stu-1`, studentId: `${P}S1`, name: "合成生", gender: "男" },
  });
  await prisma.studentClassEnrollment.create({
    data: { semesterId: `${P}sem`, classId: `${P}cls-1`, studentId: `${P}stu-1`, rosterStatus: "ACTIVE" },
  });
  await prisma.classSession.createMany({
    data: [
      {
        id: `${P}ses-0`,
        code: `${P}2026031501`,
        date: "2026-03-15",
        type: "REGULAR",
        semesterNumber: 1,
        semesterId: `${P}sem`,
        classId: `${P}cls-1`,
      },
      {
        id: `${P}ses-1`,
        code: `${P}2026040101`,
        date: "2026-04-01",
        type: "REGULAR",
        semesterNumber: 2,
        semesterId: `${P}sem`,
        classId: `${P}cls-1`,
      },
    ],
  });
  await prisma.question.create({
    data: { id: `${P}q-1`, subject: "chemistry", currentVersionId: `${P}qv-1` },
  });
  await prisma.questionVersion.create({
    data: {
      id: `${P}qv-1`,
      questionId: `${P}q-1`,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "合成备课题：氧化还原",
      createdBy: "teacher",
    },
  });
  await prisma.questionAnnotation.createMany({
    data: [
      {
        id: `${P}ann-check`,
        questionId: `${P}q-1`,
        questionVersionId: `${P}qv-1`,
        dimension: "prerequisite_check",
        tag: "checked_none",
        source: "teacher",
        isActive: true,
      },
      {
        id: `${P}ann-cap`,
        questionId: `${P}q-1`,
        questionVersionId: `${P}qv-1`,
        dimension: "capability",
        tag: "守恒计算",
        source: "teacher",
        isActive: true,
      },
    ],
  });
  await prisma.studentQuestionResponse.create({
    data: {
      id: `${P}resp-1`,
      idempotencyKey: `${P}resp-1`,
      questionId: `${P}q-1`,
      questionVersionId: `${P}qv-1`,
      studentId: `${P}stu-1`,
      classId: `${P}cls-1`,
      sessionId: `${P}ses-0`,
      occurredAt: "2026-03-15",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "wrong",
      classification: "prompted_wrong",
    },
  });
}

describe("B4-04 Selection-to-lesson read-only preview slice", () => {
  beforeEach(async () => {
    await cleanupFixture();
    await seedFixture();
  });

  afterEach(async () => {
    await cleanupFixture();
  });

  it("enforces class/selection authorization boundaries and previews 120-min lesson with 20-min walkMinutes without writes", async () => {
    const snap = await createReportSelectionSnapshot({
      reportKind: "question_response_matrix",
      filters: {
        classIds: [`${P}cls-1`],
        questionIds: [`${P}q-1`],
        studentIds: [`${P}stu-1`],
        sessionIds: [`${P}ses-0`],
        classifications: [],
        questionVersionMode: "all",
      },
      selectedStudentIds: [`${P}stu-1`],
      selectedQuestionIds: [`${P}q-1`],
      denominatorMode: "submitted",
    });

    await expect(
      previewB4LessonPrepSlice(
        { targetSessionId: `${P}ses-1`, selectionSnapshotId: snap.selectionId, focusTags: ["守恒计算"] },
        { classIds: [`${P}other`], studentIds: [`${P}stu-1`] },
      ),
    ).rejects.toThrow("无权");

    const sources = await listB4LessonPrepSources(`${P}sem`, `${P}cls-1`, {
      classIds: [`${P}cls-1`],
      studentIds: [`${P}stu-1`],
    });
    expect(sources.sessions.map((s) => s.id)).toEqual([`${P}ses-1`, `${P}ses-0`]);
    expect(sources.selectionSnapshots.some((s) => s.id === snap.selectionId)).toBe(true);

    const checkpointsBefore = await prisma.agentCheckpoint.count({ where: { jobId: `lesson:${P}ses-1` } });
    const out = await previewB4LessonPrepSlice(
      {
        targetSessionId: `${P}ses-1`,
        selectionSnapshotId: snap.selectionId,
        focusTags: ["守恒计算"],
        minutes: 120,
        walkMinutes: 20,
      },
      { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`] },
    );
    const checkpointsAfter = await prisma.agentCheckpoint.count({ where: { jobId: `lesson:${P}ses-1` } });

    expect(checkpointsBefore).toBe(0);
    expect(checkpointsAfter).toBe(0);
    expect(out.readOnlyPreview).toBe(true);
    expect(out.requiresTeacherApprovalForSave).toBe(true);
    expect(out.selectionSummary).toMatchObject({
      selectionId: snap.selectionId,
      selectedQuestionCount: 1,
      selectedStudentCount: 1,
    });
    expect(out.preview.lesson.walkMinutes).toBe(20);
    expect(out.preview.totalMinutes).toBeGreaterThanOrEqual(20);
    expect(out.preview.deliverable).toBe(true);
    expect(out.preview.lesson.activities[0]).toMatchObject({
      questionId: `${P}q-1`,
      versionId: `${P}qv-1`,
    });
  });

  it("rejects a restricted roster and impossible time budget, and preserves saved brief", async () => {
    const request = { targetSessionId: `${P}ses-1`, focusTags: ["守恒计算"], excludeSeen: false };
    const auth = { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`] };
    await expect(previewB4LessonPrepSlice(request, { ...auth, studentIds: [] })).rejects.toThrow("完整在读名单权限");
    await expect(previewB4LessonPrepSlice({ ...request, minutes: 20, walkMinutes: 21 }, auth)).rejects.toThrow("不能超过总课时");
    const first = await previewB4LessonPrepSlice(request, auth);
    await planLesson(LessonPlanSchema.parse({
      operation: "plan_lesson", action: "save", targetSessionId: request.targetSessionId,
      revision: 0, requestKey: "example-b4-save", previewHash: first.preview.previewHash,
      minutes: 120, walkMinutes: 20, carryMinutes: 0, brief: {
        studentIds: auth.studentIds,
        semesterGoal: "本节课堂精准训练与前置巩固", focusTags: request.focusTags,
        lessonMode: "sync", excludedKnowledgeTags: [], targetCount: 5, minutes: 120, excludeSeen: false,
      },
    }));
    await expect(previewB4LessonPrepSlice({ ...request, lessonMode: "preview" }, auth)).rejects.toThrow("备课条件不可被预览覆盖");
    const same = await previewB4LessonPrepSlice(request, auth);
    expect(same.hasExistingSavedRevision).toBe(true);
    expect(same.preview.saved).toBe(false);
    expect(await prisma.agentCheckpoint.count({ where: { jobId: `lesson:${P}ses-1` } })).toBe(1);
  });

  it("propagates unconfirmed prerequisite gate on sync lesson preview without bypassing safety rules", async () => {
    await prisma.questionAnnotation.update({
      where: { id: `${P}ann-check` },
      data: { isActive: false },
    });
    await prisma.questionAnnotation.create({
      data: {
        id: `${P}ann-prereq`,
        questionId: `${P}q-1`,
        questionVersionId: `${P}qv-1`,
        dimension: "prerequisite_knowledge",
        tag: "电化学前置",
        source: "teacher",
        isActive: true,
      },
    });
    await prisma.questionAnnotation.create({
      data: {
        id: `${P}ann-check-new`,
        questionId: `${P}q-1`,
        questionVersionId: `${P}qv-1`,
        dimension: "prerequisite_check",
        tag: "checked_with_prerequisites",
        source: "teacher",
        isActive: true,
      },
    });

    const out = await previewB4LessonPrepSlice(
      {
        targetSessionId: `${P}ses-1`,
        focusTags: ["守恒计算"],
        lessonMode: "sync",
        excludeSeen: false,
      },
      { classIds: [`${P}cls-1`], studentIds: [`${P}stu-1`] },
    );

    expect(out.preview.deliverable).toBe(false);
    expect(out.preview.unconfirmedPrerequisites).toContain("电化学前置");
  });
});
