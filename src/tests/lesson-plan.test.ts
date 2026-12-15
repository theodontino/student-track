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
