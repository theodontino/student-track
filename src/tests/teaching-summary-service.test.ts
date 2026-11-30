import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ completionCreate: vi.fn() }));

vi.mock("@/lib/llm", () => ({
  createLLMClient: () => ({ chat: { completions: { create: mocks.completionCreate } } }),
  getLLMModel: () => "test-teaching-model",
  getLLMCompletionOptions: () => ({ reasoning_effort: "low" }),
}));
import { TEST_FIXTURE } from "../../scripts/test-fixture-data";
import { TeachingSummaryRequestSchema } from "@/lib/contracts/teaching-summary";
import { prisma } from "@/lib/prisma";
import {
  buildTeachingSummaryContext,
  generateTeachingSummary,
  getTeachingSummary,
} from "@/services/teaching-summary-service";
import {
  listTeacherObservations,
  persistObservationCandidates,
  updateTeacherObservationStatus,
} from "@/services/teacher-observation-service";

afterEach(async () => {
  await prisma.feedbackPlan.deleteMany({ where: { id: "test-summary-feedback-plan" } });
  await prisma.teacherObservation.deleteMany();
  await prisma.teachingSummaryCache.deleteMany();
  await prisma.communication.deleteMany({ where: { sourceKey: { startsWith: "test-summary-" } } });
});

beforeEach(() => {
  mocks.completionCreate.mockReset();
});

describe("teaching summary facts", () => {
  it("blocks a recycled class session and excludes it from a date summary", async () => {
    await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: new Date() } });
    try {
      await expect(buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
        scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
        includeCommunications: false,
      }))).rejects.toMatchObject({ code: "scope_in_recycle_bin" });

      const date = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
        scope: { type: "date", semesterId: TEST_FIXTURE.semester.id, date: TEST_FIXTURE.sessions[1].date },
        includeCommunications: false,
      }));
      expect(date.facts.sessions.map((session) => session.classId)).not.toContain(TEST_FIXTURE.class.id);
      expect(date.facts.sessions.map((session) => session.code)).not.toContain(TEST_FIXTURE.sessions[1].code);
    } finally {
      await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: null } });
    }
  });

  it("builds deterministic session and date facts without calling an LLM", async () => {
    await prisma.feedbackPlan.create({
      data: {
        id: "test-summary-feedback-plan",
        type: "event_micro",
        outputRequirement: "测试摘要反馈历史",
        status: "in_review",
        semesterId: TEST_FIXTURE.semester.id,
        classId: TEST_FIXTURE.class.id,
        sessionId: TEST_FIXTURE.sessions[0].id,
        rangeEndSessionId: TEST_FIXTURE.sessions[0].id,
        inputFingerprint: "test-summary-feedback-fingerprint",
      },
    });
    const sessionRequest = TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: true,
    });
    const session = await buildTeachingSummaryContext(sessionRequest);
    expect(session.facts.totals).toMatchObject({
      sessionCount: 1,
      classCount: 1,
      coveredStudentCount: 2,
      metricRecordedCount: 2,
      attendanceRecordedCount: 2,
      eventCount: 1,
      communicationCount: 1,
      missingFeedbackHistoryCount: 0,
    });
    expect(session.facts.sessions[0]).toMatchObject({
      averages: { A: 3, B: 3, C: 3, D: 5 },
      feedbackHistoryFound: true,
    });

    const dateRequest = TeachingSummaryRequestSchema.parse({
      scope: { type: "date", semesterId: TEST_FIXTURE.semester.id, date: TEST_FIXTURE.sessions[1].date },
      includeCommunications: false,
    });
    const date = await getTeachingSummary(dateRequest);
    expect(date.analysis).toBeNull();
    expect(date.cache.status).toBe("miss");
    expect(date.facts.totals).toMatchObject({
      sessionCount: 3,
      pendingDraftCount: 1,
      communicationCount: 0,
      missingFeedbackHistoryCount: 3,
    });
    expect(date.facts.pendingItems.map((item) => item.type)).toEqual(expect.arrayContaining([
      "missing-metrics", "pending-drafts", "feedback-history-missing",
    ]));
  });

  it("keeps checkpoint evidence visible without including it in ordinary facts or cache inputs", async () => {
    const checkpoint = await prisma.classSession.create({
      data: {
        code: "2026070809",
        semesterId: TEST_FIXTURE.semester.id,
        semesterNumber: 99,
        date: TEST_FIXTURE.sessions[1].date,
        classId: TEST_FIXTURE.class.id,
        type: "CHECKPOINT",
        displayLabel: "阶段检查点",
        disabledMetrics: JSON.stringify(["B", "C", "D"]),
        metricDescriptors: JSON.stringify({ A: "阶段测验" }),
      },
    });
    try {
      await prisma.sessionMetric.createMany({
        data: [
          {
            studentId: TEST_FIXTURE.students[0].id,
            sessionId: checkpoint.id,
            date: checkpoint.date,
            scoreA: 0,
            scoreB: 5,
            scoreC: 5,
            scoreD: 5,
            rawScore: 0,
            maxScore: 100,
            assessmentStatus: "RECORDED",
            conversionRuleVersion: "raw-ratio-5.v1",
            operator: "teacher",
          },
          {
            studentId: TEST_FIXTURE.students[1].id,
            sessionId: checkpoint.id,
            date: checkpoint.date,
            scoreA: null,
            scoreB: 5,
            scoreC: 5,
            scoreD: 5,
            assessmentStatus: "NOT_COLLECTED",
            operator: "teacher",
          },
        ],
      });
      await prisma.attendance.create({ data: { studentId: TEST_FIXTURE.students[0].id, sessionId: checkpoint.id, present: false } });

      const request = TeachingSummaryRequestSchema.parse({
        scope: { type: "date", semesterId: TEST_FIXTURE.semester.id, date: checkpoint.date },
        includeCommunications: false,
      });
      const first = await buildTeachingSummaryContext(request);
      const fact = first.facts.sessions.find((session) => session.id === checkpoint.id);
      expect(fact).toMatchObject({
        type: "CHECKPOINT",
        isCheckpoint: true,
        displayLabel: "阶段检查点",
        averages: { A: null, B: null, C: null, D: null },
        metricRecordedCount: 0,
        attendanceRecordedCount: 0,
        presentCount: 0,
        absentCount: 0,
        eventCount: 0,
        communicationCount: 0,
        evidenceMetricRecordedCount: 2,
        evidenceAttendanceRecordedCount: 1,
      });
      expect(fact?.checkpointMetricEvidence).toEqual(expect.arrayContaining([
        expect.objectContaining({
          studentId: TEST_FIXTURE.students[0].id,
          rawScore: 0,
          maxScore: 100,
          assessmentStatus: "RECORDED",
          conversionRuleVersion: "raw-ratio-5.v1",
          derivedScoreA: 0,
          descriptorA: "阶段测验",
        }),
        expect.objectContaining({
          studentId: TEST_FIXTURE.students[1].id,
          rawScore: null,
          maxScore: null,
          assessmentStatus: "NOT_COLLECTED",
          derivedScoreA: null,
          descriptorA: "阶段测验",
        }),
      ]));
      const serializedPrompt = JSON.stringify(first.promptPayload);
      expect(serializedPrompt).toContain('"metrics":null');
      expect(serializedPrompt).toContain('"rawScore":0');
      expect(serializedPrompt).toContain('"derivedScoreA":0');
      expect(serializedPrompt).toContain('"assessmentStatus":"NOT_COLLECTED"');
      expect(serializedPrompt).toContain("不同学校、试卷或换算规则不可直接比较");
      expect(first.facts.pendingItems.some((item) => item.sessionCode === checkpoint.code)).toBe(false);
      expect(first.facts.students.find((student) => student.id === TEST_FIXTURE.students[0].id)).toMatchObject({
        checkpointSessionCodes: [checkpoint.code],
      });

      await prisma.classSession.update({ where: { id: checkpoint.id }, data: { displayLabel: "阶段检查点（更新）" } });
      const second = await buildTeachingSummaryContext(request);
      expect(second.sourceFingerprint).not.toBe(first.sourceFingerprint);
    } finally {
      await prisma.classSession.delete({ where: { id: checkpoint.id } });
    }
  });

  it("requires every enabled classroom dimension and does not alert when all are disabled", async () => {
    const incomplete = await prisma.classSession.create({
      data: {
        code: "2026070811",
        semesterId: TEST_FIXTURE.semester.id,
        semesterNumber: 11,
        date: "2026-07-08",
        classId: TEST_FIXTURE.class.id,
      },
    });
    const disabled = await prisma.classSession.create({
      data: {
        code: "2026070812",
        semesterId: TEST_FIXTURE.semester.id,
        semesterNumber: 12,
        date: "2026-07-08",
        classId: TEST_FIXTURE.class.id,
        disabledMetrics: JSON.stringify(["A", "B", "C"]),
      },
    });
    try {
      await prisma.sessionMetric.createMany({
        data: [
          {
            studentId: TEST_FIXTURE.students[0].id,
            sessionId: incomplete.id,
            date: incomplete.date,
            scoreA: null,
            scoreB: null,
            scoreC: null,
            scoreD: 5,
            operator: "teacher",
          },
          {
            studentId: TEST_FIXTURE.students[1].id,
            sessionId: incomplete.id,
            date: incomplete.date,
            scoreA: 4,
            scoreB: null,
            scoreC: 2,
            scoreD: 5,
            operator: "teacher",
          },
        ],
      });

      const incompleteFacts = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
        scope: { type: "session", sessionCode: incomplete.code },
        includeCommunications: false,
      }));
      expect(incompleteFacts.facts.sessions[0]).toMatchObject({
        metricRecordedCount: 0,
        studentCount: 2,
      });
      expect(incompleteFacts.facts.pendingItems).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "missing-metrics", count: 2, sessionCode: incomplete.code }),
      ]));

      const disabledFacts = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
        scope: { type: "session", sessionCode: disabled.code },
        includeCommunications: false,
      }));
      expect(disabledFacts.facts.sessions[0]).toMatchObject({ metricRecordedCount: 0 });
      expect(disabledFacts.facts.pendingItems).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "missing-metrics", sessionCode: disabled.code }),
      ]));
    } finally {
      await prisma.classSession.deleteMany({ where: { id: { in: [incomplete.id, disabled.id] } } });
    }
  });

  it("excludes inactive roster-only students but preserves inactive historical participants", async () => {
    const inactiveRosterOnlyId = "test-summary-inactive-roster-only";
    await prisma.student.create({
      data: {
        id: inactiveRosterOnlyId,
        name: "非活跃无历史",
        studentId: "TEST-INACTIVE-NO-HISTORY",
        gender: "女",
        enrollments: { create: { semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.class.id, rosterStatus: "INACTIVE", statusEffectiveAt: new Date("2026-06-01T00:00:00.000Z") } },
      },
    });
    await prisma.student.update({
      where: { id: TEST_FIXTURE.students[0].id },
      data: { enrollments: { update: { where: { studentId_semesterId: { studentId: TEST_FIXTURE.students[0].id, semesterId: TEST_FIXTURE.semester.id } }, data: { rosterStatus: "INACTIVE", statusEffectiveAt: new Date("2026-06-01T00:00:00.000Z") } } } },
    });
    try {
      const context = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
        scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
        includeCommunications: true,
      }));
      const names = [...context.references.students.values()].map((student) => student.name);
      expect(names).toContain(TEST_FIXTURE.students[0].name);
      expect(names).not.toContain("非活跃无历史");
    } finally {
      await prisma.student.update({
        where: { id: TEST_FIXTURE.students[0].id },
        data: { enrollments: { update: { where: { studentId_semesterId: { studentId: TEST_FIXTURE.students[0].id, semesterId: TEST_FIXTURE.semester.id } }, data: { rosterStatus: "ACTIVE", statusEffectiveAt: new Date() } } } },
      });
      await prisma.student.delete({ where: { id: inactiveRosterOnlyId } });
    }
  });

  it("uses one structured request, validates references and reuses the cache", async () => {
    const request = TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: true,
    });
    const context = await buildTeachingSummaryContext(request);
    const studentRef = context.references.students.keys().next().value;
    const sessionRef = context.references.sessions.keys().next().value;
    const communicationRef = context.references.communications.keys().next().value;
    expect(studentRef && sessionRef && communicationRef).toBeTruthy();
    mocks.completionCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            overview: "本次课的确定性事实完整。",
            classComparisons: [],
            noteworthyChanges: [{
              title: "课堂表现",
              detail: "该生有明确课堂记录。",
              studentRefs: [studentRef],
              sessionRefs: [sessionRef],
              communicationRefs: [],
            }],
            suggestedActions: [],
            observationCandidates: [{
              studentRef,
              kind: "classroom-alignment",
              topic: "parent-concern",
              title: "课堂与家长关切一致",
              evidenceSummary: "课堂记录与已确认沟通形成呼应。",
              communicationRefs: [communicationRef],
              sessionRefs: [sessionRef],
            }],
          }),
        },
      }],
    });

    const generated = await generateTeachingSummary(request);
    expect(generated.analysis?.overview).toContain("确定性事实");
    expect(generated.observations).toHaveLength(1);
    expect(mocks.completionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.completionCreate).toHaveBeenCalledWith(expect.objectContaining({
      response_format: expect.objectContaining({ type: "json_schema" }),
      reasoning_effort: "low",
    }));
    expect(mocks.completionCreate.mock.calls[0][0]).not.toHaveProperty("temperature");

    const cached = await generateTeachingSummary(request);
    expect(cached.cache.status).toBe("hit");
    expect(mocks.completionCreate).toHaveBeenCalledTimes(1);
  });

  it("falls back when the configured provider rejects strict JSON Schema", async () => {
    const request = TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: false,
      forceRefresh: true,
    });
    mocks.completionCreate
      .mockRejectedValueOnce(Object.assign(new Error("response_format is unsupported"), { status: 400 }))
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: JSON.stringify({
              overview: "已按兼容模式生成解读。",
              classComparisons: [],
              noteworthyChanges: [],
              suggestedActions: [],
              observationCandidates: [],
            }),
          },
        }],
      });

    const generated = await generateTeachingSummary(request);
    expect(generated.analysis?.overview).toContain("兼容模式");
    expect(mocks.completionCreate).toHaveBeenCalledTimes(2);
    expect(mocks.completionCreate.mock.calls[1][0].response_format).toEqual({ type: "json_object" });
  });

  it("corrects one structurally invalid model response before persisting", async () => {
    const request = TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: false,
      forceRefresh: true,
    });
    mocks.completionCreate
      .mockResolvedValueOnce({
        choices: [{ message: { content: JSON.stringify({ observationCandidates: [] }) } }],
      })
      .mockResolvedValueOnce({
        choices: [{ message: { content: JSON.stringify({
          overview: "纠错后结构完整。",
          classComparisons: [],
          noteworthyChanges: [],
          suggestedActions: [],
          observationCandidates: [],
        }) } }],
      });

    const generated = await generateTeachingSummary(request);
    expect(generated.analysis?.overview).toContain("纠错后");
    expect(mocks.completionCreate).toHaveBeenCalledTimes(2);
    expect(mocks.completionCreate.mock.calls[1][0].response_format).toBeUndefined();
  });

  it("rejects an interpretation that cites an unknown short reference", async () => {
    mocks.completionCreate.mockResolvedValue({
      choices: [{
        message: {
          content: JSON.stringify({
            overview: null,
            classComparisons: [{
              title: "无效引用",
              detail: "不得接受模型虚构来源。",
              studentRefs: ["S999"],
              sessionRefs: [],
              communicationRefs: [],
            }],
            noteworthyChanges: [],
            suggestedActions: [],
            observationCandidates: [],
          }),
        },
      }],
    });
    const request = TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: true,
      forceRefresh: true,
    });
    await expect(generateTeachingSummary(request)).rejects.toThrow("llm_reference_invalid");
    await expect(prisma.teachingSummaryCache.count()).resolves.toBe(0);
  });

  it("uses actual communication time and limits model context to confirmed useful records", async () => {
    await prisma.communication.create({
      data: {
        studentId: TEST_FIXTURE.students[0].id,
        sessionId: TEST_FIXTURE.sessions[0].id,
        target: "母亲",
        sourceKey: "test-summary-actual-time",
        summary: "[ST反馈上下文｜实际沟通: 2026-06-30T09:00:00+08:00｜类别: parent-concern｜优先级: high] 家长担心近期复习方法不稳定。",
      },
    });
    const context = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: true,
    }));
    const payload = JSON.stringify(context.promptPayload);
    expect(payload).toContain("2026-06-30");
    expect(payload).toContain("家长担心近期复习方法不稳定");

    const disabled = await buildTeachingSummaryContext(TeachingSummaryRequestSchema.parse({
      scope: { type: "session", sessionCode: TEST_FIXTURE.sessions[0].code },
      includeCommunications: false,
    }));
    expect(JSON.stringify(disabled.promptPayload)).not.toContain("家长担心近期复习方法不稳定");
  });
});

describe("teacher observation persistence", () => {
  it("hides recycled evidence and blocks status changes through a direct observation id", async () => {
    await persistObservationCandidates(prisma, [{
      studentId: TEST_FIXTURE.students[0].id,
      kind: "repeated-parent-concern",
      topic: "recycle-boundary",
      title: "回收范围观察",
      evidenceSummary: "仅用于回收边界测试。",
      communicationIds: ["test-communication-1"],
      relatedSessionId: TEST_FIXTURE.sessions[0].id,
    }], "test-v1");
    const observation = await prisma.teacherObservation.findFirstOrThrow({
      where: { topic: "recycle-boundary" },
    });

    await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: new Date() } });
    try {
      await expect(listTeacherObservations({ observationId: observation.id })).resolves.toEqual([]);
      await expect(listTeacherObservations({ classId: TEST_FIXTURE.class.id })).rejects.toMatchObject({
        code: "scope_in_recycle_bin",
      });
      await expect(updateTeacherObservationStatus(observation.id, "handled")).rejects.toMatchObject({
        code: "scope_in_recycle_bin",
      });
      await expect(prisma.teacherObservation.findUnique({ where: { id: observation.id } }))
        .resolves.toMatchObject({ status: "new" });
    } finally {
      await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: null } });
    }
  });

  it("deduplicates sources, preserves state without new evidence and reopens on new evidence", async () => {
    const first = {
      studentId: TEST_FIXTURE.students[0].id,
      kind: "repeated-parent-concern" as const,
      topic: "parent-concern",
      title: "家长持续关注复习节奏",
      evidenceSummary: "两次沟通均提到复习节奏。",
      communicationIds: ["test-communication-1"],
      relatedSessionId: TEST_FIXTURE.sessions[0].id,
    };
    await persistObservationCandidates(prisma, [first], "test-v1");
    const observation = await prisma.teacherObservation.findFirstOrThrow();
    await updateTeacherObservationStatus(observation.id, "handled");

    await persistObservationCandidates(prisma, [first], "test-v1");
    await expect(prisma.teacherObservation.findUnique({ where: { id: observation.id } }))
      .resolves.toMatchObject({ status: "handled" });

    const communication = await prisma.communication.create({
      data: {
        studentId: TEST_FIXTURE.students[0].id,
        sessionId: TEST_FIXTURE.sessions[1].id,
        target: "母亲",
        sourceKey: "test-summary-new-evidence",
        summary: "再次担心近期复习节奏。",
      },
    });
    await persistObservationCandidates(prisma, [{
      ...first,
      communicationIds: ["test-communication-1", communication.id],
    }], "test-v1");
    await expect(prisma.teacherObservation.findUnique({
      where: { id: observation.id },
      include: { sources: true },
    })).resolves.toMatchObject({ status: "new", sources: [{}, {}] });
    await expect(prisma.systemLog.findFirst({
      where: { action: "teacher_observation.reopened", targetId: observation.id },
    })).resolves.toBeTruthy();
  });
});
