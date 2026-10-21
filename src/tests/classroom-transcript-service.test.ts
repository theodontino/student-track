import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { analyzeClassroomTranscript, getTranscriptWorkspace, saveTranscriptEdits, type TranscriptExtractor } from "@/services/classroom-transcript-service";
import { processDraftReview } from "@/services/review-service";
import { buildFeedbackContext } from "@/services/feedback-context-service";
import { evidenceFromClassContext, evidenceFromStudent } from "@/services/feedback-plan/evidence";
import { buildTeachingSummaryContext } from "@/services/teaching-summary-service";
import { readTranscriptFacts, splitTranscript, TRANSCRIPT_MAX_CHARS } from "@/lib/classroom-transcript";
import { GET } from "@/app/api/sessions/[id]/transcript/route";
import { GET as getReviewQueue } from "@/app/api/review/route";
import { deleteClassSession } from "@/services/session-service";
import { updateSessionConfiguration } from "@/services/session-configuration-service";
import { createStudentFeedbackPlan } from "@/services/feedback-plan/student-plan";

const prefix = "test-classroom-transcript";
const semesterId = `${prefix}-semester`;
const classId = `${prefix}-class`;
const studentId = `${prefix}-student`;
const sessionIds: string[] = [];
const sessionCodes: string[] = [];
const rawText = "今天讲解关系式法。\n张三回答了物质的量的关系，老师请他补充单位。\n例题三还没讲完。\n课后完成练习一。";
const extract: TranscriptExtractor = async () => ({
  lessonFacts: [
    { kind: "content", text: "讲解关系式法", quote: "今天讲解关系式法。" },
    { kind: "progress", text: "例题三未完成", quote: "例题三还没讲完。" },
    { kind: "homework", text: "完成练习一", quote: "课后完成练习一。" },
  ],
  studentEvents: [{ kind: "intervention", studentName: "张三", text: "回答物质的量关系后，教师要求补充单位", quote: "张三回答了物质的量的关系，老师请他补充单位。" }],
});
async function makeSession(type: "REGULAR" | "CHECKPOINT" = "REGULAR") {
  const index = sessionIds.length + 1;
  const id = `${prefix}-session-${index}`;
  const code = `20990926${String(index).padStart(2, "0")}`;
  sessionIds.push(id); sessionCodes.push(code);
  return prisma.classSession.create({ data: { id, code, semesterId, classId, type, semesterNumber: index, lessonNumber: type === "REGULAR" ? index : null, date: "2099-09-26" } });
}
beforeAll(async () => {
  await prisma.semester.create({ data: { id: semesterId, name: "合成逐字稿学期", startDate: "2099-01-01", endDate: "2099-12-31" } });
  await prisma.class.create({ data: { id: classId, semesterId, code: "TEST-TRANSCRIPT", name: "合成逐字稿班" } });
  await prisma.student.create({ data: { id: studentId, name: "张三", gender: "未知", studentId: "TEST-TRANSCRIPT-001" } });
  await prisma.studentClassEnrollment.create({ data: { studentId, semesterId, classId } });
});
afterAll(async () => {
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.draftRecord.deleteMany({ where: { sessionCode: { in: sessionCodes } } });
  await prisma.teachingSummaryCache.deleteMany({ where: { scopeKey: { contains: prefix } } });
  await prisma.classSession.deleteMany({ where: { id: { in: sessionIds } } });
  await prisma.student.delete({ where: { id: studentId } });
  await prisma.class.delete({ where: { id: classId } });
  await prisma.semester.delete({ where: { id: semesterId } });
});

describe("classroom transcript independent fact review", () => {
  it("stores full raw draft, confirms only selected facts, leaves scores/attendance/materials unchanged, and freezes clean evidence", async () => {
    const session = await makeSession();
    await prisma.sessionMetric.create({ data: { studentId, sessionId: session.id, date: session.date, scoreA: 0, scoreB: 4, scoreC: null, scoreD: 5, operator: "teacher" } });
    await prisma.attendance.create({ data: { studentId, sessionId: session.id, present: true } });
    const draft = await analyzeClassroomTranscript(session.id, rawText, prisma, extract);
    expect(draft.rawText).toBe(rawText);
    expect(draft.analysis.state).toBe("ready");
    expect(draft.analysis.studentEvents[0].studentId).toBe(studentId);
    expect(await prisma.event.count({ where: { sessionId: session.id } })).toBe(0);
    const pendingSummary = await buildTeachingSummaryContext({ scope: { type: "session", sessionCode: session.code }, includeCommunications: false, forceRefresh: false });
    expect(pendingSummary.facts.pendingItems.find((item) => item.label === "逐字稿待处理")?.href).toContain(`sessionCode=${session.code}&view=intake`);
    expect(pendingSummary.facts.pendingItems.filter((item) => item.type === "pending-drafts").some((item) => item.href === "/review")).toBe(false);
    const queue = await getReviewQueue(new NextRequest(`http://localhost/api/review?semesterId=${semesterId}`));
    expect((await queue.json()).some((item: { id: string }) => item.id === draft.id)).toBe(false);
    const edits = { lessonFacts: draft.analysis.lessonFacts.map((item) => ({ ...item, selected: item.kind !== "progress" })), studentEvents: draft.analysis.studentEvents };
    const saved = await saveTranscriptEdits(session.id, draft.id, edits);
    expect(saved.analysis.lessonFacts[1].selected).toBe(false);
    expect(await processDraftReview({ draftId: draft.id, action: "confirm" })).toMatchObject({ success: true, status: "confirmed" });
    expect(await processDraftReview({ draftId: draft.id, action: "confirm" })).toMatchObject({ success: true });
    expect(await prisma.event.count({ where: { sessionId: session.id } })).toBe(1);
    expect(await prisma.event.findFirst({ where: { sessionId: session.id } })).toMatchObject({ rawText: draft.analysis.studentEvents[0].quote.text, transcriptDraftId: draft.id });
    expect(await prisma.sessionMetric.findFirst({ where: { sessionId: session.id } })).toMatchObject({ scoreA: 0, scoreB: 4, scoreC: null, scoreD: 5 });
    expect(await prisma.attendance.findFirst({ where: { sessionId: session.id } })).toMatchObject({ present: true });
    expect(await prisma.classSession.findUnique({ where: { id: session.id } })).toMatchObject({ commonMaterialSnapshot: null });

    const context = await buildFeedbackContext(prisma, session.code);
    expect(context?.transcriptFacts?.lessonFacts).toHaveLength(2);
    const evidence = evidenceFromStudent({ planType: "event_micro", student: context!.students[0], sourceFingerprint: "test-transcript-evidence", transcriptFacts: context!.transcriptFacts });
    if (evidence.version !== 2) throw new Error("Expected current evidence schema");
    expect(evidence.teachingBackground.join(" ")).toContain("讲解关系式法");
    expect(JSON.stringify(evidence)).not.toContain(rawText);
    const publicEvidence = evidenceFromClassContext({ planType: "class_update", students: context!.students, sessionId: session.id, sourceFingerprint: "test-transcript-class-evidence", transcriptFacts: context!.transcriptFacts });
    if (publicEvidence.version !== 2) throw new Error("Expected current evidence schema");
    expect(publicEvidence.teachingBackground.join(" ")).toContain("完成练习一");
    const teaching = await buildTeachingSummaryContext({ scope: { type: "session", sessionCode: session.code }, includeCommunications: false, forceRefresh: false });
    expect(teaching.facts.sessions[0].transcriptLessonFacts).toHaveLength(2);
    expect(JSON.stringify(teaching.promptPayload)).toContain("教师要求补充单位");
    const response = await GET(new NextRequest(`http://localhost/api/sessions/${session.id}/transcript?draftId=${draft.id}`), { params: Promise.resolve({ id: session.id }) });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).draft.rawText).toBe(rawText);
    await expect(saveTranscriptEdits(session.id, draft.id, edits)).rejects.toThrow("尚未确认");
  });

  it("revisions replace only their own events and preserve old full drafts", async () => {
    const session = await makeSession();
    await prisma.event.createMany({ data: [
      { studentId, sessionId: session.id, type: "课堂表现", description: "教师手工事实", rawText: "手工证据" },
      { studentId, sessionId: session.id, type: "课堂表现", description: "STEP事实", rawText: "STEP证据", stepBridgeSessionId: "test-step-session" },
    ] });
    const first = await analyzeClassroomTranscript(session.id, rawText, prisma, extract);
    await processDraftReview({ draftId: first.id, action: "confirm" });
    const createPlan = (requestKey: string) => createStudentFeedbackPlan({
      requestKey, semesterId, type: "event_micro", outputRequirement: "仅采用已确认课堂事实", generationApproach: "free",
      scopes: [{ classId, sessionId: session.id, studentIds: [studentId] }],
    });
    const plan = await createPlan(`${prefix}-frozen`);
    const frozen = await prisma.feedbackPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { items: true } });
    const beforeSummary = await buildTeachingSummaryContext({ scope: { type: "session", sessionCode: session.code }, includeCommunications: false, forceRefresh: false });
    const second = await analyzeClassroomTranscript(session.id, rawText, prisma, extract);
    const stale = await analyzeClassroomTranscript(session.id, rawText, prisma, extract);
    second.analysis.studentEvents[0].text = "教师确认的修订事实";
    second.analysis.lessonFacts[0].text = "修订后的实际内容";
    await processDraftReview({ draftId: second.id, action: "confirm", edits: second.analysis });
    expect(await prisma.feedbackPlan.findUniqueOrThrow({ where: { id: plan.id }, include: { items: true } })).toEqual(frozen);
    const newPlan = await createPlan(`${prefix}-revised`);
    expect(JSON.stringify(newPlan)).toContain("修订后的实际内容");
    expect(JSON.stringify(frozen)).not.toContain("修订后的实际内容");
    const afterSummary = await buildTeachingSummaryContext({ scope: { type: "session", sessionCode: session.code }, includeCommunications: false, forceRefresh: false });
    expect(afterSummary.sourceFingerprint).not.toBe(beforeSummary.sourceFingerprint);
    expect((await prisma.event.findMany({ where: { sessionId: session.id } })).map((event) => event.description).sort()).toEqual(["STEP事实", "教师手工事实", "教师确认的修订事实"].sort());
    expect((await getTranscriptWorkspace(session.id, first.id)).draft?.rawText).toBe(rawText);
    await expect(processDraftReview({ draftId: stale.id, action: "confirm" })).rejects.toThrow("更新的逐字稿");
    expect(readTranscriptFacts((await prisma.classSession.findUniqueOrThrow({ where: { id: session.id } })).transcriptFactsSnapshot)?.draftId).toBe(second.id);
    expect(await prisma.sessionMetric.count({ where: { sessionId: session.id } })).toBe(0);
    expect(await prisma.attendance.count({ where: { sessionId: session.id } })).toBe(0);
  });

  it("requires unresolved identity to be assigned or ignored without preventing course facts", async () => {
    const session = await makeSession();
    const draft = await analyzeClassroomTranscript(session.id, rawText, prisma, async () => {
      const value = await extract(rawText, []) as { lessonFacts: unknown[]; studentEvents: Array<{ studentName: string }> };
      value.studentEvents[0].studentName = "";
      return value;
    });
    await expect(processDraftReview({ draftId: draft.id, action: "confirm" })).rejects.toThrow("指定当前课次学生");
    draft.analysis.studentEvents[0].selected = false;
    await processDraftReview({ draftId: draft.id, action: "confirm", edits: draft.analysis });
    expect(await prisma.event.count({ where: { sessionId: session.id } })).toBe(0);
    expect(readTranscriptFacts((await prisma.classSession.findUniqueOrThrow({ where: { id: session.id } })).transcriptFactsSnapshot)?.lessonFacts).toHaveLength(3);
  });

  it("keeps raw input on model failure and rejects incomplete/empty/unsupported analyses", async () => {
    const session = await makeSession();
    const failed = await analyzeClassroomTranscript(session.id, rawText, prisma, async () => { throw new Error("private-provider-detail"); });
    expect(failed.analysis.state).toBe("failed");
    expect(failed.rawText).toBe(rawText);
    expect(JSON.stringify(failed.analysis)).not.toContain("private-provider-detail");
    await expect(processDraftReview({ draftId: failed.id, action: "confirm" })).rejects.toThrow("完整分析");
    expect(await processDraftReview({ draftId: failed.id, action: "reject" })).toMatchObject({ status: "rejected" });
    expect((await getTranscriptWorkspace(session.id, failed.id)).draft?.rawText).toBe(rawText);
    const empty = await analyzeClassroomTranscript(session.id, rawText, prisma, async () => ({ lessonFacts: [], studentEvents: [] }));
    await expect(processDraftReview({ draftId: empty.id, action: "confirm" })).rejects.toThrow("没有选中");
    const hallucinated = await analyzeClassroomTranscript(session.id, rawText, prisma, async () => ({ lessonFacts: [{ kind: "content", text: "伪造内容", quote: "不在原文中的引用" }], studentEvents: [] }));
    expect(hallucinated.analysis.state).toBe("failed");
    const longQuote = await analyzeClassroomTranscript(session.id, "合成原文".repeat(150), prisma, async (text) => ({ lessonFacts: [], studentEvents: [{ kind: "observation", studentName: "张三", text: "短摘要", quote: text }] }));
    expect(longQuote.analysis.state).toBe("failed");
    expect(await prisma.event.count({ where: { sessionId: session.id } })).toBe(0);
    const whitespace = `\n  ${rawText}\n\n`;
    const preserved = await analyzeClassroomTranscript(session.id, whitespace, prisma, extract);
    expect(preserved.rawText).toBe(whitespace);
    expect(whitespace.slice(preserved.analysis.lessonFacts[0].quote.start, preserved.analysis.lessonFacts[0].quote.end)).toBe("今天讲解关系式法。");
    const checkpoint = await makeSession("CHECKPOINT");
    await expect(analyzeClassroomTranscript(checkpoint.id, rawText, prisma, extract)).rejects.toThrow("正常班级课次");
    await expect(analyzeClassroomTranscript(session.id, "文".repeat(TRANSCRIPT_MAX_CHARS + 1), prisma, extract)).rejects.toThrow("最多");
    await expect(deleteClassSession({ semesterId, code: session.code })).rejects.toThrow("已有事实");
    await expect(updateSessionConfiguration(session.id, { type: "CHECKPOINT" })).rejects.toThrow("不能改类型");
    expect((await prisma.classSession.findUniqueOrThrow({ where: { id: session.id } })).transcriptFactsSnapshot).toBeNull();
  });

  it("splits a long transcript without dropping characters or a boundary-spanning fact", async () => {
    const raw = "合成逐字稿段落。\n".repeat(3000);
    const chunks = splitTranscript(raw);
    expect(chunks.length).toBeGreaterThan(1);
    let covered = 0;
    for (const chunk of chunks) {
      expect(chunk.start).toBeLessThanOrEqual(covered);
      covered = chunk.start + chunk.text.length;
    }
    expect(covered).toBe(raw.length);
    for (const chunk of chunks) expect(raw.slice(chunk.start, chunk.start + chunk.text.length)).toBe(chunk.text);
    const boundaryFact = "张三回答了物质的量的关系，老师请他补充单位。";
    const singleLine = "文".repeat(11_990) + boundaryFact + "文".repeat(2000);
    expect(splitTranscript(singleLine).some((chunk) => chunk.text.includes(boundaryFact))).toBe(true);
    const session = await makeSession();
    const draft = await analyzeClassroomTranscript(session.id, singleLine, prisma, async (text) => ({
      lessonFacts: [], studentEvents: text.includes(boundaryFact) ? [{ kind: "intervention", studentName: "张三", text: "教师要求补充单位", quote: boundaryFact }] : [],
    }));
    expect(draft.analysis.state).toBe("ready");
    expect(draft.analysis.studentEvents).toHaveLength(1);
    expect(draft.analysis.studentEvents[0].quote.start).toBe(11_990);
  });
});
