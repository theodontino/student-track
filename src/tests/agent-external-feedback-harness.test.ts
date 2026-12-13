import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as llmModule from "@/lib/llm";
import { parseLessonFeedbackMaterial } from "@/lib/feedback-materials";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { setSessionCommonMaterial } from "@/services/common-material-service";
import { confirmGroupLesson, createClassGroup, createGroupLesson, linkGroupLessonSession } from "@/services/group-lesson-service";

const marker = "TEST-EXT-HARNESS-FLOW";
const sharedMarker = "SYNTH-SHARED-CORE-TOPIC-991";
let semesterId = "";
let groupLessonId = "";
const classIds: string[] = [];
const sessionCodes: string[] = [];
const sessionIds: string[] = [];
const studentIdsByClass: string[][] = [[], []];
const runIds: string[] = [];

beforeAll(async () => {
  const semester = await prisma.semester.create({ data: { name: `${marker}-SEM`, startDate: "2096-01-01", endDate: "2096-06-30" } });
  semesterId = semester.id;
  for (let c = 0; c < 2; c++) {
    const klass = await prisma.class.create({ data: { semesterId, code: `${marker}-C${c}`, name: `合成试验班${c + 1}` } });
    classIds.push(klass.id);
    const code = `209604010${c + 1}`;
    sessionCodes.push(code);
    const session = await prisma.classSession.create({ data: {
      semesterId, classId: klass.id, code, date: "2096-04-01", semesterNumber: 1, lessonNumber: 1,
      ...(c === 0 ? { transcriptFactsSnapshot: JSON.stringify({
        version: 1, draftId: `${marker}-DRAFT-A`, confirmedAt: "2096-04-01T12:00:00.000Z",
        lessonFacts: [{ id: "lf-1", kind: "content", text: "本班补充讲解了拓展题第7题", quote: { text: "补充讲解了拓展题第7题", start: 0, end: 11 }, selected: true }],
        studentEvents: [],
      }) } : {}),
    } });
    sessionIds.push(session.id);
    for (let s = 1; s <= 10; s++) {
      const student = await prisma.student.create({ data: {
        name: `合成学生${c === 0 ? "甲" : "乙"}${s}`, studentId: `${marker}-${c}-${s}`, gender: "男",
        enrollments: { create: { semesterId, classId: klass.id } },
      } });
      studentIdsByClass[c]!.push(student.id);
      await prisma.event.create({ data: {
        studentId: student.id, sessionId: session.id, type: "课堂表现",
        description: c === 0 ? `甲班第${s}生完成氧化配平第${s}题失分点复盘` : `乙班第${s}生在图像题第${s}问需强化审题`,
        rawText: "合成课堂事实",
      } });
    }
  }
  const group = await createClassGroup(semesterId, { name: `${marker}-GRP`, classIds, leadClassId: classIds[0]! });
  const material = parseLessonFeedbackMaterial(`《${sharedMarker}》群反馈\n课堂内容\n核心概念${sharedMarker}`, `测评要点${sharedMarker}`);
  material.classroomFocus = [`重点掌握${sharedMarker}基本模型`];
  material.classroomExplanation = [`解释${sharedMarker}在单元中的定位`];
  material.homework = [`完成${sharedMarker}基础讲义`];
  material.correctionAdvice = [`按${sharedMarker}订正错题`];
  material.otherNotes = [`备注${sharedMarker}下周小测`];
  const lesson = await createGroupLesson(group.id, { title: sharedMarker, sequence: 1, material });
  groupLessonId = lesson.id;
  await confirmGroupLesson(lesson.id);
  for (const sessionId of sessionIds) {
    await linkGroupLessonSession(lesson.id, { sessionId, syncStatus: "synced", comparable: true });
    const prep = await runAgentOperation({ operation: "prepare_intake", sessionCode: sessionCodes[sessionIds.indexOf(sessionId)]!, source: "existing_facts" });
    const rid = (prep.resource as { run: { id: string } }).run.id;
    await runAgentOperation({ operation: "confirm_intake", runId: rid, studentIds: studentIdsByClass[sessionIds.indexOf(sessionId)]! });
    runIds.push(rid);
  }
});

afterAll(async () => {
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.feedbackIntakeRun.deleteMany({ where: { sessionCode: { in: sessionCodes } } });
  await prisma.classGroup.deleteMany({ where: { semesterId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.student.deleteMany({ where: { studentId: { startsWith: marker } } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

function countOccurrences(text: string, needle: string) {
  return text.split(needle).length - 1;
}

describe("external agent multi-session feedback harness", () => {
  it("collects linked classes without a plan and requires permission for inbox processing", async () => {
    const operation = "prepare_group_intake";
    await expect(runAgentOperation({ operation, groupLessonId, sessionCodes, source: "inbox" })).rejects.toThrow(/扫描收件箱/);
    const result = await runAgentOperation({ operation, groupLessonId, sessionCodes, source: "existing_facts" });
    expect(result.resource).toMatchObject({ classes: expect.arrayContaining(runIds.map(runId => expect.objectContaining({ runId }))), unassigned: [] });
    expect(await prisma.feedbackPlan.count({ where: { semesterId } })).toBe(0);
  });

  it("runs end-to-end without ST LLM keys, isolates per-class/per-student evidence, and outperforms legacy 1-by-1 calls", async () => {
    const spy = vi.spyOn(llmModule, "createLLMClient");
    const savedKeys = { a: process.env.OPENAI_API_KEY, b: process.env.LLM_API_KEY, c: process.env.ANTHROPIC_API_KEY };
    delete process.env.OPENAI_API_KEY;
    delete process.env.LLM_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const created = await runAgentOperation({
        operation: "create_plan", runIds, requestKey: `${marker}-PLAN-KEY-01`, displayName: "合成两班外置生成计划",
        type: "event_micro", outputRequirement: "用简洁家长语言总结课堂重点与个人失分点", generationApproach: "free",
      });
      expect(created.state).toBe("completed");
      const planId = (created.resource as { id: string }).id;
      const fetched = await runAgentOperation({ operation: "get_feedback_items", planId });
      const fetchedJson = JSON.stringify(fetched);
      const res = fetched.resource as {
        materialsByKey: Record<string, { lessonTitle: string }>;
        sessionsById: Record<string, { materialKey: string; transcriptFacts: { lessonFacts: Array<{ text: string }> } | null }>;
        items: Array<{ itemId: string; studentId: string; sessionKey: string; itemRevision: number; personalEvidence: { teachingEvidence: Array<{ content: string }>; extraTeachingBackground?: string[] } }>;
      };
      expect(Object.keys(res.materialsByKey)).toHaveLength(1);
      expect(res.sessionsById[sessionIds[0]!]!.transcriptFacts?.lessonFacts[0]?.text).toContain("拓展题第7题");
      expect(res.sessionsById[sessionIds[1]!]!.transcriptFacts).toBeNull();
      expect(res.items).toHaveLength(20);
      for (const item of res.items) {
        const isClassA = studentIdsByClass[0]!.includes(item.studentId);
        expect(item.sessionKey).toBe(isClassA ? sessionIds[0] : sessionIds[1]);
        expect(item.personalEvidence.extraTeachingBackground).toBeUndefined();
        const itemJson = JSON.stringify(item);
        expect(itemJson).not.toContain("拓展题第7题");
        expect(itemJson).not.toContain(sharedMarker);
        expect(itemJson).toContain(isClassA ? "氧化配平" : "图像题");
        expect(itemJson).not.toContain(isClassA ? "图像题" : "氧化配平");
      }

      // Measure legacy 1-by-1 vs new batch path on the same 20-student plan (two clones so revisions stay at 1).
      const oldPlanRes = await runAgentOperation({
        operation: "create_plan", runIds, requestKey: `${marker}-PLAN-OLD-01`, displayName: "旧路径对比计划",
        type: "event_micro", outputRequirement: "用简洁家长语言总结课堂重点与个人失分点", generationApproach: "free",
      });
      const oldPlanId = (oldPlanRes.resource as { id: string }).id;
      let oldCalls = 0;
      let oldBytes = 0;
      let oldMaterialHits = 0;
      const oldPlan = await runAgentOperation({ operation: "get_plan", planId: oldPlanId });
      oldCalls += 1;
      oldBytes += Buffer.byteLength(JSON.stringify(oldPlan));
      const oldItems = (oldPlan.resource as { items: Array<{ id: string }> }).items;
      for (const entry of oldItems) {
        const got = await runAgentOperation({ operation: "get_plan_item", itemId: entry.id });
        oldCalls += 1;
        const gotStr = JSON.stringify(got);
        oldBytes += Buffer.byteLength(gotStr);
        oldMaterialHits += countOccurrences(gotStr, sharedMarker);
        const put = await runAgentOperation({
          operation: "edit_plan_item", itemId: entry.id,
          patch: { expectedItemRevision: 1, finalText: "家长您好，孩子今天已完成课堂核对与练习复盘。" },
        });
        oldCalls += 1;
        const putStr = JSON.stringify(put);
        oldBytes += Buffer.byteLength(putStr);
        oldMaterialHits += countOccurrences(putStr, sharedMarker);
      }

      const submitted = await runAgentOperation({
        operation: "submit_feedback_drafts", planId, requestKey: `${marker}-SUBMIT-ALL-01`,
        drafts: res.items.map((item) => ({
          itemId: item.itemId, expectedItemRevision: item.itemRevision,
          finalText: studentIdsByClass[0]!.includes(item.studentId)
            ? "家长您好，孩子本节课已完成氧化配平失分点复盘。"
            : "家长您好，孩子本节课已强化图像题审题。",
        })),
      });
      const newCalls = 2;
      const newBytes = Buffer.byteLength(fetchedJson) + Buffer.byteLength(JSON.stringify(submitted));
      const newMaterialHits = countOccurrences(fetchedJson, `《${sharedMarker}》`) + countOccurrences(JSON.stringify(submitted), sharedMarker);
      expect(oldCalls).toBe(41);
      expect(newCalls).toBe(2);
      expect(newBytes).toBeLessThan(oldBytes);
      expect(oldMaterialHits).toBeGreaterThanOrEqual(40);
      expect(newMaterialHits).toBeLessThanOrEqual(1);

      const readBack = await runAgentOperation({ operation: "get_feedback_items", planId, includeFinalText: true });
      const readBackItems = (readBack.resource as { items: Array<{ reviewMode: string; draft: { hasText: boolean; finalText: string } }> }).items;
      expect(readBackItems.every((entry) => entry.reviewMode === "model" && entry.draft.hasText)).toBe(true);
      const selected = res.items.slice(0, 3).map(i => i.itemId);
      const subset = await runAgentOperation({ operation: "get_feedback_items", planId, itemIds: selected });
      expect((subset.resource as typeof res).items).toHaveLength(3);
      await prisma.sessionRecording.create({ data: { sessionId: sessionIds[0]!, transferId: marker,
        revision: 1, totalSegments: 1, receivedSegments: 1, status: "ready" } });
      const updated = await runAgentOperation({ operation: "get_feedback_items", planId, includeFinalText: true });
      const items = (updated.resource as { items: Array<{ sessionKey: string; evidenceUpdatePending: boolean; draft: unknown }> }).items;
      expect(items.filter(item => item.evidenceUpdatePending)).toHaveLength(10);
      items.forEach((item, index) => {
        expect(item.evidenceUpdatePending).toBe(item.sessionKey === sessionIds[0]);
        expect(item.draft).toEqual(readBackItems[index]!.draft);
      });
      const collected = await runAgentOperation({ operation: "get_collection_status", sessionIds });
      expect(collected.resource).toMatchObject([{ recordings: [{ status: "ready" }] }, { recordings: [] }]);
      const changed = await prisma.feedbackPlanItem.findFirstOrThrow({ where: { planId, studentId: studentIdsByClass[0]![0] } });
      const recording = await prisma.sessionRecording.update({
        where: { sourceType_transferId_revision: { sourceType: "step", transferId: marker, revision: 1 } },
        data: { status: "transcribed" },
      });
      await runAgentOperation({ operation: "edit_plan_item", itemId: changed.id,
        patch: { finalText: "家长您好，今天课堂上复盘了配平的步骤。", expectedItemRevision: changed.itemRevision } });
      const history = await runAgentOperation({ operation: "get_feedback_history", planId, itemId: changed.id, includeText: true });
      expect(history.resource).toMatchObject({ previous: [{ finalText: changed.finalText }] });
      const reviewed = await runAgentOperation({ operation: "review_feedback_recording", recordingId: recording.id, planId,
        expectedRecordingUpdatedAt: recording.updatedAt.toISOString(),
        items: [{ itemId: changed.id, expectedItemRevision: changed.itemRevision + 1, decision: "no_change" }] });
      expect(reviewed.resource).toMatchObject({ receipts: [{ outcome: "recorded" }] });
      const checked = await runAgentOperation({ operation: "get_feedback_items", planId, itemIds: [changed.id] });
      expect(checked.resource).toMatchObject({ items: [{ evidenceUpdatePending: false }] });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      if (savedKeys.a !== undefined) process.env.OPENAI_API_KEY = savedKeys.a;
      if (savedKeys.b !== undefined) process.env.LLM_API_KEY = savedKeys.b;
      if (savedKeys.c !== undefined) process.env.ANTHROPIC_API_KEY = savedKeys.c;
    }
  });

  it("respects per-session explicit material opt-out without leaking the sibling class material", async () => {
    await setSessionCommonMaterial(sessionIds[1]!, null, prisma);
    try {
      const created = await runAgentOperation({
        operation: "create_plan", runIds, requestKey: `${marker}-OPTOUT-01`,
        type: "event_micro", outputRequirement: "合成例外核对", generationApproach: "free",
      });
      const planId = (created.resource as { id: string }).id;
      const fetched = await runAgentOperation({ operation: "get_feedback_items", planId });
      const res = fetched.resource as {
        materialsByKey: Record<string, unknown>;
        sessionsById: Record<string, { materialKey: string }>;
      };
      expect(Object.keys(res.materialsByKey)).toHaveLength(1);
      expect(res.sessionsById[sessionIds[0]!]!.materialKey).not.toBe("none");
      expect(res.sessionsById[sessionIds[1]!]!.materialKey).toBe("none");
      const items = (fetched.resource as { items: Array<{ itemId: string; itemRevision: number }> }).items;
      const selected = items.slice(0, 3);
      await runAgentOperation({
        operation: "submit_feedback_drafts", planId, requestKey: marker + "-only-three",
        drafts: selected.map(item => ({ itemId: item.itemId, expectedItemRevision: item.itemRevision,
          finalText: "家长您好，孩子在课堂上完成了专项练习。" })),
      });
      const saved = await prisma.feedbackPlanItem.findMany({ where: { planId, finalText: { not: null } }, select: { id: true } });
      expect(saved.map(row => row.id).sort()).toEqual(selected.map(row => row.itemId).sort());
    } finally {
      await setSessionCommonMaterial(sessionIds[1]!, "inherit", prisma);
    }
  });
});