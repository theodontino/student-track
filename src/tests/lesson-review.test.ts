import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { reviewLesson } from "@/services/lesson-review-service";
import { ReviewLessonSchema } from "@/lib/contracts/lesson-review";
import { buildQuestionUsageHistoryReport } from "@/services/fixed-reports-service";
import { queryQuestions } from "@/services/question-response-service";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { runAgentOperation } from "@/services/agent-workflow-service";

it("keeps a lesson proposal separate from usage and submitted evidence until explicit review", async () => {
  const key = "test-review-" + randomUUID();
  const sem = await prisma.semester.create({
    data: { name: key, startDate: "2025-01-01", endDate: "2025-12-31" },
  });
  const semesterId = sem.id;
  const sessionId = key + "-session";
  const ids = [1, 2, 3, 4].map((n) => key + "-q" + n);
  const studentId = key + "-student";
  const planJob = "lesson:" + sessionId,
    reviewJob = "lesson-review:" + sessionId;
  try {
    const cls = await prisma.class.create({
      data: { semesterId, code: key, name: "测试班" },
    });
    const classId = cls.id;
    const session = await prisma.classSession.create({
      data: {
        id: sessionId,
        code: key,
        classId,
        date: "2025-05-06",
        semesterId,
        semesterNumber: 1,
        lessonNumber: 1,
      },
    });
    await prisma.student.create({
      data: { id: studentId, name: "张三", studentId: key, gender: "男" },
    });
    await prisma.studentClassEnrollment.create({
      data: { studentId, semesterId, classId, rosterStatus: "ACTIVE" },
    });
    for (const id of ids) {
      await prisma.question.create({
        data: {
          id,
          currentVersionId: id + "-v2",
          versions: {
            create: [1, 2].map((versionNumber) => ({
              versionNumber,
              id: id + "-v" + versionNumber,
              changeKind:
                versionNumber === 1 ? "initial_capture" : "content_revision",
              createdBy: "teacher",
              stemText: "测试题" + versionNumber,
            })),
          },
        },
      });
    }
    const activities = ids
      .slice(0, 3)
      .map((questionId) => ({ questionId, versionId: questionId + "-v1" }));
    const snapshot = JSON.stringify({
      lesson: {
        brief: { targetSessionId: sessionId },
        activities,
        studentIds: [studentId],
      },
    });
    await prisma.agentCheckpoint.create({
      data: { jobId: planJob, revision: 2, requestKey: key, snapshot },
    });
    const read = {
      operation: "review_lesson",
      targetSessionId: sessionId,
      revision: 2,
      action: "get",
    } as const;
    const items = [
      {
        status: "used",
        questionId: ids[0],
        versionId: ids[0] + "-v1",
        usageKind: "taught",
        prompt: "none",
      },
      { status: "skipped", questionId: ids[1], note: "时间不足" },
      {
        status: "replaced",
        questionId: ids[2],
        actualQuestionId: ids[3],
        versionId: ids[3] + "-v1",
        usageKind: "retested",
        prompt: "prompted",
        note: "提示守恒关系",
      },
    ];
    const input = ReviewLessonSchema.parse({
      ...read,
      action: "confirm",
      requestKey: key,
      teacherConfirmed: true,
      items,
    });
    expect(await reviewLesson(read)).toMatchObject({
      confirmed: false,
      plannedActivities: activities,
    });
    expect(
      ReviewLessonSchema.safeParse({ ...input, teacherConfirmed: false })
        .success,
    ).toBe(false);
    expect(
      ReviewLessonSchema.safeParse({ ...input, teacherConfirmed: undefined })
        .success,
    ).toBe(false);
    await expect(reviewLesson({ ...input, revision: 1 })).rejects.toMatchObject(
      { status: 409 },
    );
    for (const changed of [
      items.slice(1),
      [items[0], items[0], items[2]],
      [{ ...items[0], versionId: ids[0] + "-v2" }, ...items.slice(1)],
      [...items.slice(0, 2), { ...items[2], versionId: ids[1] + "-v1" }],
      [
        ...items.slice(0, 2),
        { ...items[2], actualQuestionId: ids[0], versionId: ids[0] + "-v1" },
      ],
    ]) {
      await expect(
        reviewLesson(ReviewLessonSchema.parse({ ...input, items: changed })),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(
      await prisma.questionUsageRecord.count({ where: { sessionId } }),
    ).toBe(0);
    expect(
      await prisma.agentCheckpoint.count({ where: { jobId: reviewJob } }),
    ).toBe(0);
    const imported = await prisma.questionUsageRecord.create({
      data: {
        sessionId,
        questionId: ids[1],
        questionVersionId: ids[1] + "-v1",
        usageKind: "taught",
        occurredAt: session.date,
      },
    });
    await expect(reviewLesson(input)).rejects.toMatchObject({ status: 409 });
    await prisma.questionUsageRecord.delete({ where: { id: imported.id } });
    const result = (await runAgentOperation(AgentOperationSchema.parse(input)))
      .resource;
    expect(result).toMatchObject({ confirmed: true, duplicate: false, items });
    expect(await reviewLesson(input)).toEqual({
      ...(result as object),
      duplicate: true,
    });
    await expect(
      reviewLesson({ ...input, requestKey: key + "-again" }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      reviewLesson({
        ...input,
        items: input.items?.map((i) => ({ ...i, note: "变更" })),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await reviewLesson(read)).toEqual(result);
    expect(
      await prisma.studentQuestionResponse.count({ where: { sessionId } }),
    ).toBe(0);
    const before = await buildQuestionUsageHistoryReport({
      sessionIds: [sessionId],
      questionIds: ids,
    });
    expect(before.summary.totalActualUsageRecords).toBe(2);
    for (const row of before.questions) {
      expect(row.actualUsageCount).toBe(
        [ids[0], ids[3]].includes(row.questionId) ? 1 : 0,
      );
      if (row.actualUsageCount)
        expect(row.usageRecords[0].questionVersionId).toBe(
          row.questionId + "-v1",
        );
    }
    const response = {
      idempotencyKey: key,
      questionId: ids[3],
      questionVersionId: ids[3] + "-v1",
      studentId,
      classId,
      sessionId,
      occurredAt: session.date,
      submissionStatus: "submitted",
      outcome: "correct",
      initialAnswerText: "待定",
      revisedAnswerText: "正确",
      prompts: [{ promptText: "利用守恒关系" }],
    };
    const write = AgentOperationSchema.parse({
      operation: "record_question_responses",
      items: [response],
    });
    await runAgentOperation(write);
    await runAgentOperation(write);
    const query = await queryQuestions({
      sessionId,
      studentId,
      questionId: ids[3],
    });
    expect(query.questions[0].responses).toHaveLength(1);
    expect(query.questions[0].responses[0]).toMatchObject({
      questionVersionId: response.questionVersionId,
      classification: "prompted_correct",
    });
    const after = await buildQuestionUsageHistoryReport({
      sessionIds: [sessionId],
      questionIds: [ids[3]],
    });
    expect(after.questions[0].seenStudents).toMatchObject([
      { studentId, latestClassification: "prompted_correct" },
    ]);
    await prisma.class.update({
      where: { id: classId },
      data: { deletedAt: new Date() },
    });
    await expect(reviewLesson(read)).rejects.toMatchObject({ status: 404 });
  } finally {
    await prisma.agentCheckpoint.deleteMany({
      where: { jobId: { in: [planJob, reviewJob] } },
    });
    await prisma.studentQuestionResponse.deleteMany({ where: { sessionId } });
    await prisma.questionUsageRecord.deleteMany({ where: { sessionId } });
    await prisma.question.deleteMany({ where: { id: { in: ids } } });
    await prisma.student.deleteMany({ where: { id: studentId } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.delete({ where: { id: semesterId } });
  }
});
