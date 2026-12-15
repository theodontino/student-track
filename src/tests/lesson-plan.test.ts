import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { exportLesson, planLesson } from "@/services/lesson-plan-service";

it("plans two classes, locks and revises slots, exports pinned versions, then confirms only actual uses", async () => {
  const prefix = "test-m3-" + randomUUID();
  const semester = await prisma.semester.create({
    data: { name: prefix, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const semesterId = semester.id;
  const students: string[] = [],
    sessions: string[] = [],
    questions: string[] = [];
  const version = (id: string) => id + "-v";
  const run = async (o: object) =>
    (await runAgentOperation(AgentOperationSchema.parse(o))).resource;
  try {
    for (const i of [1, 2]) {
      const cls = await prisma.class.create({
        data: { semesterId, code: prefix + i, name: "测试班" + i },
      });
      const classId = cls.id;
      const student = await prisma.student.create({
        data: {
          studentId: prefix + i,
          name: i === 1 ? "张三" : "李四",
          gender: "男",
        },
      });
      students.push(student.id);
      await prisma.studentClassEnrollment.create({
        data: {
          semesterId,
          classId,
          studentId: student.id,
          rosterStatus: "ACTIVE",
        },
      });
      const session = await prisma.classSession.create({
        data: {
          semesterId,
          classId,
          code: prefix + i,
          lessonNumber: 1,
          semesterNumber: 1,
          date: "2099-03-01",
        },
      });
      sessions.push(session.id);
    }
    for (const i of [1, 2, 3, 4, 5, 6]) {
      const id = prefix + "-q" + i;
      await prisma.question.create({
        data: {
          id,
          currentVersionId: version(id),
          versions: {
            create: {
              id: version(id),
              versionNumber: 1,
              changeKind: "initial_capture",
              createdBy: "teacher",
              stemText: "合成题" + i,
              answerText: "答案" + i,
              analysisText: "解析" + i,
            },
          },
          annotations: {
            create: [
              {
                source: "teacher",
                dimension: "capability",
                tag: prefix,
                questionVersionId: version(id),
              },
              {
                source: "teacher",
                dimension: "question_type",
                tag: "题型" + (i % 3),
                questionVersionId: version(id),
              },
              {
                source: "teacher",
                dimension: "prerequisite_knowledge",
                tag: "化合价",
                questionVersionId: version(id),
              },
              {
                source: "teacher",
                dimension: "prerequisite_check",
                tag: "checked_with_prerequisites",
                questionVersionId: version(id),
              },
            ],
          },
        },
      });
      questions.push(id);
    }
    const brief = {
      focusTags: [prefix],
      semesterGoal: "独立判断价态",
      coveredPrerequisites: ["化合价"],
      targetCount: 3,
      minutes: 120,
    };
    const request = {
      operation: "plan_lesson",
      targetSessionId: sessions[0],
      action: "save",
      requestKey: "test-first",
      revision: 0,
      brief,
      walkMinutes: 20,
      carryMinutes: 15,
    };
    const plan = async (o: object) =>
      (await run(o)) as Awaited<ReturnType<typeof planLesson>>;
    const preview = (await plan({ ...request, action: "preview" })) as Awaited<
      ReturnType<typeof planLesson>
    > & { previewHash: string };
    await expect(
      plan({ ...request, previewHash: preview.previewHash, carryMinutes: 2 }),
    ).rejects.toMatchObject({ status: 409 });
    const a = await plan(request);
    expect(a.exerciseMinutes).toBe(85);
    expect(a.totalMinutes).toBe(120);
    expect(a.assessments.map((x) => x.number)).toEqual([1, 3]);
    expect((await plan(request)).duplicate).toBe(true);
    await expect(plan({ ...request, walkMinutes: 30 })).rejects.toMatchObject({
      status: 409,
    });
    const bReq = {
      ...request,
      targetSessionId: sessions[1],
      carryMinutes: 0,
      brief: { ...brief, lessonMode: "preview" },
    };
    const [b, bDup] = await Promise.all([plan(bReq), plan(bReq)]);
    expect([b.duplicate, bDup.duplicate].sort()).toEqual([false, true]);
    expect(bDup.revision).toBe(b.revision);
    expect(bDup.lesson).toEqual(b.lesson);
    expect(b.lesson.activities[1].role).toBe("先备搭桥");
    expect(b.exerciseMinutes).toBe(100);
    const other = questions.filter(
      (id) => !a.lesson.activities.some((row) => row.questionId === id),
    );
    const replacement = { questionId: other[0], versionId: version(other[0]) };
    const update = {
      operation: "plan_lesson",
      action: "save",
      revision: 1,
      targetSessionId: sessions[0],
      requestKey: "test-second",
    };
    const b2 = await plan({
      ...update,
      targetSessionId: sessions[1],
      add: [
        {
          ...replacement,
          role: "陌生情境",
          minutes: 12,
          instruction: "独立解题",
        },
      ],
    });
    expect(b2.exerciseMinutes).toBe(100);
    expect(b2.lesson.activities).toHaveLength(4);
    expect(b2.assessments.at(-1)?.number).toBe(4);
    const a2 = await plan({
      ...update,
      edits: [
        { number: 1, lock: "module" },
        { number: 2, lock: "question" },
        { number: 3, replacement },
      ],
    });
    expect(a2.assessments.at(-1)).toMatchObject(replacement);
    const patch = { ...update, requestKey: "test-third", revision: 2 };
    for (const number of [1, 2])
      await expect(
        plan({ ...patch, edits: [{ number, remove: true }] }),
      ).rejects.toMatchObject({ status: 409 });
    await expect(plan({ ...patch, walkMinutes: 120 })).rejects.toMatchObject({
      status: 409,
      details: { choices: expect.any(Array) },
    });
    const a3 = await plan({ ...patch, walkMinutes: 25, minutes: 115 });
    expect(a3.lesson.activities[0]).toEqual(a2.lesson.activities[0]);
    expect(a3.exerciseMinutes).toBe(75);
    expect(
      await plan({
        operation: "plan_lesson",
        targetSessionId: sessions[0],
        action: "read",
        revision: 1,
      }),
    ).toEqual(a);
    await expect(
      run({ operation: "get_checkpoint", jobId: "lesson:" + sessions[0] }),
    ).rejects.toThrow();
    const xml = execFileSync(
      "python3",
      [
        "-c",
        "import io,sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('word/document.xml'))",
      ],
      {
        input: await exportLesson(sessions[0], "teacher", 3),
        encoding: "utf8",
      },
    );
    expect(xml).toContain("答案" + other[0].slice(-1));
    expect(xml).not.toContain(
      "答案" + a.lesson.activities[2].questionId.slice(-1),
    );
    expect(
      await prisma.questionUsageRecord.count({
        where: { sessionId: { in: sessions } },
      }),
    ).toBe(0);
    const items = a3.lesson.activities.map(({ questionId, versionId }, i) =>
      i === 0
        ? { questionId, status: "skipped" }
        : {
            questionId,
            versionId,
            status: "used",
            usageKind: "taught",
            prompt: "none",
          },
    );
    await run({
      operation: "review_lesson",
      action: "confirm",
      teacherConfirmed: true,
      targetSessionId: sessions[0],
      revision: 3,
      items,
      requestKey: "test-actual",
    });
    expect(
      await prisma.questionUsageRecord.count({
        where: { sessionId: sessions[0] },
      }),
    ).toBe(2);
    await expect(
      plan({ ...patch, revision: 3, requestKey: "test-fourth" }),
    ).rejects.toMatchObject({ status: 409 });
  } finally {
    await prisma.agentCheckpoint.deleteMany({
      where: {
        jobId: {
          in: sessions.flatMap((s) => ["lesson:" + s, "lesson-review:" + s]),
        },
      },
    });
    await prisma.questionUsageRecord.deleteMany({
      where: { sessionId: { in: sessions } },
    });
    await prisma.question.deleteMany({ where: { id: { in: questions } } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.delete({ where: { id: semesterId } });
  }
});

it("fails closed with 409 slotConflicts on both plan_lesson save and exportLesson when locked slot pinned-version verification breaks", async () => {
  const prefix = "test-p12-reverify-" + randomUUID();
  const semester = await prisma.semester.create({
    data: { name: prefix, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const semesterId = semester.id;
  const students: string[] = [];
  const sessions: string[] = [];
  const questions: string[] = [];
  const run = async (o: object) =>
    (await runAgentOperation(AgentOperationSchema.parse(o))).resource;
  const plan = async (o: object) =>
    (await run(o)) as Awaited<ReturnType<typeof planLesson>>;
  try {
    const cls = await prisma.class.create({
      data: { semesterId, code: prefix, name: "锁定复核测试班" },
    });
    const student = await prisma.student.create({
      data: { studentId: prefix + "-s1", name: "赵六", gender: "女" },
    });
    students.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: {
        semesterId,
        classId: cls.id,
        studentId: student.id,
        rosterStatus: "ACTIVE",
      },
    });
    const session1 = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-s1",
        lessonNumber: 1,
        semesterNumber: 1,
        date: "2099-05-01",
      },
    });
    const session2 = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-s2",
        lessonNumber: 2,
        semesterNumber: 2,
        date: "2099-05-08",
      },
    });
    sessions.push(session1.id, session2.id);

    // Case 1: checked_none locked slot later receives checked_with_prerequisites + out-of-scope prerequisite "电化学"
    const q1 = prefix + "-q1";
    const q1v1 = q1 + "-v1";
    const tag1 = prefix + "-tag1";
    await prisma.question.create({
      data: {
        id: q1,
        currentVersionId: q1v1,
        versions: {
          create: {
            id: q1v1,
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "锁定复核题1",
            answerText: "答案1",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: tag1,
              questionVersionId: q1v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_none",
              questionVersionId: q1v1,
            },
          ],
        },
      },
    });
    questions.push(q1);

    await plan({
      operation: "plan_lesson",
      targetSessionId: session1.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-c1-init",
      brief: {
        focusTags: [tag1],
        semesterGoal: "同步课锁定复核1",
        coveredPrerequisites: ["化合价"],
        targetCount: 1,
        minutes: 30,
      },
    });
    await plan({
      operation: "plan_lesson",
      targetSessionId: session1.id,
      action: "save",
      revision: 1,
      requestKey: prefix + "-c1-lock",
      edits: [{ number: 1, lock: "module" }],
    });

    await prisma.questionAnnotation.updateMany({
      where: {
        questionId: q1,
        questionVersionId: q1v1,
        dimension: "prerequisite_check",
      },
      data: { isActive: false },
    });
    await prisma.questionAnnotation.createMany({
      data: [
        {
          questionId: q1,
          questionVersionId: q1v1,
          source: "teacher",
          dimension: "prerequisite_check",
          tag: "checked_with_prerequisites",
          isActive: true,
        },
        {
          questionId: q1,
          questionVersionId: q1v1,
          source: "teacher",
          dimension: "prerequisite_knowledge",
          tag: "电化学",
          isActive: true,
        },
      ],
    });

    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: session1.id,
        action: "save",
        revision: 2,
        requestKey: prefix + "-c1-fail",
        walkMinutes: 5,
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q1,
            versionId: q1v1,
            reason: "beyond_covered_prerequisites",
          }),
        ],
      },
    });
    await expect(exportLesson(session1.id, "teacher", 2)).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q1,
            versionId: q1v1,
            reason: "beyond_covered_prerequisites",
          }),
        ],
      },
    });

    // Case 2: locked slot later has its prerequisite_check annotation deactivated
    const q2 = prefix + "-q2";
    const q2v1 = q2 + "-v1";
    const tag2 = prefix + "-tag2";
    await prisma.question.create({
      data: {
        id: q2,
        currentVersionId: q2v1,
        versions: {
          create: {
            id: q2v1,
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "锁定复核题2",
            answerText: "答案2",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: tag2,
              questionVersionId: q2v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_with_prerequisites",
              questionVersionId: q2v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_knowledge",
              tag: "化合价",
              questionVersionId: q2v1,
            },
          ],
        },
      },
    });
    questions.push(q2);

    await plan({
      operation: "plan_lesson",
      targetSessionId: session2.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-c2-init",
      brief: {
        focusTags: [tag2],
        semesterGoal: "同步课锁定复核2",
        coveredPrerequisites: ["化合价"],
        targetCount: 1,
        minutes: 30,
      },
    });
    await plan({
      operation: "plan_lesson",
      targetSessionId: session2.id,
      action: "save",
      revision: 1,
      requestKey: prefix + "-c2-lock",
      edits: [{ number: 1, lock: "question" }],
    });

    await prisma.questionAnnotation.updateMany({
      where: {
        questionId: q2,
        questionVersionId: q2v1,
        dimension: "prerequisite_check",
      },
      data: { isActive: false },
    });

    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: session2.id,
        action: "save",
        revision: 2,
        requestKey: prefix + "-c2-fail",
        walkMinutes: 5,
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q2,
            versionId: q2v1,
            reason: "missing_prerequisite_check",
          }),
        ],
      },
    });
    await expect(exportLesson(session2.id, "student", 2)).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q2,
            versionId: q2v1,
            reason: "missing_prerequisite_check",
          }),
        ],
      },
    });
  } finally {
    await prisma.agentCheckpoint.deleteMany({
      where: {
        jobId: {
          in: sessions.flatMap((s) => ["lesson:" + s, "lesson-review:" + s]),
        },
      },
    });
    await prisma.questionUsageRecord.deleteMany({
      where: { sessionId: { in: sessions } },
    });
    await prisma.question.deleteMany({ where: { id: { in: questions } } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.delete({ where: { id: semesterId } });
  }
});

it("enforces sync prerequisite confirmation, preserves locked slots across question revisions, and recovers origin/entryOptions/backupCandidates", async () => {
  const prefix = "test-p12p2-" + randomUUID();
  const semester = await prisma.semester.create({
    data: { name: prefix, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const semesterId = semester.id;
  const students: string[] = [];
  const sessions: string[] = [];
  const questions: string[] = [];
  let snapshotId: string | undefined;
  const run = async (o: object) =>
    (await runAgentOperation(AgentOperationSchema.parse(o))).resource;
  const plan = async (o: object) =>
    (await run(o)) as Awaited<ReturnType<typeof planLesson>>;
  try {
    const cls = await prisma.class.create({
      data: { semesterId, code: prefix, name: "回归测试班" },
    });
    const student = await prisma.student.create({
      data: { studentId: prefix + "-s1", name: "王五", gender: "男" },
    });
    students.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: {
        semesterId,
        classId: cls.id,
        studentId: student.id,
        rosterStatus: "ACTIVE",
      },
    });
    const priorSession = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-s0",
        lessonNumber: 1,
        semesterNumber: 1,
        date: "2099-04-01",
      },
    });
    const syncSession = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-sync",
        lessonNumber: 2,
        semesterNumber: 2,
        date: "2099-04-08",
      },
    });
    const previewSession = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-preview",
        lessonNumber: 3,
        semesterNumber: 3,
        date: "2099-04-09",
      },
    });
    const checkedNoneSession = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-none",
        lessonNumber: 4,
        semesterNumber: 4,
        date: "2099-04-10",
      },
    });
    sessions.push(
      priorSession.id,
      syncSession.id,
      previewSession.id,
      checkedNoneSession.id,
    );

    const originQ = prefix + "-origin";
    const originTag = "orig-" + randomUUID();
    await prisma.question.create({
      data: {
        id: originQ,
        currentVersionId: originQ + "-v1",
        versions: {
          create: {
            id: originQ + "-v1",
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "来源诊断题",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: originTag,
              questionVersionId: originQ + "-v1",
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_none",
              questionVersionId: originQ + "-v1",
            },
          ],
        },
      },
    });
    questions.push(originQ);
    const originRespId = prefix + "-resp";
    await prisma.studentQuestionResponse.create({
      data: {
        id: originRespId,
        idempotencyKey: originRespId,
        studentId: student.id,
        classId: cls.id,
        sessionId: priorSession.id,
        questionId: originQ,
        questionVersionId: originQ + "-v1",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        classification: "independent_wrong",
        occurredAt: "2099-04-01",
      },
    });
    const { createReportSelectionSnapshot } = await import(
      "@/services/question-matrix-service"
    );
    const snap = await createReportSelectionSnapshot({
      filters: {
        classIds: [cls.id],
        sessionIds: [priorSession.id],
        questionIds: [originQ],
      },
      selectedStudentIds: [student.id],
    });
    snapshotId = snap.selectionId;

    // 4 prerequisite-tagged questions + 1 checked_none question
    for (const i of [1, 2, 3, 4]) {
      const id = prefix + "-q" + i;
      await prisma.question.create({
        data: {
          id,
          currentVersionId: id + "-v1",
          versions: {
            create: {
              id: id + "-v1",
              versionNumber: 1,
              changeKind: "initial_capture",
              createdBy: "teacher",
              stemText: "先备题" + i,
              answerText: "旧版答案" + i,
              analysisText: "旧版解析" + i,
            },
          },
          annotations: {
            create: [
              {
                source: "teacher",
                dimension: "capability",
                tag: prefix,
                questionVersionId: id + "-v1",
              },
              {
                source: "teacher",
                dimension: "prerequisite_check",
                tag: "checked_with_prerequisites",
                questionVersionId: id + "-v1",
              },
              {
                source: "teacher",
                dimension: "prerequisite_knowledge",
                tag: "离子共存",
                questionVersionId: id + "-v1",
              },
            ],
          },
        },
      });
      questions.push(id);
    }
    const noneQ = prefix + "-none-q";
    const noneTag = "nopre-" + randomUUID();
    await prisma.question.create({
      data: {
        id: noneQ,
        currentVersionId: noneQ + "-v1",
        versions: {
          create: {
            id: noneQ + "-v1",
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "无先备题",
            answerText: "无先备答案",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: noneTag,
              questionVersionId: noneQ + "-v1",
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_none",
              questionVersionId: noneQ + "-v1",
            },
          ],
        },
      },
    });
    questions.push(noneQ);

    // Regression (c): prose schoolProgress + prerequisite-tagged question in sync mode
    const unconfirmedPreview = (await plan({
      operation: "plan_lesson",
      targetSessionId: syncSession.id,
      action: "preview",
      brief: {
        focusTags: [prefix],
        semesterGoal: "掌握离子反应",
        schoolProgress: "已学离子共存",
        targetCount: 1,
        minutes: 45,
      },
    })) as Awaited<ReturnType<typeof planLesson>> & {
      deliverable: boolean;
      unconfirmedPrerequisites: string[];
    };
    expect(unconfirmedPreview.deliverable).toBe(false);
    expect(unconfirmedPreview.unconfirmedPrerequisites).toEqual(["离子共存"]);
    expect(unconfirmedPreview.lesson.issues).toContain(
      "prerequisite_scope_unconfirmed",
    );
    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: syncSession.id,
        action: "save",
        revision: 0,
        requestKey: prefix + "-sync-fail",
        brief: {
          focusTags: [prefix],
          semesterGoal: "掌握离子反应",
          schoolProgress: "已学离子共存",
          targetCount: 1,
          minutes: 45,
        },
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: { choices: expect.any(Array) },
    });
    // Also verify exportLesson refuses an unconfirmed sync checkpoint
    await prisma.agentCheckpoint.create({
      data: {
        jobId: "lesson:" + syncSession.id,
        revision: 1,
        requestKey: prefix + "-legacy-unconfirmed",
        snapshot: JSON.stringify({
          lesson: unconfirmedPreview.lesson,
          hash: "legacy",
        }),
      },
    });
    await expect(exportLesson(syncSession.id, "teacher", 1)).rejects.toMatchObject(
      { status: 409 },
    );

    // Preview mode succeeds for single-question bridging and saves/exports
    const previewSaved = await plan({
      operation: "plan_lesson",
      targetSessionId: previewSession.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-preview-save",
      brief: {
        focusTags: [prefix],
        semesterGoal: "预习离子反应",
        lessonMode: "preview",
        targetCount: 1,
        minutes: 45,
      },
    });
    expect(previewSaved.lesson.activities[0].role).toBe("先备搭桥·新知引入");
    await expect(exportLesson(previewSession.id, "student", 1)).resolves.toBeInstanceOf(
      Buffer,
    );

    // checked_none succeeds in sync mode without manual coveredPrerequisites tags
    const checkedNoneSaved = await plan({
      operation: "plan_lesson",
      targetSessionId: checkedNoneSession.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-none-save",
      brief: {
        focusTags: [noneTag],
        semesterGoal: "无先备练习",
        targetCount: 1,
        minutes: 30,
      },
    });
    expect(checkedNoneSaved.saved).toBe(true);
    await expect(
      exportLesson(checkedNoneSession.id, "teacher", 1),
    ).resolves.toBeInstanceOf(Buffer);

    // P2 Regression (b): save + read recovers origin, entryOptions (with alternativeVersionId), and backupCandidates
    const confirmedSyncSession = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-confirmed-sync",
        lessonNumber: 5,
        semesterNumber: 5,
        date: "2099-04-11",
      },
    });
    sessions.push(confirmedSyncSession.id);
    const savedWithOrigin = await plan({
      operation: "plan_lesson",
      targetSessionId: confirmedSyncSession.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-origin-save",
      brief: {
        focusTags: [prefix],
        semesterGoal: "巩固离子反应",
        coveredPrerequisites: ["离子共存"],
        selectionSnapshotId: snapshotId,
        targetCount: 3,
        minutes: 60,
      },
    });
    expect(savedWithOrigin.lesson.origin).toEqual({
      selectionSnapshotId: snapshotId,
      responseId: null,
      sourceResponseIds: [originRespId],
      denominatorMode: "submitted",
    });
    expect(savedWithOrigin.lesson.evidenceIds).toContain(originRespId);
    expect(savedWithOrigin.lesson.entryOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          when: "independent",
          alternativeQuestionId: expect.any(String),
          alternativeVersionId: expect.stringContaining("-v1"),
        }),
      ]),
    );
    expect(savedWithOrigin.lesson.backupCandidates).toHaveLength(1);
    expect(savedWithOrigin.lesson.backupCandidatesSource).toBe(
      "recomputed_from_current_pool",
    );
    expect(savedWithOrigin.lesson.backupCandidates[0]).toMatchObject({
      questionId: expect.any(String),
      versionId: expect.stringContaining("-v1"),
      triggerCondition: expect.any(String),
    });
    const readSaved = await plan({
      operation: "plan_lesson",
      targetSessionId: confirmedSyncSession.id,
      action: "read",
      revision: 1,
    });
    expect(readSaved).toEqual(savedWithOrigin);

    // Lock slot 1 as "module" (leave slot 2 unlocked for contrast)
    const lockedPlan = await plan({
      operation: "plan_lesson",
      targetSessionId: confirmedSyncSession.id,
      action: "save",
      revision: 1,
      requestKey: prefix + "-lock-slot1",
      edits: [{ number: 1, lock: "module" }],
    });

    // P2 Regression (a): revise locked slot 1's question to v2 (with excluded tag on v2 so it's also out of pool!)
    const lockedQId = lockedPlan.lesson.activities[0].questionId;
    const lockedV1Id = lockedPlan.lesson.activities[0].versionId;
    const lockedV2Id = lockedQId + "-v2";
    await prisma.questionVersion.create({
      data: {
        id: lockedV2Id,
        questionId: lockedQId,
        versionNumber: 2,
        changeKind: "content_revision",
        createdBy: "teacher",
        stemText: "修订新版题面",
        answerText: "新版答案",
        analysisText: "新版解析",
      },
    });
    await prisma.question.update({
      where: { id: lockedQId },
      data: { currentVersionId: lockedV2Id },
    });
    const adjusted = await plan({
      operation: "plan_lesson",
      targetSessionId: confirmedSyncSession.id,
      action: "save",
      revision: 2,
      requestKey: prefix + "-adjust-after-revise",
      title: "微调后教案",
      walkMinutes: 10,
    });
    expect(adjusted.lesson.title).toBe("微调后教案");
    expect(adjusted.lesson.walkMinutes).toBe(10);
    expect(adjusted.lesson.activities[0].versionId).toBe(lockedV1Id);
    expect(adjusted.lesson.staleSlots).toEqual([
      {
        number: 1,
        questionId: lockedQId,
        pinnedVersionId: lockedV1Id,
        currentVersionId: lockedV2Id,
        reason: "question_revised",
      },
    ]);
    expect(adjusted.lesson.origin).toEqual(savedWithOrigin.lesson.origin);
    expect(adjusted.lesson.evidenceIds).toContain(originRespId);
    const exportedXml = execFileSync(
      "python3",
      [
        "-c",
        "import io,sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).read('word/document.xml'))",
      ],
      {
        input: await exportLesson(confirmedSyncSession.id, "teacher", 3),
        encoding: "utf8",
      },
    );
    expect(exportedXml).toContain("旧版答案");
    expect(exportedXml).not.toContain("新版答案");

    // Unlocked slot revised to v2 fails conservatively with 409 slotConflicts
    const unlockedQId = adjusted.lesson.activities[1].questionId;
    const unlockedV2Id = unlockedQId + "-v2";
    await prisma.questionVersion.create({
      data: {
        id: unlockedV2Id,
        questionId: unlockedQId,
        versionNumber: 2,
        changeKind: "content_revision",
        createdBy: "teacher",
        stemText: "未锁定新版题面",
      },
    });
    await prisma.question.update({
      where: { id: unlockedQId },
      data: { currentVersionId: unlockedV2Id },
    });
    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: confirmedSyncSession.id,
        action: "save",
        revision: 3,
        requestKey: prefix + "-unlocked-stale-fail",
        title: "应失败",
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 2,
            questionId: unlockedQId,
            reason: "question_revised",
          }),
        ],
      },
    });
  } finally {
    if (snapshotId) {
      await prisma.reportSelectionSnapshot.deleteMany({
        where: { id: snapshotId },
      });
    }
    await prisma.agentCheckpoint.deleteMany({
      where: {
        jobId: {
          in: sessions.flatMap((s) => ["lesson:" + s, "lesson-review:" + s]),
        },
      },
    });
    await prisma.studentQuestionResponse.deleteMany({
      where: { questionId: { in: questions } },
    });
    await prisma.questionUsageRecord.deleteMany({
      where: { sessionId: { in: sessions } },
    });
    await prisma.question.deleteMany({ where: { id: { in: questions } } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.delete({ where: { id: semesterId } });
  }
});

it("fails closed with 409 slotConflicts on both plan_lesson save and exportLesson when locked slot pinned-version verification breaks", async () => {
  const prefix = "test-p12-reverify-" + randomUUID();
  const semester = await prisma.semester.create({
    data: { name: prefix, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const semesterId = semester.id;
  const students: string[] = [];
  const sessions: string[] = [];
  const questions: string[] = [];
  const run = async (o: object) =>
    (await runAgentOperation(AgentOperationSchema.parse(o))).resource;
  const plan = async (o: object) =>
    (await run(o)) as Awaited<ReturnType<typeof planLesson>>;
  try {
    const cls = await prisma.class.create({
      data: { semesterId, code: prefix, name: "锁定复核测试班" },
    });
    const student = await prisma.student.create({
      data: { studentId: prefix + "-s1", name: "赵六", gender: "女" },
    });
    students.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: {
        semesterId,
        classId: cls.id,
        studentId: student.id,
        rosterStatus: "ACTIVE",
      },
    });
    const session1 = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-s1",
        lessonNumber: 1,
        semesterNumber: 1,
        date: "2099-05-01",
      },
    });
    const session2 = await prisma.classSession.create({
      data: {
        semesterId,
        classId: cls.id,
        code: prefix + "-s2",
        lessonNumber: 2,
        semesterNumber: 2,
        date: "2099-05-08",
      },
    });
    sessions.push(session1.id, session2.id);

    // Case 1: checked_none locked slot later receives checked_with_prerequisites + out-of-scope prerequisite "电化学"
    const q1 = prefix + "-q1";
    const q1v1 = q1 + "-v1";
    const tag1 = prefix + "-tag1";
    await prisma.question.create({
      data: {
        id: q1,
        currentVersionId: q1v1,
        versions: {
          create: {
            id: q1v1,
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "锁定复核题1",
            answerText: "答案1",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: tag1,
              questionVersionId: q1v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_none",
              questionVersionId: q1v1,
            },
          ],
        },
      },
    });
    questions.push(q1);

    await plan({
      operation: "plan_lesson",
      targetSessionId: session1.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-c1-init",
      brief: {
        focusTags: [tag1],
        semesterGoal: "同步课锁定复核1",
        coveredPrerequisites: ["化合价"],
        targetCount: 1,
        minutes: 30,
      },
    });
    await plan({
      operation: "plan_lesson",
      targetSessionId: session1.id,
      action: "save",
      revision: 1,
      requestKey: prefix + "-c1-lock",
      edits: [{ number: 1, lock: "module" }],
    });

    await prisma.questionAnnotation.updateMany({
      where: {
        questionId: q1,
        questionVersionId: q1v1,
        dimension: "prerequisite_check",
      },
      data: { isActive: false },
    });
    await prisma.questionAnnotation.createMany({
      data: [
        {
          questionId: q1,
          questionVersionId: q1v1,
          source: "teacher",
          dimension: "prerequisite_check",
          tag: "checked_with_prerequisites",
          isActive: true,
        },
        {
          questionId: q1,
          questionVersionId: q1v1,
          source: "teacher",
          dimension: "prerequisite_knowledge",
          tag: "电化学",
          isActive: true,
        },
      ],
    });

    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: session1.id,
        action: "save",
        revision: 2,
        requestKey: prefix + "-c1-fail",
        walkMinutes: 5,
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q1,
            versionId: q1v1,
            reason: "beyond_covered_prerequisites",
          }),
        ],
      },
    });
    await expect(exportLesson(session1.id, "teacher", 2)).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q1,
            versionId: q1v1,
            reason: "beyond_covered_prerequisites",
          }),
        ],
      },
    });

    // Case 2: locked slot later has its prerequisite_check annotation deactivated
    const q2 = prefix + "-q2";
    const q2v1 = q2 + "-v1";
    const tag2 = prefix + "-tag2";
    await prisma.question.create({
      data: {
        id: q2,
        currentVersionId: q2v1,
        versions: {
          create: {
            id: q2v1,
            versionNumber: 1,
            changeKind: "initial_capture",
            createdBy: "teacher",
            stemText: "锁定复核题2",
            answerText: "答案2",
          },
        },
        annotations: {
          create: [
            {
              source: "teacher",
              dimension: "capability",
              tag: tag2,
              questionVersionId: q2v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_check",
              tag: "checked_with_prerequisites",
              questionVersionId: q2v1,
            },
            {
              source: "teacher",
              dimension: "prerequisite_knowledge",
              tag: "化合价",
              questionVersionId: q2v1,
            },
          ],
        },
      },
    });
    questions.push(q2);

    await plan({
      operation: "plan_lesson",
      targetSessionId: session2.id,
      action: "save",
      revision: 0,
      requestKey: prefix + "-c2-init",
      brief: {
        focusTags: [tag2],
        semesterGoal: "同步课锁定复核2",
        coveredPrerequisites: ["化合价"],
        targetCount: 1,
        minutes: 30,
      },
    });
    await plan({
      operation: "plan_lesson",
      targetSessionId: session2.id,
      action: "save",
      revision: 1,
      requestKey: prefix + "-c2-lock",
      edits: [{ number: 1, lock: "question" }],
    });

    await prisma.questionAnnotation.updateMany({
      where: {
        questionId: q2,
        questionVersionId: q2v1,
        dimension: "prerequisite_check",
      },
      data: { isActive: false },
    });

    await expect(
      plan({
        operation: "plan_lesson",
        targetSessionId: session2.id,
        action: "save",
        revision: 2,
        requestKey: prefix + "-c2-fail",
        walkMinutes: 5,
      }),
    ).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q2,
            versionId: q2v1,
            reason: "missing_prerequisite_check",
          }),
        ],
      },
    });
    await expect(exportLesson(session2.id, "student", 2)).rejects.toMatchObject({
      status: 409,
      details: {
        slotConflicts: [
          expect.objectContaining({
            number: 1,
            questionId: q2,
            versionId: q2v1,
            reason: "missing_prerequisite_check",
          }),
        ],
      },
    });
  } finally {
    await prisma.agentCheckpoint.deleteMany({
      where: {
        jobId: {
          in: sessions.flatMap((s) => ["lesson:" + s, "lesson-review:" + s]),
        },
      },
    });
    await prisma.questionUsageRecord.deleteMany({
      where: { sessionId: { in: sessions } },
    });
    await prisma.question.deleteMany({ where: { id: { in: questions } } });
    await prisma.student.deleteMany({ where: { id: { in: students } } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.delete({ where: { id: semesterId } });
  }
});
