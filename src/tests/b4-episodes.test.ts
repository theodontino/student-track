import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { queryEvidenceEpisodes } from "@/services/evidence/episodes";

const ids = {
  semester: "b4-e-semester",
  a: "b4-e-class-a",
  b: "b4-e-class-b",
  student: "b4-e-student",
  s1: "b4-e-session-a",
  s2: "b4-e-session-b",
  question: "b4-e-question",
  version: "b4-e-version",
  recording: "b4-e-recording",
};

async function fixture() {
  await prisma.semester.create({
    data: { id: ids.semester, name: "合成学期", startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  for (const [id, code] of [
    [ids.a, "A"],
    [ids.b, "B"],
  ])
    await prisma.class.create({ data: { id, code, semesterId: ids.semester } });
  await prisma.student.create({
    data: { id: ids.student, studentId: "b4-synthetic", name: "合成学生", gender: "未知" },
  });
  for (const [id, classId, date, code, semesterNumber] of [
    [ids.s1, ids.a, "2099-01-01", "b4-session-a", 1],
    [ids.s2, ids.b, "2099-02-01", "b4-session-b", 2],
  ] as const)
    await prisma.classSession.create({ data: { id, classId, date, code, semesterNumber, semesterId: ids.semester } });
  await prisma.question.create({ data: { id: ids.question } });
  await prisma.questionVersion.create({
    data: {
      id: ids.version,
      questionId: ids.question,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "合成题",
      createdBy: "teacher",
    },
  });
  await prisma.sessionRecording.create({
    data: {
      id: ids.recording,
      sessionId: ids.s1,
      transferId: "b4-transfer",
      revision: 1,
      totalSegments: 1,
      receivedSegments: 1,
      status: "ready",
      segments: {
        create: {
          segmentIndex: 0,
          startedOffsetMs: 100,
          durationMs: 50,
          mimeType: "audio/mp4",
          sha256: "a".repeat(64),
          sizeBytes: 1,
          relativeLocator: "example/segment.m4a",
        },
      },
    },
  });
  await prisma.event.create({
    data: {
      id: "b4-e-event",
      studentId: ids.student,
      sessionId: ids.s1,
      type: "课堂表现",
      description: "合成事实",
      rawText: "合成事实",
      recordingId: ids.recording,
      audioOffsetMs: 123,
    },
  });
  await prisma.event.create({
    data: {
      id: "b4-e-event-b",
      studentId: ids.student,
      sessionId: ids.s2,
      type: "课堂表现",
      description: "合成事实",
      rawText: "合成事实",
    },
  });
  for (const [id, submissionStatus] of [
    ["submitted", "submitted"],
    ["missing", "missing"],
    ["not-assigned", "not_assigned"],
  ])
    await prisma.studentQuestionResponse.create({
      data: {
        id: `b4-${id}`,
        idempotencyKey: `b4-key-${id}`,
        questionId: ids.question,
        questionVersionId: ids.version,
        studentId: ids.student,
        classId: ids.a,
        sessionId: ids.s1,
        occurredAt: "2099-01-01",
        submissionStatus,
        assistLevel: "unknown",
        outcome: "ungraded",
        classification: "unknown",
      },
    });
  await prisma.attendance.create({
    data: { id: "b4-attendance", studentId: ids.student, sessionId: ids.s1, present: false },
  });
}

afterEach(async () => {
  await prisma.student.deleteMany({ where: { id: ids.student } });
  await prisma.questionVersion.deleteMany({ where: { id: ids.version } });
  await prisma.question.deleteMany({ where: { id: ids.question } });
  await prisma.classSession.deleteMany({ where: { id: { in: [ids.s1, ids.s2] } } });
  await prisma.class.deleteMany({ where: { id: { in: [ids.a, ids.b] } } });
  await prisma.semester.deleteMany({ where: { id: ids.semester } });
});

describe("read-only evidence projection", () => {
  it("keeps linked evidence in one episode, preserves missing states and narrows historical class access", async () => {
    await fixture();
    const authorization = { studentIds: [ids.student], classIds: [ids.a, ids.b] };
    const scope = {
      semesterId: ids.semester,
      studentIds: [ids.student],
      classIds: [ids.a, ids.b],
      from: "2099-01-01",
      through: "2099-12-31",
      asOf: new Date("2100-01-01T00:00:00Z"),
    };
    const result = await queryEvidenceEpisodes(scope, authorization);
    expect(result).toMatchObject({ status: "partial", replayEligible: false });
    expect(result.episodes).toHaveLength(3);
    expect(result.episodes.find((e) => e.canonicalKey === "event:b4-e-event")?.evidence).toEqual([
      { type: "event", id: "b4-e-event" },
      { type: "recording", id: ids.recording, offsetMs: 123, segmentIndex: 0, sha256: "a".repeat(64) },
    ]);
    expect(result.opportunities.map((o) => o.outcome).sort()).toEqual([
      "absent",
      "missing",
      "not_assigned",
      "submitted",
    ]);
    expect(result.opportunities.every((o) => o.observation === "unknown")).toBe(true);
    await prisma.attendance.update({ where: { id: "b4-attendance" }, data: { present: true } });
    await prisma.event.update({ where: { id: "b4-e-event" }, data: { description: "修订后的事实" } });
    const revised = await queryEvidenceEpisodes(scope, authorization);
    expect(revised).toMatchObject({ status: "partial", replayEligible: false });
    expect(revised.opportunities.find((o) => o.sourceId === "b4-attendance")?.outcome).toBe("unknown");
    expect(revised.episodes.find((e) => e.canonicalKey === "event:b4-e-event")?.description).toBe("修订后的事实");
    const narrowed = await queryEvidenceEpisodes(scope, { ...authorization, classIds: [ids.b] });
    expect(narrowed.episodes.map((e) => e.canonicalKey)).toEqual(["event:b4-e-event-b"]);
    expect(narrowed.opportunities).toEqual([]);
    const early = await queryEvidenceEpisodes({ ...scope, through: "2099-01-31" }, authorization);
    expect(early.episodes).toHaveLength(2);
    await prisma.event.update({ where: { id: "b4-e-event" }, data: { audioOffsetMs: 150 } });
    const outside = await queryEvidenceEpisodes(scope, authorization);
    expect(outside.episodes.flatMap((e) => e.evidence).some((ref) => ref.type === "recording")).toBe(false);
    await prisma.event.delete({ where: { id: "b4-e-event" } });
    const deleted = await queryEvidenceEpisodes(scope, authorization);
    expect(deleted).toMatchObject({ status: "partial", replayEligible: false });
    expect(deleted.episodes.map((e) => e.canonicalKey)).not.toContain(
      "event:b4-e-event",
    );
    expect(await prisma.studentQuestionResponse.count({ where: { studentId: ids.student } })).toBe(3);
  });
  it("uses exact instants on the as-of day and rejects ambiguous dates and inconsistent class lineage", async () => {
    await fixture();
    const responses = [
      ["before", "2099-01-02T10:00:00Z", ids.s1],
      ["after", "2099-01-02T13:00:00Z", ids.s1],
      ["day-only", "2099-01-02", ids.s1],
      ["unzoned", "2099-01-02T10:00:00", ids.s1],
      ["wrong-class", "2099-01-02T10:00:00Z", ids.s2],
    ];
    for (const [id, occurredAt, sessionId] of responses)
      await prisma.studentQuestionResponse.create({
        data: {
          id: `b4-time-${id}`,
          idempotencyKey: `b4-time-key-${id}`,
          questionId: ids.question,
          questionVersionId: ids.version,
          studentId: ids.student,
          classId: ids.a,
          sessionId,
          occurredAt,
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "correct",
          classification: "independent_correct",
        },
      });
    const scope = {
      semesterId: ids.semester,
      studentIds: [ids.student],
      classIds: [ids.a, ids.b],
      from: "2099-01-02",
      through: "2099-01-02",
      asOf: new Date("2099-01-02T12:00:00Z"),
    };
    const result = await queryEvidenceEpisodes(scope, { studentIds: [ids.student], classIds: [ids.a, ids.b] });
    expect(result.episodes.map((episode) => episode.canonicalKey)).toEqual(["question_response:b4-time-key-before"]);
    expect(result.crossSourceMatching).toBe("not_evaluated");
    expect((await queryEvidenceEpisodes(scope, { studentIds: [], classIds: [ids.a, ids.b] })).episodes).toEqual([]);
  });

  it("adds a unique committed STEP transfer but does not guess when matches conflict", async () => {
    await fixture();
    await prisma.event.update({
      where: { id: "b4-e-event" },
      data: { stepBridgeSessionId: "b4-step-session", stepBridgeRevision: 1 },
    });
    const transfer = {
      direction: "from_step",
      sessionId: ids.s1,
      stepSessionId: "b4-step-session",
      revision: 1,
      status: "committed",
      committedAt: new Date("2025-01-01T00:00:00Z"),
    };
    await prisma.stepBridgeTransfer.create({
      data: { ...transfer, id: "b4-step-transfer-1", transferId: "b4-step-1" },
    });
    const scope = {
      semesterId: ids.semester,
      studentIds: [ids.student],
      classIds: [ids.a],
      from: "2099-01-01",
      through: "2099-01-31",
      asOf: new Date("2100-01-01T00:00:00Z"),
    };
    const auth = { studentIds: [ids.student], classIds: [ids.a] };
    const evidence = async () =>
      (await queryEvidenceEpisodes(scope, auth)).episodes.find((event) => event.canonicalKey === "event:b4-e-event")!
        .evidence;
    expect(await evidence()).toContainEqual({ type: "step_transfer", id: "b4-step-transfer-1", revision: 1 });
    await prisma.stepBridgeTransfer.create({
      data: { ...transfer, id: "b4-step-transfer-2", transferId: "b4-step-2" },
    });
    expect((await evidence()).some((ref) => ref.type === "step_transfer")).toBe(false);
  });
});
