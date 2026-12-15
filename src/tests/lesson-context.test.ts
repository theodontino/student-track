import { prepareLesson } from "@/services/lesson-preparation-service";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { getLessonContext } from "@/services/lesson-context-service";
import { createReportSelectionSnapshot } from "@/services/question-matrix-service";
import { PrepareLessonSchema } from "@/lib/contracts/lesson-preparation";

it("starts a lesson from a scoped response or snapshot without treating plans, unconfirmed memory or future answers as facts", async () => {
  const prefix = "test-lesson-" + randomUUID();
  const semesterId = prefix + "-sem",
    classId = prefix + "-class",
    studentId = prefix + "-student",
    other = prefix + "-other";
  const questionId = prefix + "-q",
    questionVersionId = prefix + "-v",
    materialId = prefix + "-m";
  const targetSessionId = prefix + "-3";
  const samples = ["mastered", "same", "transfer", "outside", "unknown"].map(
    (n) => prefix + n,
  );
  let snapshotId: string | undefined;
  try {
    await prisma.semester.create({
      data: {
        id: semesterId,
        name: prefix,
        startDate: "2099-01-01",
        endDate: "2099-12-31",
      },
    });
    await prisma.class.create({
      data: { id: classId, semesterId, name: "测试班", code: prefix },
    });
    for (const id of [studentId, other]) {
      await prisma.student.create({
        data: {
          id,
          gender: "未知",
          name: id === studentId ? "张三" : "李四",
          studentId: id,
        },
      });
      await prisma.studentClassEnrollment.create({
        data: { semesterId, classId, studentId: id, rosterStatus: "ACTIVE" },
      });
    }
    for (const n of [1, 2, 3]) {
      const id = prefix + "-" + n;
      await prisma.classSession.create({
        data: {
          id,
          semesterId,
          classId,
          code: id,
          semesterNumber: n,
          lessonNumber: n,
          date: "2099-01-0" + n,
        },
      });
    }
    const hash = "1".repeat(32) + randomUUID().replaceAll("-", "");
    await prisma.questionAsset.create({
      data: {
        id: materialId,
        assetKind: "source_material",
        mimeType: "application/pdf",
        sizeBytes: 1,
        sha256: hash,
        relativeLocator: prefix,
      },
    });
    await prisma.sourceMaterial.create({
      data: {
        id: materialId,
        fileAssetId: materialId,
        mimeType: "application/pdf",
        sha256: hash,
        title: prefix,
        sourceKind: "pdf",
      },
    });
    await prisma.question.create({
      data: {
        id: questionId,
        currentVersionId: questionVersionId,
        versions: {
          create: {
            id: questionVersionId,
            versionNumber: 1,
            changeKind: "initial_capture",
            stemText: "测试题",
            createdBy: "teacher",
          },
        },
        annotations: {
          create: { dimension: "capability", tag: "推导", source: "teacher" },
        },
      },
    });
    await prisma.teachingMemory.create({
      data: {
        scopeType: "student",
        scopeId: studentId,
        semesterId,
        semesterKey: "current",
        memoryTier: "semester",
        confirmedAt: new Date(),
        status: "confirmed",
        sourceFingerprint: prefix,
        content: JSON.stringify({
          schoolProgress: "氧化还原",
          pendingAgentProposal: { schoolProgress: "test-private" },
        }),
      },
    });
    await prisma.teachingMemory.create({
      data: {
        scopeType: "student",
        scopeId: other,
        semesterId,
        semesterKey: "current",
        memoryTier: "semester",
        status: "draft",
        sourceFingerprint: prefix,
        content: JSON.stringify({ schoolProgress: "test-private" }),
      },
    });
    const sessionId = prefix + "-1";
    await prisma.questionUsageRecord.create({
      data: {
        questionId,
        questionVersionId,
        sessionId,
        usageKind: "taught",
        occurredAt: "2099-01-01",
      },
    });
    await prisma.lessonQuestionShortlistItem.create({
      data: { questionId, targetSessionId: prefix + "-2" },
    });
    const responseId = prefix + "-response";
    for (const id of [responseId, prefix + "-late", prefix + "-peer"]) {
      const future = id.endsWith("late");
      await prisma.studentQuestionResponse.create({
        data: {
          id,
          idempotencyKey: id,
          studentId: id.endsWith("peer") ? other : studentId,
          classId,
          sessionId: future ? targetSessionId : sessionId,
          questionId,
          questionVersionId,
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "wrong",
          classification: "independent_wrong",
          occurredAt: future ? "2099-01-03" : "2099-01-01",
        },
      });
    }
    const req = {
      operation: "get_lesson_context" as const,
      targetSessionId,
      semesterGoal: "期末复习",
      materialIds: [materialId],
    };
    const general = await getLessonContext(req);
    expect(general.issues).toContain("school_progress_missing");
    expect(JSON.stringify(general)).not.toContain("test-private");
    expect(general.lastTaught?.id).toBe(sessionId);
    expect(general.schedule).toHaveLength(3);
    const fromAnswer = await getLessonContext({ ...req, responseId });
    expect(fromAnswer.recent.map((r) => r.id)).toEqual([responseId]);
    expect(fromAnswer.progress[0].confirmed?.schoolProgress).toBe("氧化还原");
    expect(
      PrepareLessonSchema.parse(fromAnswer.suggestedRequest),
    ).toMatchObject({
      studentIds: [studentId],
      focusTags: ["推导"],
      materialIds: [materialId],
      responseId,
    });
    // Timed individual practice starts at the original response. Another
    // independent success excludes that type even on an unseen question.
    for (const [i, id] of samples.entries()) {
      const v = id + "-v";
      await prisma.question.create({
        data: {
          id,
          currentVersionId: v,
          versions: {
            create: {
              id: v,
              versionNumber: 1,
              changeKind: "initial_capture",
              createdBy: "teacher",
              stemText: "合成推导题" + i,
              answerText: "测试答案",
              analysisText: "测试解析",
            },
          },
          annotations: {
            create: [
              {
                source: "teacher",
                dimension: "capability",
                tag: "推导",
                questionVersionId: v,
              },
              {
                source: "teacher",
                dimension: "prerequisite_check",
                tag: "checked_none",
                questionVersionId: v,
              },
              ...(i === 4
                ? []
                : [
                    {
                      source: "teacher",
                      dimension: "question_type",
                      tag: i < 2 ? "计算" : "实验",
                      questionVersionId: v,
                    },
                  ]),
            ],
          },
          ...(i === 3
            ? {}
            : {
                appearances: {
                  create: {
                    materialId,
                    locatorFingerprint: id,
                    questionNo: String(i + 1),
                  },
                },
              }),
        },
      });
    }
    await prisma.studentQuestionResponse.update({
      where: { id: responseId },
      data: {
        classification: "prompted_correct",
        assistLevel: "prompted",
        outcome: "correct",
      },
    });
    await prisma.studentQuestionResponse.create({
      data: {
        studentId,
        questionId: samples[0],
        questionVersionId: samples[0] + "-v",
        sessionId,
        classId,
        idempotencyKey: prefix + "-done",
        occurredAt: "2098-12-31",
        submissionStatus: "submitted",
        classification: "independent_correct",
        assistLevel: "independent",
        outcome: "correct",
      },
    });
    const timed = await prepareLesson(
      PrepareLessonSchema.parse({
        ...fromAnswer.suggestedRequest,
        minutes: 50,
        targetCount: 2,
        avoidMasteredTypes: true,
      }),
    );
    expect(timed.proposal.duplicateTypes).toContain(samples[1]);
    expect(timed.proposal.typeUnknown).toContain(samples[4]);
    expect(timed.proposal.shortfall).toBe(1);
    expect(timed.proposal.activities.map((a) => a.question.questionId)).toEqual(
      [samples[2]],
    );
    expect(timed.proposal.activities[0].minutes).toBe(50);
    expect(timed.proposal.activities[0].role).toBe("独立迁移检验");
    const snapshot = await createReportSelectionSnapshot({
      filters: {
        classIds: [classId],
        sessionIds: [sessionId],
        questionIds: [questionId],
      },
      selectedStudentIds: [studentId],
    });
    snapshotId = snapshot.selectionId;
    const fromReport = await getLessonContext({
      ...req,
      selectionSnapshotId: snapshotId,
    });
    expect(fromReport.origin.sourceResponses.map((r) => r.id)).toEqual([
      responseId,
    ]);
    expect(fromReport.suggestedRequest).toMatchObject({
      studentIds: [studentId],
      selectionSnapshotId: snapshotId,
    });
    const preparedFromSnapshot = await prepareLesson(
      PrepareLessonSchema.parse({
        ...fromReport.suggestedRequest,
        focusTags: ["推导"],
        coveredPrerequisites: [],
      }),
    );
    expect(preparedFromSnapshot.origin).toEqual({
      selectionSnapshotId: snapshotId,
      responseId: null,
      sourceResponseIds: [responseId],
      denominatorMode: "submitted",
    });
    expect(
      preparedFromSnapshot.evidence.some((e) => e.id === responseId),
    ).toBe(true);
    await expect(
      prepareLesson(
        PrepareLessonSchema.parse({
          ...fromAnswer.suggestedRequest,
          selectionSnapshotId: snapshotId,
        }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    // Regression (a): two students where one succeeds and one fails -> NOT excluded
    await prisma.studentQuestionResponse.create({
      data: {
        studentId: other,
        questionId: samples[0],
        questionVersionId: samples[0] + "-v",
        sessionId,
        classId,
        idempotencyKey: prefix + "-other-wrong",
        occurredAt: "2098-12-31",
        submissionStatus: "submitted",
        classification: "independent_wrong",
        assistLevel: "independent",
        outcome: "wrong",
      },
    });
    const twoStudents = await prepareLesson(
      PrepareLessonSchema.parse({
        operation: "prepare_lesson",
        targetSessionId,
        semesterGoal: "期末复习",
        focusTags: ["推导"],
        materialIds: [materialId],
        studentIds: [studentId, other],
        minutes: 50,
        targetCount: 3,
        avoidMasteredTypes: true,
      }),
    );
    expect(twoStudents.proposal.duplicateTypes).not.toContain(samples[1]);
    expect(
      twoStudents.proposal.activities.map((a) => a.question.questionId),
    ).toContain(samples[1]);
    expect(twoStudents.proposal.typeMasteryEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          typeTag: "计算",
          allMastered: false,
        }),
      ]),
    );
    // Regression (b): single student succeeds earlier then regresses later -> NOT excluded
    await prisma.studentQuestionResponse.create({
      data: {
        studentId,
        questionId: samples[0],
        questionVersionId: samples[0] + "-v",
        sessionId,
        classId,
        idempotencyKey: prefix + "-regress",
        occurredAt: "2099-01-01",
        submissionStatus: "submitted",
        classification: "independent_wrong",
        assistLevel: "independent",
        outcome: "wrong",
      },
    });
    const regressed = await prepareLesson(
      PrepareLessonSchema.parse({
        operation: "prepare_lesson",
        targetSessionId,
        semesterGoal: "期末复习",
        focusTags: ["推导"],
        materialIds: [materialId],
        studentIds: [studentId],
        minutes: 50,
        targetCount: 3,
        avoidMasteredTypes: true,
      }),
    );
    expect(regressed.proposal.duplicateTypes).not.toContain(samples[1]);
    expect(
      regressed.proposal.activities.map((a) => a.question.questionId),
    ).toContain(samples[1]);
    expect(regressed.proposal.typeMasteryEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          typeTag: "计算",
          allMastered: false,
          students: [
            expect.objectContaining({
              studentId,
              mastered: false,
              latestClassification: "independent_wrong",
              latestOccurredAt: "2099-01-01",
            }),
          ],
        }),
      ]),
    );
    await expect(
      getLessonContext({
        ...req,
        selectionSnapshotId: snapshotId,
        studentIds: [other],
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      getLessonContext({ ...req, responseId: prefix + "-late" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      getLessonContext({ ...req, responseId, studentIds: [other] }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      getLessonContext({ ...req, materialIds: ["test-missing"] }),
    ).rejects.toMatchObject({ status: 400 });
  } finally {
    if (snapshotId)
      await prisma.reportSelectionSnapshot.deleteMany({
        where: { id: snapshotId },
      });
    await prisma.teachingMemory.deleteMany({ where: { semesterId } });
    await prisma.lessonQuestionShortlistItem.deleteMany({
      where: { questionId },
    });
    await prisma.questionUsageRecord.deleteMany({ where: { questionId } });
    await prisma.studentQuestionResponse.deleteMany({ where: { questionId } });
    await prisma.studentQuestionResponse.deleteMany({
      where: { questionId: { in: samples } },
    });
    await prisma.question.deleteMany({
      where: { id: { in: [questionId, ...samples] } },
    });
    await prisma.sourceMaterial.deleteMany({ where: { id: materialId } });
    await prisma.questionAsset.deleteMany({ where: { id: materialId } });
    await prisma.student.deleteMany({
      where: { id: { in: [studentId, other] } },
    });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.deleteMany({ where: { id: semesterId } });
  }
});
