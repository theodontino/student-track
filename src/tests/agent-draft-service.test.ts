import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const marker = "test-agent-draft-review";
let semesterId = "";
let classId = "";
let studentId = "";
let sessionId = "";
let confirmDraftId = "";
let rejectDraftId = "";

beforeAll(async () => {
  semesterId = (await prisma.semester.create({ data: { name: marker, startDate: "2026-01-01", endDate: "2026-12-31" } })).id;
  classId = (await prisma.class.create({ data: { semesterId, code: marker, name: "合成班" } })).id;
  studentId = (await prisma.student.create({ data: {
    name: "张三", studentId: marker, gender: "男",
    enrollments: { create: { semesterId, classId } },
  } })).id;
  sessionId = (await prisma.classSession.create({ data: {
    code: marker, semesterId, classId, date: "2026-08-18", semesterNumber: 1, lessonNumber: 1,
  } })).id;
  const parsedResult = JSON.stringify({ students: [{
    name: "张三", studentId: marker, scores: { A: 4, B: null, C: null },
    events: [], communication: null, present: true,
  }], alert_suggestion: "" });
  confirmDraftId = (await prisma.draftRecord.create({ data: {
    sessionCode: marker, rawText: "张三完成合成练习", parsedResult,
  } })).id;
  rejectDraftId = (await prisma.draftRecord.create({ data: {
    sessionCode: marker, rawText: "张三待拒绝的合成草案", parsedResult,
  } })).id;
});

afterAll(async () => {
  await prisma.systemLog.deleteMany({ where: { targetId: { in: [confirmDraftId, rejectDraftId, studentId] } } });
  await prisma.sessionMetricHistory.deleteMany({ where: { studentId } });
  await prisma.draftRecord.deleteMany({ where: { id: { in: [confirmDraftId, rejectDraftId] } } });
  await prisma.event.deleteMany({ where: { sessionId } });
  await prisma.communication.deleteMany({ where: { sessionId } });
  await prisma.sessionMetric.deleteMany({ where: { sessionId } });
  await prisma.attendance.deleteMany({ where: { sessionId } });
  await prisma.classSession.deleteMany({ where: { id: sessionId } });
  await prisma.studentClassEnrollment.deleteMany({ where: { studentId } });
  await prisma.student.deleteMany({ where: { id: studentId } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent draft review", () => {
  it("lists summaries, requires the reviewed fingerprint, and never reapplies a handled draft", async () => {
    const first = await runAgentOperation({ operation: "list_drafts", semesterId, classId, limit: 1 });
    const firstPage = first.resource as { drafts: Array<{ id: string; rawText?: string }>; nextCursor: string };
    expect(firstPage.drafts).toHaveLength(1);
    expect(firstPage.drafts[0]).not.toHaveProperty("rawText");
    const second = await runAgentOperation({ operation: "list_drafts", semesterId, classId, limit: 1, cursor: firstPage.nextCursor });
    const secondPage = second.resource as { drafts: Array<{ id: string }>; nextCursor: string | null };
    expect(new Set([firstPage.drafts[0].id, secondPage.drafts[0].id])).toEqual(new Set([confirmDraftId, rejectDraftId]));
    expect(secondPage.nextCursor).toBeNull();

    const detail = await runAgentOperation({ operation: "get_draft", draftId: confirmDraftId });
    const reviewed = detail.resource as { rawText: string; fingerprint: string };
    expect(reviewed.rawText).toBe("张三完成合成练习");
    await expect(runAgentOperation({ operation: "review_draft", draftId: confirmDraftId, action: "confirm", expectedFingerprint: "0".repeat(64) }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const confirmed = await runAgentOperation({ operation: "review_draft", draftId: confirmDraftId, action: "confirm", expectedFingerprint: reviewed.fingerprint });
    expect(confirmed).toMatchObject({ resource: { status: "confirmed" } });
    expect(await prisma.sessionMetric.count({ where: { sessionId, studentId } })).toBe(1);
    const repeated = await runAgentOperation({ operation: "review_draft", draftId: confirmDraftId, action: "confirm", expectedFingerprint: reviewed.fingerprint });
    expect(repeated).toMatchObject({ state: "needs_attention", resource: { status: "confirmed" } });
    expect(await prisma.sessionMetric.count({ where: { sessionId, studentId } })).toBe(1);

    const rejectDetail = await runAgentOperation({ operation: "get_draft", draftId: rejectDraftId });
    const rejectFingerprint = (rejectDetail.resource as { fingerprint: string }).fingerprint;
    const rejected = await runAgentOperation({ operation: "review_draft", draftId: rejectDraftId, action: "reject", expectedFingerprint: rejectFingerprint });
    expect(rejected).toMatchObject({ resource: { status: "rejected" } });
    const rejectReplay = await runAgentOperation({ operation: "review_draft", draftId: rejectDraftId, action: "reject", expectedFingerprint: rejectFingerprint });
    expect(rejectReplay).toMatchObject({ state: "needs_attention", resource: { duplicate: true } });

    await prisma.class.update({ where: { id: classId }, data: { deletedAt: new Date() } });
    const hidden = await runAgentOperation({ operation: "list_drafts", semesterId, classId, status: "confirmed" });
    expect(hidden).toMatchObject({ resource: { drafts: [] } });
    await expect(runAgentOperation({ operation: "get_draft", draftId: confirmDraftId }))
      .rejects.toMatchObject({ status: 409, code: "scope_in_recycle_bin" });
    await prisma.class.update({ where: { id: classId }, data: { deletedAt: null } });
  });
});
