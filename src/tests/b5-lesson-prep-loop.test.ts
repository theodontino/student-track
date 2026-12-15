import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  exportB4LessonDocument,
  previewB4LessonPrepSlice,
  saveB4LessonPlan,
  verifyB4LessonPlanVersion,
} from "@/services/b4-ui/lesson-prep-slice-service";

const P = "b5-lp-";
const TEACHER = { role: "teacher" as const, actorId: "teacher-main" };
const AGENT = { role: "agent" as const, actorId: "agent-worker" };

afterEach(async () => {
  await prisma.agentCheckpoint.deleteMany({ where: { jobId: { startsWith: `lesson:${P}` } } });
  await prisma.questionAnnotation.deleteMany({ where: { questionId: { startsWith: P } } });
  await prisma.questionVersion.deleteMany({ where: { questionId: { startsWith: P } } });
  await prisma.question.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.classSession.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.studentClassEnrollment.deleteMany({ where: { studentId: { startsWith: P } } });
  await prisma.student.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.class.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.semester.deleteMany({ where: { id: { startsWith: P } } });
});

describe("B5-04 intelligent lesson prep full loop (preview -> lock & save -> verify -> export docx)", () => {
  it("saves locked lesson revision as teacher, blocks Agent save, verifies pinned versions, and exports student & teacher Word docs", async () => {
    const sem = await prisma.semester.create({
      data: { id: `${P}sem`, name: "B5 Prep Sem", startDate: "2026-09-01", endDate: "2027-01-31" },
    });
    const cls = await prisma.class.create({
      data: { id: `${P}cls`, code: `${P}CLS`, name: "B5 备课班", semesterId: sem.id },
    });
    const stu = await prisma.student.create({
      data: { id: `${P}stu`, studentId: `${P}S01`, name: "沈星河", gender: "男" },
    });
    await prisma.studentClassEnrollment.create({
      data: { semesterId: sem.id, classId: cls.id, studentId: stu.id, rosterStatus: "ACTIVE" },
    });
    const session = await prisma.classSession.create({
      data: {
        id: `${P}sess`,
        code: `${P}SESS`,
        date: "2026-10-25",
        type: "REGULAR",
        semesterNumber: 1,
        semesterId: sem.id,
        classId: cls.id,
      },
    });
    await prisma.question.create({
      data: { id: `${P}q1`, subject: "chemistry", currentVersionId: `${P}qv1` },
    });
    await prisma.questionVersion.create({
      data: {
        id: `${P}qv1`,
        questionId: `${P}q1`,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "写出铁与稀盐酸反应的离子方程式。",
        answerText: "Fe + 2H+ = Fe2+ + H2↑",
        analysisText: "铁为单质不拆，稀盐酸强酸拆为氢离子。",
        createdBy: "teacher",
      },
    });
    await prisma.questionAnnotation.createMany({
      data: [
        {
          questionId: `${P}q1`,
          questionVersionId: `${P}qv1`,
          dimension: "capability",
          tag: "离子方程式",
          source: "teacher",
          isActive: true,
        },
        {
          questionId: `${P}q1`,
          questionVersionId: `${P}qv1`,
          dimension: "prerequisite_check",
          tag: "checked_none",
          source: "teacher",
          isActive: true,
        },
      ],
    });

    const auth = { classIds: [cls.id], studentIds: [stu.id] };

    // 1. Preview
    const previewRes = await previewB4LessonPrepSlice(
      {
        targetSessionId: session.id,
        lessonMode: "sync",
        semesterGoal: "掌握离子方程式书写",
        focusTags: ["离子方程式"],
        minutes: 120,
        walkMinutes: 20,
        targetCount: 1,
      },
      auth,
    );
    expect(previewRes.preview.deliverable).toBe(true);
    expect(previewRes.preview.lesson.walkMinutes).toBe(20);

    // 2. Agent blocked from saving formal lesson revision
    await expect(
      saveB4LessonPlan(
        {
          targetSessionId: session.id,
          lessonMode: "sync",
          semesterGoal: "掌握离子方程式书写",
          focusTags: ["离子方程式"],
          minutes: 120,
          walkMinutes: 20,
          targetCount: 1,
          expectedRevision: 0,
          previewHash: previewRes.preview.previewHash,
          requestKey: `${P}save-agent`,
        },
        auth,
        AGENT,
      ),
    ).rejects.toThrow(/仅教师/);

    // 3. Teacher saves initial revision (r1)
    const saved1 = await saveB4LessonPlan(
      {
        targetSessionId: session.id,
        lessonMode: "sync",
        semesterGoal: "掌握离子方程式书写",
        focusTags: ["离子方程式"],
        minutes: 120,
        walkMinutes: 20,
        targetCount: 1,
        expectedRevision: 0,
        previewHash: previewRes.preview.previewHash,
        requestKey: `${P}save-r1`,
      },
      auth,
      TEACHER,
    );
    expect(saved1.saved.revision).toBe(1);

    // 4. Teacher locks first activity module & saves r2
    const firstAct = saved1.saved.lesson.activities[0];
    expect(firstAct).toBeDefined();
    const editedPreview = await previewB4LessonPrepSlice({
      targetSessionId: session.id, lessonMode:"sync", semesterGoal:"掌握离子方程式书写",
      focusTags:["离子方程式"], minutes:120, walkMinutes:20,targetCount:1,
      edits:[{number:firstAct!.number,lock:"module"}],
    }, auth);
    const saved2 = await saveB4LessonPlan(
      {
        targetSessionId: session.id,
        lessonMode: "sync",
        semesterGoal: "掌握离子方程式书写",
        focusTags: ["离子方程式"],
        minutes: 120,
        walkMinutes: 20,
        targetCount: 1,
        expectedRevision: 1,
        previewHash: editedPreview.preview.previewHash,
        requestKey: `${P}save-r2`,
        edits: [{ number: firstAct!.number, lock: "module" }],
      },
      auth,
      TEACHER,
    );
    expect(saved2.saved.revision).toBe(2);
    expect(saved2.saved.lesson.activities.find((a) => a.number === firstAct!.number)?.lock).toBe("module");

    // 5. Verify pinned version & prerequisite gate
    const verified = await verifyB4LessonPlanVersion({ targetSessionId: session.id, revision: 2 }, auth);
    expect(verified.deliverable).toBe(true);
    expect(verified.slotConflicts).toHaveLength(0);

    // 6. Export student & teacher Word documents (.docx ZIP magic header PK)
    const studentDoc = await exportB4LessonDocument(
      { targetSessionId: session.id, mode: "student", revision: 2 },
      auth,
      TEACHER,
    );
    expect(studentDoc.fileName).toContain(".docx");
    expect(studentDoc.buffer.subarray(0, 2).toString("utf8")).toBe("PK");

    const teacherDoc = await exportB4LessonDocument(
      { targetSessionId: session.id, mode: "teacher", revision: 2 },
      auth,
      TEACHER,
    );
    expect(teacherDoc.buffer.subarray(0, 2).toString("utf8")).toBe("PK");
  });
});
