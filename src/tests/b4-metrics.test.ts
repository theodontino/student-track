import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { queryMetric, type MetricId } from "@/services/evidence/metrics";

const suffix = randomUUID();
const ids: Record<string, string> = {};

beforeAll(async () => {
  const sem = await prisma.semester.create({
    data: { name: `metric-${suffix}`, startDate: "2020-01-01", endDate: "2020-12-31" },
  });
  const other = await prisma.semester.create({
    data: { name: `metric-other-${suffix}`, startDate: "2021-01-01", endDate: "2021-12-31" },
  });
  ids.sem = sem.id;
  ids.other = other.id;
  for (const [key, semesterId, deletedAt] of [
    ["a", sem.id, null],
    ["b", sem.id, null],
    ["deleted", sem.id, new Date()],
    ["otherClass", other.id, null],
  ] as const) {
    ids[key] = (await prisma.class.create({ data: { semesterId, code: `${key}-${suffix}`, deletedAt } })).id;
  }
  for (const key of ["one", "two", "outside", "removed"]) {
    ids[key] = (await prisma.student.create({ data: { name: key, studentId: `${key}-${suffix}`, gender: "男" } })).id;
  }
  await prisma.studentClassEnrollment.createMany({
    data: [
      { studentId: ids.one, semesterId: ids.sem, classId: ids.a },
      { studentId: ids.two, semesterId: ids.sem, classId: ids.a },
      { studentId: ids.outside, semesterId: ids.sem, classId: ids.b },
      { studentId: ids.removed, semesterId: ids.sem, classId: ids.deleted },
      { studentId: ids.outside, semesterId: ids.other, classId: ids.otherClass },
    ],
  });
  const question = await prisma.question.create({ data: {} });
  ids.question = question.id;
  const version = await prisma.questionVersion.create({
    data: {
      questionId: question.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "合成题",
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: question.id }, data: { currentVersionId: version.id } });
  for (const [key, studentId, classId, outcome, classification] of [
    ["r1", ids.one, ids.a, "correct", "independent_correct"],
    ["r2", ids.two, ids.a, "wrong", "independent_wrong"],
    ["r3", ids.outside, ids.b, "correct", "independent_correct"],
    ["r4", ids.removed, ids.deleted, "correct", "independent_correct"],
    ["r5", ids.outside, ids.otherClass, "correct", "independent_correct"],
  ]) {
    ids[key] = (
      await prisma.studentQuestionResponse.create({
        data: {
          idempotencyKey: `${key}-${suffix}`,
          studentId,
          classId,
          questionId: question.id,
          questionVersionId: version.id,
          occurredAt: "2020-05-01T00:00:00.000Z",
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome,
          classification,
        },
      })
    ).id;
  }
});

afterAll(async () => {
  await prisma.studentQuestionResponse.deleteMany({ where: { questionId: ids.question } });
  await prisma.question.deleteMany({ where: { id: ids.question } });
  await prisma.student.deleteMany({
    where: { id: { in: [ids.one, ids.two, ids.outside, ids.removed].filter(Boolean) } },
  });
  await prisma.class.deleteMany({
    where: { id: { in: [ids.a, ids.b, ids.deleted, ids.otherClass].filter(Boolean) } },
  });
  await prisma.semester.deleteMany({ where: { id: { in: [ids.sem, ids.other].filter(Boolean) } } });
});

describe("metric adapter with synthetic database", () => {
  it("narrows class and student authorization for roster and attempts", async () => {
    const scope = { semesterId: ids.sem, classIds: [ids.a, ids.b, ids.deleted, ids.otherClass] };
    const auth = { classIds: scope.classIds, studentIds: [ids.one, ids.outside, ids.removed] };
    const narrow = { ...auth, classIds: [ids.a, ids.deleted, ids.otherClass] };
    const roster = await queryMetric({ metricId: "active_students", scope }, narrow);
    const attempts = await queryMetric({ metricId: "valid_attempts", scope }, narrow);
    expect(roster.value).toBe(1);
    expect(roster.evidence).toEqual([{ type: "student", id: ids.one }]);
    expect(attempts.value).toBe(1);
    expect(attempts.evidence).toEqual([{ type: "StudentQuestionResponse", id: ids.r1 }]);
    expect(attempts.scope.classIds).toEqual([ids.a]);
  });

  it("applies student authorization to matrix rates and evidence", async () => {
    const result = await queryMetric(
      { metricId: "independent_correct_rate", scope: { semesterId: ids.sem, classIds: [ids.a, ids.b] } },
      { classIds: [ids.a], studentIds: [ids.two] },
    );
    expect(result).toMatchObject({ value: 0, numerator: 0, denominator: 1 });
    expect(result.evidence).toEqual([{ type: "StudentQuestionResponse", id: ids.r2 }]);
  });

  it("does not interpret an empty intersection as unrestricted", async () => {
    const result = await queryMetric(
      { metricId: "valid_attempts", scope: { semesterId: ids.sem, classIds: [ids.a] } },
      { classIds: [ids.b] },
    );
    expect(result.status).toBe("missing");
    expect(result.evidence).toEqual([]);
  });

  it("uses the legacy roster only with history access to every included student", async () => {
    const input = {
      metricId: "observation_coverage" as const,
      scope: { semesterId: ids.sem, classIds: [ids.a], studentIds: [ids.one, ids.two, ids.outside] },
    };
    const auth = { classIds: [ids.a], observationHistoryStudentIds: [ids.one, ids.two] };
    expect(await queryMetric(input, auth)).toMatchObject({ status: "available", numerator: 0, denominator: 2 });
    expect(await queryMetric(input, { ...auth, observationHistoryStudentIds: [ids.one] })).toMatchObject({
      status: "unsupported",
      evidence: [],
    });
  });

  it("refuses observations until their source can be restricted by class", async () => {
    const result = await queryMetric(
      { metricId: "observation_coverage", scope: { semesterId: ids.sem, classIds: [ids.a] } },
      { classIds: [ids.a] },
    );
    expect(result.status).toBe("unsupported");
    expect(result.evidence).toEqual([]);
  });

  it("does not pretend mutable data can be replayed at a historical time", async () => {
    const result = await queryMetric(
      {
        metricId: "active_students",
        scope: { semesterId: ids.sem, classIds: [ids.a] },
        asOf: "2020-01-01T00:00:00Z",
      },
      { classIds: [ids.a] },
    );
    expect(result.status).toBe("unsupported");
  });

  it("excludes ambiguous, invalid, and future times from attempts and refuses unsafe matrix cells", async () => {
    const scope = { semesterId: ids.sem, classIds: [ids.a], studentIds: [ids.one] };
    const auth = { classIds: [ids.a], studentIds: [ids.one] };
    try {
      for (const occurredAt of ["2020-02-30", "2020-05-01T00:00:00", "2999-01-01T00:00:00Z"]) {
        await prisma.studentQuestionResponse.update({ where: { id: ids.r1 }, data: { occurredAt } });
        const attempts = await queryMetric({ metricId: "valid_attempts", scope }, auth);
        expect(attempts.value).toBe(0);
        expect(attempts.evidence).toEqual([]);
        expect(attempts.breakdown?.invalidTime).toBe(1);
        const matrix = await queryMetric({ metricId: "independent_correct_rate", scope }, auth);
        expect(matrix.status).toBe("unsupported");
        expect(matrix.evidence).toEqual([]);
      }
    } finally {
      await prisma.studentQuestionResponse.update({ where: { id: ids.r1 }, data: { occurredAt: "2020-05-01T00:00:00.000Z" } });
    }
  });

  it("rejects inherited object properties as metric IDs", async () => {
    await expect(
      queryMetric(
        { metricId: "toString" as MetricId, scope: { semesterId: ids.sem, classIds: [ids.a] } },
        { classIds: [ids.a] },
      ),
    ).rejects.toThrow("Invalid metric request");
  });
});
