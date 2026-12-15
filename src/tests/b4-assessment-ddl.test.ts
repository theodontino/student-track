import { experimentalRules } from "@/config/evaluation";
import {
  appendSimulationCandidate,
  inspectSimulationAt,
  previewCandidate,
  registerSimulationRules,
} from "@/services/evaluation/candidates";
import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";

// Fixed synthetic fixtures; the test runner requires an isolated temporary database.
const x = {
  semester: "test-b4-ddl-semester",
  classId: "test-b4-ddl-class",
  session: "test-b4-ddl-session",
  student: "test-b4-ddl-student",
  other: "test-b4-ddl-other",
  event: "test-b4-ddl-event",
  event2: "test-b4-ddl-event2",
  question: "test-b4-ddl-question",
  version: "test-b4-ddl-version",
  response: "test-b4-ddl-response",
  rule: "test-b4-ddl-rule",
  rule2: "test-b4-ddl-rule2",
};

async function fixture() {
  await prisma.semester.create({
    data: { id: x.semester, name: "合成学期", startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  await prisma.class.create({ data: { id: x.classId, code: "test-b4-ddl", semesterId: x.semester } });
  await prisma.classSession.create({
    data: {
      id: x.session,
      classId: x.classId,
      semesterId: x.semester,
      date: "2099-01-01",
      code: "test-b4-ddl-session",
      semesterNumber: 1,
    },
  });
  for (const id of [x.student, x.other])
    await prisma.student.create({ data: { id, studentId: id, name: "张三", gender: "未知" } });
  for (const id of [x.event, x.event2])
    await prisma.event.create({
      data: {
        id,
        studentId: x.student,
        sessionId: x.session,
        type: "课堂表现",
        description: id,
        rawText: "合成事实",
      },
    });
  await prisma.question.create({ data: { id: x.question } });
  await prisma.questionVersion.create({
    data: {
      id: x.version,
      questionId: x.question,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "合成题",
      createdBy: "teacher",
    },
  });
  await prisma.studentQuestionResponse.create({
    data: {
      id: x.response,
      idempotencyKey: "test-b4-ddl-key",
      questionId: x.question,
      questionVersionId: x.version,
      studentId: x.student,
      classId: x.classId,
      sessionId: x.session,
      occurredAt: "2099-01-01",
      submissionStatus: "submitted",
      assistLevel: "unknown",
      outcome: "ungraded",
      classification: "unknown",
    },
  });
  for (const [id, version, hash] of [
    [x.rule, "test-v1", "a"],
    [x.rule2, "test-v2", "b"],
  ])
    await prisma.$executeRaw`INSERT INTO ScoringRuleVersion (id, version, algorithmVersion, configJson, contentHash) SELECT ${id}, ${version}, ${"test-algorithm"}, ${"{}"}, ${hash.repeat(64)} WHERE NOT EXISTS (SELECT 1 FROM ScoringRuleVersion WHERE id = ${id})`;
}

afterEach(async () => {
  await prisma.student.deleteMany({ where: { id: { in: [x.student, x.other] } } });
  await prisma.questionVersion.deleteMany({ where: { id: x.version } });
  await prisma.question.deleteMany({ where: { id: x.question } });
  await prisma.classSession.deleteMany({ where: { id: x.session } });
  await prisma.class.deleteMany({ where: { id: x.classId } });
  await prisma.semester.deleteMany({ where: { id: x.semester } });
});

type Assessment = {
  id: string;
  studentId?: string;
  eventId?: string | null;
  responseId?: string | null;
  episodeKey?: string;
  rulesId?: string;
  revision?: number;
  supersedesId?: string | null;
  previousRevision?: number | null;
  createdAt?: number;
  status?: string;
};
async function insert(a: Assessment) {
  const eventId = a.eventId === undefined ? x.event : a.eventId;
  const responseId = a.responseId ?? null;
  const episodeKey = a.episodeKey ?? (eventId ? `event:${eventId}` : `question_response:${responseId}`);
  return prisma.$executeRaw`INSERT INTO EventAssessment
    (id, studentId, episodeKey, eventId, responseId, sourceHash, sourceVersion, dimension, revision, rulesId, rubricVersion, assessorKind, status, supersedesId, previousRevision, createdAt)
    VALUES (${a.id}, ${a.studentId ?? x.student}, ${episodeKey}, ${eventId}, ${responseId}, ${"c".repeat(64)}, ${"test-source-v1"}, ${"initiative"}, ${a.revision ?? 1}, ${a.rulesId ?? x.rule}, ${"test-rubric-v1"}, ${"simulation"}, ${a.status ?? "pending"}, ${a.supersedesId ?? null}, ${a.previousRevision ?? null}, ${a.createdAt ?? 1000})`;
}
async function effective(id: string, time: number) {
  return prisma.$executeRaw`UPDATE EventAssessment SET status = 'effective', effectiveAt = ${time}, approvalRef = 'test-approval' WHERE id = ${id}`;
}
async function revoke(id: string, time: number) {
  return prisma.$executeRaw`UPDATE EventAssessment SET status = 'revoked', revokedAt = ${time}, closureRef = 'test-close' WHERE id = ${id}`;
}
async function count() {
  const rows = await prisma.$queryRaw<
    { n: bigint }[]
  >`SELECT COUNT(*) AS n FROM EventAssessment WHERE id LIKE 'test-b4-ddl-%'`;
  return Number(rows[0].n);
}

describe("assessment migration constraints", () => {
  it("enables foreign keys and keeps rule versions immutable", async () => {
    await fixture();
    const fk = await prisma.$queryRaw<{ foreign_keys: bigint }[]>`PRAGMA foreign_keys`;
    expect(Number(fk[0].foreign_keys)).toBe(1);
    await expect(
      prisma.$executeRaw`UPDATE ScoringRuleVersion SET configJson = '{}' || ' ' WHERE id = ${x.rule}`,
    ).rejects.toThrow();
    await expect(insert({ id: "test-b4-ddl-missing-rule", rulesId: "test-missing" })).rejects.toThrow();
  });

  it("enforces a single source, matching episode identity, and source ownership", async () => {
    await fixture();
    await expect(insert({ id: "test-b4-ddl-no-source", eventId: null })).rejects.toThrow();
    await expect(insert({ id: "test-b4-ddl-two-sources", responseId: x.response })).rejects.toThrow();
    await expect(insert({ id: "test-b4-ddl-bad-key", episodeKey: `event:${x.event2}` })).rejects.toThrow();
    await expect(insert({ id: "test-b4-ddl-wrong-student", studentId: x.other })).rejects.toThrow();
    await expect(
      insert({ id: "test-b4-ddl-wrong-response-student", studentId: x.other, eventId: null, responseId: x.response }),
    ).rejects.toThrow();
    await insert({ id: "test-b4-ddl-response-valid", eventId: null, responseId: x.response });
  });

  it("rejects missing, skipped, forked, and cross-chain predecessors", async () => {
    await fixture();
    await insert({ id: "test-b4-ddl-root" });
    await expect(insert({ id: "test-b4-ddl-no-prev", revision: 2 })).rejects.toThrow();
    await expect(
      insert({ id: "test-b4-ddl-missing-prev", revision: 2, supersedesId: "test-missing", previousRevision: 1 }),
    ).rejects.toThrow();
    await expect(
      insert({ id: "test-b4-ddl-skip", revision: 3, supersedesId: "test-b4-ddl-root", previousRevision: 1 }),
    ).rejects.toThrow();
    await expect(
      insert({
        id: "test-b4-ddl-cross",
        eventId: x.event2,
        revision: 2,
        supersedesId: "test-b4-ddl-root",
        previousRevision: 1,
      }),
    ).rejects.toThrow();
    await insert({ id: "test-b4-ddl-next", revision: 2, supersedesId: "test-b4-ddl-root", previousRevision: 1 });
    await expect(
      insert({ id: "test-b4-ddl-fork", revision: 2, supersedesId: "test-b4-ddl-root", previousRevision: 1 }),
    ).rejects.toThrow();
  });

  it("enforces state transitions, timestamps, and one effective per chain while allowing other rules", async () => {
    await fixture();
    await expect(insert({ id: "test-b4-ddl-not-pending", status: "effective" })).rejects.toThrow();
    await insert({ id: "test-b4-ddl-first" });
    await insert({ id: "test-b4-ddl-other-rule", rulesId: x.rule2 });
    await expect(
      prisma.$executeRaw`UPDATE EventAssessment SET status = 'effective', effectiveAt = 1000 WHERE id = 'test-b4-ddl-first'`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE EventAssessment SET status = 'rejected', rejectedAt = 999, closureRef = 'test-close' WHERE id = 'test-b4-ddl-first'`,
    ).rejects.toThrow();
    await expect(effective("test-b4-ddl-first", 999)).rejects.toThrow();
    await effective("test-b4-ddl-first", 1000);
    await insert({ id: "test-b4-ddl-second", revision: 2, supersedesId: "test-b4-ddl-first", previousRevision: 1 });
    await effective("test-b4-ddl-other-rule", 1000);
    await expect(effective("test-b4-ddl-second", 1100)).rejects.toThrow();
    await expect(revoke("test-b4-ddl-first", 1000)).rejects.toThrow();
    await revoke("test-b4-ddl-first", 1200);
    await expect(effective("test-b4-ddl-second", 1199)).rejects.toThrow();
    await effective("test-b4-ddl-second", 1200);
    await expect(
      prisma.$executeRaw`UPDATE EventAssessment SET sourceHash = ${"d".repeat(64)} WHERE id = 'test-b4-ddl-second'`,
    ).rejects.toThrow();
  });

  it("deletes entire chains with their event or response, and through student and session cascades", async () => {
    await fixture();
    await insert({ id: "test-b4-ddl-event-1" });
    await insert({
      id: "test-b4-ddl-event-2",
      revision: 2,
      supersedesId: "test-b4-ddl-event-1",
      previousRevision: 1,
    });
    await insert({ id: "test-b4-ddl-response-1", eventId: null, responseId: x.response });
    await insert({
      id: "test-b4-ddl-response-2",
      eventId: null,
      responseId: x.response,
      revision: 2,
      supersedesId: "test-b4-ddl-response-1",
      previousRevision: 1,
    });
    await prisma.event.delete({ where: { id: x.event } });
    expect(await count()).toBe(2);
    await prisma.studentQuestionResponse.delete({ where: { id: x.response } });
    expect(await count()).toBe(0);
    await insert({ id: "test-b4-ddl-session-chain", eventId: x.event2 });
    await prisma.classSession.delete({ where: { id: x.session } });
    expect(await count()).toBe(0);
  });
  it("cascades the whole assessment chain when its student is deleted", async () => {
    await fixture();
    await insert({ id: "test-b4-ddl-student-1" });
    await insert({
      id: "test-b4-ddl-student-2",
      revision: 2,
      supersedesId: "test-b4-ddl-student-1",
      previousRevision: 1,
    });
    await prisma.student.delete({ where: { id: x.student } });
    expect(await count()).toBe(0);
  });
});

describe("isolated assessment candidates", () => {
  const access = { studentIds: [x.student], classIds: [x.classId], semesterId: x.semester };
  async function setup(version: string) {
    const rule = await registerSimulationRules(prisma, { ...experimentalRules, version });
    const key = { source: { kind: "event", id: x.event }, dimension: "initiative", rulesId: rule.id };
    const basis = await previewCandidate(prisma, key, access);
    return { key, input: { ...key, ...basis, signedGrade: 1 } };
  }

  it("accepts one concurrent revision, rejects forged authors, scope and rule drift", async () => {
    await fixture();
    const { input } = await setup("test-race");
    for (const forged of [{ status: "effective" }, { assessorKind: "teacher" }, { episodeKey: "other" }]) {
      await expect(appendSimulationCandidate(prisma, { ...input, ...forged }, access)).rejects.toThrow();
    }
    await expect(appendSimulationCandidate(prisma, input, { ...access, classIds: [] })).rejects.toThrow();
    const attempts = await Promise.allSettled(
      [1, 2].map((signedGrade) => appendSimulationCandidate(prisma, { ...input, signedGrade }, access)),
    );
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.eventAssessment.count({ where: { eventId: x.event } })).toBe(1);
    await expect(appendSimulationCandidate(prisma, input, access)).rejects.toThrow("Stale");
    await expect(
      registerSimulationRules(prisma, { ...experimentalRules, version: "test-race", floor: 0.5 }),
    ).rejects.toThrow("conflict");
  });

  it("selects a single rule and half-open interval, then fails closed even after source text is restored", async () => {
    await fixture();
    const a = await setup("test-window-a");
    const b = await setup("test-window-b");
    const first = await appendSimulationCandidate(prisma, a.input, access);
    const parallel = await appendSimulationCandidate(prisma, { ...b.input, signedGrade: -2 }, access);
    const start = Date.now() + 100;
    await effective(first.id, start);
    await effective(parallel.id, start);
    const second = await appendSimulationCandidate(
      prisma,
      { ...a.input, expectedRevision: 1, signedGrade: 4 },
      access,
    );
    const change = Math.max(Date.now(), start) + 10;
    await revoke(first.id, change);
    await effective(second.id, change);
    const read = (asOf: number, key = a.key) => inspectSimulationAt(prisma, { ...key, asOf }, access);
    expect(await read(start - 1)).toMatchObject({ status: "absent" });
    expect(await read(change - 1)).toMatchObject({ revision: 1, signedGrade: 1 });
    expect(await read(change)).toMatchObject({ revision: 2, signedGrade: 4 });
    expect(await read(change, b.key)).toMatchObject({ revision: 1, signedGrade: -2 });
    await prisma.event.update({ where: { id: x.event }, data: { description: "合成修订" } });
    await expect(appendSimulationCandidate(prisma, { ...a.input, expectedRevision: 2 }, access)).rejects.toThrow(
      "Stale",
    );
    await prisma.event.update({ where: { id: x.event }, data: { description: x.event } });
    expect(await read(change)).toMatchObject({ status: "unavailable" });
    expect(await read(start, b.key)).toMatchObject({ status: "unavailable" });
  });

  it("rejects recycled scope and does not reactivate the old response after restore", async () => {
    await fixture();
    const { key } = await setup("test-recycle");
    const selector = { ...key, source: { kind: "question_response", id: x.response } };
    const basis = await previewCandidate(prisma, selector, access);
    const row = await appendSimulationCandidate(prisma, { ...selector, ...basis, signedGrade: 0 }, access);
    const asOf = Date.now() + 50;
    await effective(row.id, asOf);
    await prisma.class.update({ where: { id: x.classId }, data: { deletedAt: new Date() } });
    await expect(previewCandidate(prisma, selector, access)).rejects.toThrow("Unavailable");
    await prisma.class.update({ where: { id: x.classId }, data: { deletedAt: null } });
    expect(await inspectSimulationAt(prisma, { ...selector, asOf }, access)).toMatchObject({ status: "unavailable" });
  });
});
