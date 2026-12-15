import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { previewCandidate } from "@/services/evaluation/candidates";
import {
  activateScoringRule,
  approveAssessmentCandidate,
  deleteAssessmentByTeacher,
  queryEffectiveStudentDimensions,
  registerFormalScoringRules,
  rejectAssessmentCandidate,
  revokeEffectiveAssessment,
  submitFormalAssessmentCandidate,
} from "@/services/evaluation/formal-assessment-service";
import { experimentalRules } from "@/config/evaluation";
import { parseReportDefinition } from "@/lib/b4-ui/catalog";
import { replay } from "@/services/evaluation/replay";
import { runRegisteredB4ReportQuery } from "@/services/b4-ui/report-query-registry";

const PREFIX = "b5-fa-";
const SAMPLE_RULES = { ...experimentalRules, version: "b5-formal-v1", policies: {
  ...experimentalRules.policies,
  initiative: { ...experimentalRules.policies.initiative, sourceWeights: { event: 1 },
    typeWeights: { "积极回答": 1 }, verificationWeights: { teacher_confirmed: 1 } },
} };

async function cleanup() {
  await prisma.eventAssessment.deleteMany({ where: { studentId: { startsWith: PREFIX } } });
  await prisma.scoringRuleActivation.deleteMany({ where: { scopeKey: { in: ["global", `${PREFIX}scope`] } } });
  await prisma.event.deleteMany({ where: { id: { startsWith: PREFIX } } });
  await prisma.classSession.deleteMany({ where: { id: { startsWith: PREFIX } } });
  await prisma.studentClassEnrollment.deleteMany({ where: { studentId: { startsWith: PREFIX } } });
  await prisma.student.deleteMany({ where: { id: { startsWith: PREFIX } } });
  await prisma.class.deleteMany({ where: { id: { startsWith: PREFIX } } });
  await prisma.semester.deleteMany({ where: { id: { startsWith: PREFIX } } });
}

afterEach(async () => {
  await cleanup();
});

async function seedScope() {
  const sem = await prisma.semester.create({
    data: {
      id: `${PREFIX}sem`,
      name: "B5 Formal Semester",
      startDate: "2026-09-01",
      endDate: "2027-01-31",
    },
  });
  const cls = await prisma.class.create({
    data: {
      id: `${PREFIX}cls`,
      code: `${PREFIX}CLS`,
      name: "B5 化学试验班",
      semesterId: sem.id,
    },
  });
  const stu = await prisma.student.create({
    data: {
      id: `${PREFIX}stu`,
      studentId: `${PREFIX}S01`,
      name: "林清禾",
      gender: "女",
    },
  });
  await prisma.studentClassEnrollment.create({
    data: { studentId: stu.id, semesterId: sem.id, classId: cls.id },
  });
  const session = await prisma.classSession.create({
    data: {
      id: `${PREFIX}sess`,
      code: `${PREFIX}SESS`,
      date: "2026-10-12",
      type: "REGULAR",
      semesterNumber: 1,
      semesterId: sem.id,
      classId: cls.id,
    },
  });
  const event = await prisma.event.create({
    data: {
      id: `${PREFIX}evt`,
      sessionId: session.id,
      studentId: stu.id,
      type: "积极回答",
      description: "主动推导离子方程式",
      rawText: "主动推导离子方程式",
      createdAt: new Date("2026-10-12T10:00:00.000Z"),
    },
  });
  return { sem, cls, stu, session, event };
}

describe("B5-01 formal six-dimension assessment persistence & POP wiring", () => {
  it("keeps POP dimensions unknown before rule activation, then publishes formal <100 scores and enforces teacher-only delete/approve", async () => {
    const { sem, cls, stu, event } = await seedScope();
    const auth = { classIds: [cls.id], studentIds: [stu.id] };

    const popBefore = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.pop.student_live",
        params: {
          semesterId: sem.id,
          classId: cls.id,
          studentId: stu.id,
          from: "2026-10-01",
          through: "2026-10-31",
        },
      },
      auth,
    );
    if (popBefore.queryId !== "b4.pop.student_live") throw new Error("Unexpected queryId");
    expect(popBefore.popProps.dimensions.every((d) => d.status === "unknown" && d.score === null)).toBe(true);

    const rule = await registerFormalScoringRules(prisma, SAMPLE_RULES);
    await expect(
      activateScoringRule(prisma, {
        rulesId: rule.id,
        actor: { role: "agent", actorId: "agent-1" },
      }),
    ).rejects.toThrow(/仅教师/);

    await activateScoringRule(prisma, {
      rulesId: rule.id,
      actor: { role: "teacher", actorId: "teacher-1" },
    });

    const basis = await previewCandidate(
      prisma,
      { source: { kind: "event", id: event.id }, rulesId: rule.id, dimension: "initiative" },
      { ...auth, semesterId: sem.id },
    );

    const candidate = await submitFormalAssessmentCandidate(
      prisma,
      {
        source: { kind: "event", id: event.id },
        rulesId: rule.id,
        dimension: "initiative",
        expectedRevision: basis.expectedRevision,
        expectedSourceHash: basis.expectedSourceHash,
        signedGrade: 4,
        assessorKind: "agent",
      },
      { ...auth, semesterId: sem.id },
    );
    expect(candidate.status).toBe("pending");

    // Agent cannot self-approve or delete
    await expect(
      approveAssessmentCandidate(prisma, {
        assessmentId: candidate.id,
        approvalRef: "agent-forged",
        actor: { role: "agent", actorId: "agent-1" },
      }),
    ).rejects.toThrow(/仅教师/);

    await expect(
      deleteAssessmentByTeacher(prisma, {
        assessmentId: candidate.id,
        actor: { role: "agent", actorId: "agent-1" },
      }),
    ).rejects.toThrow(/仅教师/);

    // Teacher approves -> published score < 100 appears in POP
    const approved = await approveAssessmentCandidate(prisma, {
      assessmentId: candidate.id,
      approvalRef: "teacher-approve-001",
      actor: { role: "teacher", actorId: "teacher-1" },
    });
    expect(approved.status).toBe("effective");

    const popAfter = await runRegisteredB4ReportQuery(
      {
        queryId: "b4.pop.student_live",
        params: {
          semesterId: sem.id,
          classId: cls.id,
          studentId: stu.id,
          from: "2026-10-01",
          through: "2026-10-31",
        },
      },
      auth,
    );
    if (popAfter.queryId !== "b4.pop.student_live") throw new Error("Unexpected queryId");
    const initiative = popAfter.popProps.dimensions.find((d) => d.key === "initiative");
    const ability = popAfter.popProps.dimensions.find((d) => d.key === "ability");
    expect(["published", "stale"]).toContain(initiative?.status);
    expect(initiative?.score).toBeGreaterThan(0);
    expect(initiative?.score).toBeLessThan(100);
    expect(ability?.status).toBe("unknown");
    expect(ability?.score).toBeNull();
    expect(parseReportDefinition(popAfter.definition).ok).toBe(true);
    const expected = replay({ studentId: stu.id, dimension: "initiative",
      asOf: popAfter.definition.queryRef.asOf, opportunities: null,
      events: [{ key: `event:${event.id}`, studentId: stu.id, time: Date.parse("2026-10-12T23:59:59.999Z"),
        score: 4, sessionId: event.sessionId, source: "event", type: "积极回答", verification: "teacher_confirmed" }] }, SAMPLE_RULES);
    expect(initiative?.score).toBeCloseTo(expected.value!, 10);
    expect(popAfter.popProps.events[0]?.dimensionLabel).toContain("主动性");

    // Revoke and teacher physical delete
    const revoked = await revokeEffectiveAssessment(prisma, {
      assessmentId: approved.id,
      closureRef: "teacher-correction",
      actor: { role: "teacher", actorId: "teacher-1" },
    });
    expect(revoked.status).toBe("revoked");

    const deleted = await deleteAssessmentByTeacher(prisma, {
      assessmentId: approved.id,
      actor: { role: "teacher", actorId: "teacher-1" },
    });
    expect(deleted.deletedId).toBe(approved.id);

    const dimsAfterDelete = await queryEffectiveStudentDimensions(prisma, { studentId: stu.id });
    expect(dimsAfterDelete.activeAssessmentCount).toBe(0);
  });

  it("supports rejecting pending candidates and invalidating when source event drifts", async () => {
    const { sem, cls, stu, event } = await seedScope();
    const auth = { classIds: [cls.id], studentIds: [stu.id] };
    const rule = await registerFormalScoringRules(prisma, SAMPLE_RULES);

    const basis = await previewCandidate(
      prisma,
      { source: { kind: "event", id: event.id }, rulesId: rule.id, dimension: "ability" },
      { ...auth, semesterId: sem.id },
    );
    const c1 = await submitFormalAssessmentCandidate(
      prisma,
      {
        source: { kind: "event", id: event.id },
        rulesId: rule.id,
        dimension: "ability",
        expectedRevision: basis.expectedRevision,
        expectedSourceHash: basis.expectedSourceHash,
        signedGrade: 3,
      },
      { ...auth, semesterId: sem.id },
    );
    const rej = await rejectAssessmentCandidate(prisma, {
      assessmentId: c1.id,
      closureRef: "evidence-insufficient",
      actor: { role: "teacher", actorId: "teacher-1" },
    });
    expect(rej.status).toBe("rejected");

    // Submit rev 2, then mutate source event -> trigger marks invalidated=true -> approve blocked
    const basis2 = await previewCandidate(
      prisma,
      { source: { kind: "event", id: event.id }, rulesId: rule.id, dimension: "ability" },
      { ...auth, semesterId: sem.id },
    );
    const c2 = await submitFormalAssessmentCandidate(
      prisma,
      {
        source: { kind: "event", id: event.id },
        rulesId: rule.id,
        dimension: "ability",
        expectedRevision: basis2.expectedRevision,
        expectedSourceHash: basis2.expectedSourceHash,
        signedGrade: 4,
      },
      { ...auth, semesterId: sem.id },
    );
    await prisma.event.update({
      where: { id: event.id },
      data: { description: "被修改后的事件描述" },
    });
    await expect(
      approveAssessmentCandidate(prisma, {
        assessmentId: c2.id,
        approvalRef: "teacher-approve-drift",
        actor: { role: "teacher", actorId: "teacher-1" },
      }),
    ).rejects.toThrow(/漂移失效/);
  });
});
