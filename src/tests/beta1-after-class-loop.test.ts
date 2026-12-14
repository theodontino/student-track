import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pdfMocks = vi.hoisted(() => ({ parseAssessmentPdf: vi.fn() }));
vi.mock("@/services/assessment-pdf-service", () => ({ parseAssessmentPdf: pdfMocks.parseAssessmentPdf }));

import { AgentOperationSchema } from "@/lib/agent-operations";
import { createEmptyLessonFeedbackMaterial } from "@/lib/feedback-materials";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { approveFeedbackPlanItems, patchFeedbackPlanItem } from "@/services/feedback-plan/review";
import { createClassGroup, createGroupLesson, linkGroupLessonSession } from "@/services/group-lesson-service";
import { reverseReviewedEntry, settleReviewedPeriod } from "@/services/reward-settlement-service";
import { STEP_CLASSROOM_HEADER, STEP_INTERPRETATION_PROMPT, STEP_PROMPT_VERSION } from "@/services/step-classroom-import-service";

const marker = "TEST-B1-LOOP";
const run = async (input: unknown) => runAgentOperation(input as never);

let semesterId = "";
let groupLessonId = "";
const classIds: string[] = [];
const sessionIds: string[] = [];
const sessionCodes = ["2094050101", "2094050102"];
let sZhangId = "";
let sLiId = "";
let sWangId = "";
let sSame1aId = "";
let sSame1bId = "";
let sSame2aId = "";
let sInactiveId = "";
let prePlanRecordingId = "";
let inboxDir = "";
let rewardDir = "";

function stepText(classCode: string, className: string, studentNumber: string, studentName: string) {
  const payload = {
    class: { code: classCode, name: className },
    stepSessionId: `${marker}-${classCode}`,
    title: "合成课堂观察",
    startedAt: "2094-05-01T09:00:00+08:00",
    completedAt: "2094-05-01T10:00:00+08:00",
    questionCount: 1,
    students: [{ studentId: studentNumber, name: studentName, present: true, observations: [], notes: [] }],
  };
  return `${STEP_CLASSROOM_HEADER}\nPROMPT_VERSION: ${STEP_PROMPT_VERSION}\n\n=== DATA BEGIN ===\n${JSON.stringify(payload)}\n=== DATA END ===\n=== PROMPT BEGIN ===\n${STEP_INTERPRETATION_PROMPT}\n=== PROMPT END ===`;
}

beforeAll(async () => {
  inboxDir = await mkdtemp(join(tmpdir(), "st-b1-inbox-"));
  rewardDir = await mkdtemp(join(tmpdir(), "st-b1-reward-"));
  vi.stubEnv("STUDENT_TRACK_FEEDBACK_INBOX_ROOT", inboxDir);
  vi.stubEnv("STUDENT_TRACK_REWARD_RULES", join(rewardDir, "rules.json"));
  await writeFile(join(rewardDir, "rules.json"), JSON.stringify([{ version: "test-b1-v1", basePoints: 4, eventBps: 10000, periodBps: 10000 }]));

  pdfMocks.parseAssessmentPdf.mockImplementation(async (_buf: ArrayBuffer, fileName: string) => ({
    reportStudentName: fileName.includes("同名") ? "同名测试" : "张三",
    reportStudentId: "",
    evidence: { reportTitle: "合成出门测", reportDate: "2094-05-01", totalQuestions: 5, correctRate: 80, cohortAverageRate: 70, knowledgePoints: [], wrongItems: [], similarPracticeCount: 0 },
  }));

  const sem = await prisma.semester.create({ data: { name: `${marker}-SEM`, startDate: "2094-01-01", endDate: "2094-12-31" } });
  semesterId = sem.id;
  const [c1, c2] = await Promise.all([
    prisma.class.create({ data: { semesterId, code: `${marker}-C1`, name: "合成一班" } }),
    prisma.class.create({ data: { semesterId, code: `${marker}-C2`, name: "合成二班" } }),
  ]);
  classIds.push(c1.id, c2.id);
  const group = await createClassGroup(semesterId, { name: `${marker}-GRP`, classIds, leadClassId: c1.id });
  const lesson = await createGroupLesson(group.id, { title: "合成共同课", sequence: 1, material: createEmptyLessonFeedbackMaterial() });
  groupLessonId = lesson.id;
  const [ss1, ss2] = await Promise.all([
    prisma.classSession.create({ data: { semesterId, classId: c1.id, code: sessionCodes[0]!, date: "2094-05-01", semesterNumber: 1, lessonNumber: 1 } }),
    prisma.classSession.create({ data: { semesterId, classId: c2.id, code: sessionCodes[1]!, date: "2094-05-01", semesterNumber: 1, lessonNumber: 1 } }),
  ]);
  sessionIds.push(ss1.id, ss2.id);
  await Promise.all(sessionIds.map((sessionId) => linkGroupLessonSession(groupLessonId, { sessionId, syncStatus: "synced", comparable: true })));

  const mkStudent = (name: string, sid: string, classId: string, rosterStatus: "ACTIVE" | "INACTIVE" = "ACTIVE") =>
    prisma.student.create({ data: { name, studentId: sid, gender: "男", enrollments: { create: { semesterId, classId, rosterStatus } } } });
  const [stZ, stL, stW, stS1a, stS1b, stS2a, stInact] = await Promise.all([
    mkStudent("张三", `${marker}-Z`, c1.id), mkStudent("李四", `${marker}-L`, c2.id), mkStudent("王五", `${marker}-W`, c1.id),
    mkStudent("同名测试", `${marker}-S1A`, c1.id), mkStudent("同名测试", `${marker}-S1B`, c1.id), mkStudent("同名测试", `${marker}-S2A`, c2.id),
    mkStudent("停用测试", `${marker}-INACT`, c1.id, "INACTIVE"),
  ]);
  [sZhangId, sLiId, sWangId, sSame1aId, sSame1bId, sSame2aId, sInactiveId] = [stZ.id, stL.id, stW.id, stS1a.id, stS1b.id, stS2a.id, stInact.id];

  await prisma.event.create({ data: { studentId: sZhangId, sessionId: ss1.id, type: "课堂表现", description: "张三完成基础练习", rawText: "合成事实" } });
  await prisma.event.create({ data: { studentId: sWangId, sessionId: ss1.id, type: "课堂表现", description: "王五巩固实验题", rawText: "合成事实" } });
  await prisma.stepBridgeTransfer.create({ data: { sessionId: ss1.id, direction: "from_step", transferId: `${marker}-TR`, revision: 1, status: "committed", bundleSha256: "0".repeat(64) } });
  const rec = await prisma.sessionRecording.create({
    data: { sessionId: ss1.id, transferId: `${marker}-REC`, revision: 1, totalSegments: 1, receivedSegments: 1, status: "receiving", createdAt: new Date("2094-05-01T09:30:00Z") },
  });
  prePlanRecordingId = rec.id;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ["日期", "2094-05-01", "课次", "1"],
    ["姓名", "听课证号", "班级编号", "班级名称", "课堂纪律", "课后作业", "出门测"],
    ["张三", `${marker}-Z`, `${marker}-C1`, "合成一班", 5, 4, 4],
    ["王五", `${marker}-W`, `${marker}-C1`, "合成一班", 4, 4, 4],
    ["同名测试", "", `${marker}-C1`, "合成一班", 4, 4, 4],
  ]), "课堂");
  await writeFile(join(inboxDir, "助教记录.xlsx"), Buffer.from(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer));
  await writeFile(join(inboxDir, "c1.step-classroom.txt"), stepText(`${marker}-C1`, "合成一班", `${marker}-Z`, "张三"));
  await writeFile(join(inboxDir, "c2.step-classroom.txt"), stepText(`${marker}-C2`, "合成二班", `${marker}-L`, "李四"));
  await writeFile(join(inboxDir, "同名测试.pdf"), "%PDF same-name");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(inboxDir, { recursive: true, force: true });
  await rm(rewardDir, { recursive: true, force: true });
  await prisma.agentCheckpoint.deleteMany({ where: { jobId: { startsWith: marker } } });
  await prisma.teachingMemory.deleteMany({ where: { scopeId: { in: [sZhangId, ...classIds] } } });
  await prisma.rewardEntry.deleteMany({ where: { settlement: { classId: { in: classIds } } } });
  await prisma.rewardSettlement.deleteMany({ where: { classId: { in: classIds } } });
  await prisma.teachingCommitment.deleteMany({ where: { studentId: { in: [sZhangId, sLiId] } } });
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.feedbackIntakeRun.deleteMany({ where: { sessionCode: { in: sessionCodes } } });
  await prisma.classGroup.deleteMany({ where: { semesterId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.student.deleteMany({ where: { studentId: { startsWith: marker } } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("Beta 1 after-class loop (B1-02..B1-05, B1-08)", () => {
  let c1RunId = "";
  let c2RunId = "";
  let planId = "";

  it("B1-02: isolates duplicate-name pending claims across 2 classes & within a session, and surfaces collection status without a FeedbackPlan", async () => {
    const grouped = await run({ operation: "prepare_group_intake", groupLessonId, sessionCodes, source: "inbox", teacherAcknowledgedExternalProcessing: true });
    const gRes = grouped.resource as { classes: Array<{ sessionCode: string; runId: string; issueCount: number }>; unassigned: Array<{ fileName: string; blocking?: boolean; candidateStudentIds?: string[] }> };
    expect(gRes.unassigned).toContainEqual(expect.objectContaining({ fileName: "同名测试.pdf", blocking: true, candidateStudentIds: expect.arrayContaining([sSame1aId, sSame1bId, sSame2aId]) }));
    c1RunId = gRes.classes.find((c) => c.sessionCode === sessionCodes[0])!.runId;
    c2RunId = gRes.classes.find((c) => c.sessionCode === sessionCodes[1])!.runId;
    expect(await prisma.feedbackPlan.count({ where: { semesterId } })).toBe(0);

    const statusBefore = (await run({ operation: "get_collection_status", sessionIds })).resource as Array<{ intake: { pendingClaimCount: number; issues: Array<{ code: string }> }; recordings: unknown[]; stepBridgeTransfers: unknown[] }>;
    expect(statusBefore[0]!.intake.pendingClaimCount).toBe(1);
    expect(statusBefore[0]!.intake.issues[0]!.code).toBe("student_mismatch");
    expect(statusBefore[0]!.recordings).toHaveLength(1);
    expect(statusBefore[0]!.stepBridgeTransfers).toHaveLength(1);
    expect(statusBefore[1]!.intake.pendingClaimCount).toBe(0);

    await expect(run({ operation: "confirm_intake", runId: c1RunId, studentIds: [sZhangId, sSame1aId] })).resolves.toMatchObject({ state: "needs_attention" });
    await expect(run({ operation: "confirm_intake", runId: c2RunId, studentIds: [sLiId] })).resolves.toMatchObject({ state: "completed" });
    const c1Confirmed = await run({ operation: "confirm_intake", runId: c1RunId, studentIds: [sZhangId, sWangId] });
    expect(c1Confirmed.state).toBe("completed");
    expect((c1Confirmed.resource as { run: { pendingClaimCount: number } }).run.pendingClaimCount).toBe(1);

    const statusAfter = (await run({ operation: "get_collection_status", sessionIds: [sessionIds[0]!] })).resource as Array<{ intake: { status: string; pendingClaimCount: number } }>;
    expect(statusAfter[0]!.intake).toMatchObject({ status: "applied", pendingClaimCount: 1 });
    expect(await prisma.feedbackPlan.count({ where: { semesterId } })).toBe(0);
  });

  it("B1-03: guards teacher edits in edit_plan_item, triggers evidenceUpdatePending on updated-later pre-plan audio, and returns honest WCG prefill fallback", async () => {
    const created = await run({
      operation: "create_plan", runIds: [c1RunId, c2RunId], requestKey: `${marker}-PLAN-01`,
      type: "event_micro", outputRequirement: "总结本节核心表现", generationApproach: "free",
    });
    planId = (created.resource as { id: string }).id;
    const fetched = (await run({ operation: "get_feedback_items", planId })).resource as { items: Array<{ itemId: string; studentId: string; itemRevision: number; evidenceUpdatePending: boolean }> };
    expect(fetched.items).toHaveLength(3);
    expect(fetched.items.every((item) => !item.evidenceUpdatePending)).toBe(true);

    const emptyPrefill = await run({ operation: "prepare_wecom_prefill", planId, itemIds: [fetched.items[0]!.itemId] });
    expect(emptyPrefill).toMatchObject({
      state: "needs_attention",
      resource: {
        packageStatus: "blocked_empty_text",
        prefillStatus: "unknown",
        deliveryStatus: "unknown",
        autoPrefillPassed: false,
        autoPrefillBlockedReason: "empty_feedback_text",
        manualDeliveryFallback: true,
        readyForWeComDraftPackage: false,
        items: [expect.objectContaining({
          itemId: fetched.items[0]!.itemId,
          packageStatus: "blocked_empty_text",
          prefillStatus: "unknown",
          deliveryStatus: "unknown",
          manualDeliveryText: null,
        })],
      },
    });

    await run({
      operation: "submit_feedback_drafts", planId, requestKey: `${marker}-DRAFT-01`,
      drafts: fetched.items.map((item) => ({ itemId: item.itemId, expectedItemRevision: item.itemRevision, finalText: `家长您好，${item.studentId === sLiId ? "李四" : item.studentId === sWangId ? "王五" : "张三"}本节课完成核心练习。` })),
    });
    const zhangItem = fetched.items.find((i) => i.studentId === sZhangId)!;
    const teacherFixed = await patchFeedbackPlanItem(zhangItem.itemId, { expectedItemRevision: zhangItem.itemRevision + 1, finalText: "家长您好，张三本节课老师已核对练习。" }, prisma, { actor: "teacher" });

    expect(AgentOperationSchema.safeParse({
      operation: "edit_plan_item",
      itemId: zhangItem.itemId,
      patch: { expectedItemRevision: teacherFixed.itemRevision, finalText: "机器覆盖稿" },
      allowOverwriteTeacherEdit: true,
    }).success).toBe(false);
    await expect(run({ operation: "edit_plan_item", itemId: zhangItem.itemId, patch: { expectedItemRevision: teacherFixed.itemRevision, finalText: "机器覆盖稿" } })).rejects.toMatchObject({ status: 409, code: "conflict" });
    const draftBypass = await run({
      operation: "submit_feedback_drafts",
      planId,
      requestKey: `${marker}-BYPASS-REJECT`,
      drafts: [{ itemId: zhangItem.itemId, expectedItemRevision: teacherFixed.itemRevision, finalText: "机器覆盖稿", allowOverwriteTeacherEdit: true }],
    });
    expect(draftBypass.resource).toMatchObject({
      counts: { saved: 0, failed: 1 },
      results: [expect.objectContaining({ itemId: zhangItem.itemId, outcome: "failed", code: "invalid_draft" })],
    });
    const draftProtected = await run({
      operation: "submit_feedback_drafts",
      planId,
      requestKey: `${marker}-TEACHER-PROTECT`,
      drafts: [{ itemId: zhangItem.itemId, expectedItemRevision: teacherFixed.itemRevision, finalText: "机器覆盖稿" }],
    });
    expect(draftProtected.resource).toMatchObject({
      counts: { saved: 0, conflict: 1 },
      results: [expect.objectContaining({ itemId: zhangItem.itemId, outcome: "conflict", code: "teacher_edited_protected" })],
    });

    await prisma.sessionRecording.update({ where: { id: prePlanRecordingId }, data: { status: "transcribed" } });
    const afterAudio = (await run({ operation: "get_feedback_items", planId, includeFinalText: true })).resource as { items: Array<{ itemId: string; sessionKey: string; reviewMode: string; evidenceUpdatePending: boolean; draft: { finalText: string } }> };
    const zhangAfter = afterAudio.items.find((i) => i.itemId === zhangItem.itemId)!;
    expect(zhangAfter.evidenceUpdatePending).toBe(true);
    expect(zhangAfter.reviewMode).toBe("teacher_edited");
    expect(zhangAfter.draft.finalText).toBe("家长您好，张三本节课老师已核对练习。");
    expect(afterAudio.items.find((i) => i.sessionKey === sessionIds[1])!.evidenceUpdatePending).toBe(false);

    const prefillBlocked = await run({ operation: "prepare_wecom_prefill", planId });
    expect(prefillBlocked).toMatchObject({
      state: "needs_attention",
      resource: {
        packageStatus: "blocked_unapproved",
        prefillStatus: "unknown",
        deliveryStatus: "unknown",
        autoPrefillPassed: false,
        autoPrefillBlockedReason: "wcg_protocol_requires_approved_package",
        manualDeliveryFallback: true,
        items: expect.arrayContaining([expect.objectContaining({
          itemId: zhangItem.itemId,
          isApproved: false,
          packageStatus: "blocked_unapproved",
          prefillStatus: "unknown",
          deliveryStatus: "unknown",
          manualDeliveryText: "家长您好，张三本节课老师已核对练习。",
        })]),
      },
    });

    await approveFeedbackPlanItems({ planId, itemIds: [zhangItem.itemId], expectedHashes: { [zhangItem.itemId]: teacherFixed.finalTextHash! } });
    const prefillReady = await run({ operation: "prepare_wecom_prefill", planId, itemIds: [zhangItem.itemId] });
    expect(prefillReady).toMatchObject({
      state: "needs_attention",
      resource: {
        packageStatus: "package_ready",
        prefillStatus: "unknown",
        deliveryStatus: "unknown",
        autoPrefillPassed: false,
        autoPrefillBlockedReason: null,
        manualDeliveryFallback: false,
        readyForWeComDraftPackage: true,
        readyItemIds: [zhangItem.itemId],
        items: [expect.objectContaining({
          itemId: zhangItem.itemId,
          packageStatus: "package_ready",
          prefillStatus: "unknown",
          deliveryStatus: "unknown",
        })],
      },
    });
  });

  it("B1-04 & B1-05 & B1-08: keeps standalone commitments after plan deletion and surfaces confirmed memory + changed/reversed flags in checkpoint", async () => {
    await expect(run({ operation: "record_commitment", sourceKey: `${marker}-INACT`, studentId: sInactiveId, dueDate: "2094-05-10", action: "停用测试" })).rejects.toMatchObject({ status: 409 });
    await prisma.class.update({ where: { id: classIds[1]! }, data: { deletedAt: new Date() } });
    try {
      await expect(run({ operation: "record_commitment", sourceKey: `${marker}-RECYC`, studentId: sLiId, dueDate: "2094-05-10", action: "回收班测试" })).rejects.toMatchObject({ status: 409, code: "scope_in_recycle_bin" });
    } finally {
      await prisma.class.update({ where: { id: classIds[1]! }, data: { deletedAt: null } });
    }
    const comm = (await run({ operation: "record_commitment", sourceKey: `${marker}-C-01`, studentId: sZhangId, dueDate: "2094-05-10", action: "订正实验错题" })).resource as { id: string };
    await run({ operation: "record_commitment_stage", commitmentId: comm.id, studentId: sZhangId, stage: "generated", reference: "ref-gen-1" });

    await prisma.communicationPreference.create({ data: { studentId: sZhangId, confirmedAt: new Date(), preferenceSnapshot: JSON.stringify({ version: 1, length: "short", deliveryChannel: "text", phoneContact: "accepted", evidence: "teacher_conclusion", terminology: "plain", familyParticipation: "inform_only", frequency: "stage_only" }) } });
    await prisma.teachingMemory.createMany({
      data: [
        { scopeType: "student", scopeId: sZhangId, semesterKey: "long-term", memoryTier: "long-term", status: "confirmed", content: "计算粗心需提醒单位", sourceFingerprint: `${marker}-M1`, confirmedAt: new Date() },
        { scopeType: "class", scopeId: classIds[0]!, semesterKey: semesterId, semesterId, memoryTier: "semester", status: "confirmed", content: "一班进度偏快", sourceFingerprint: `${marker}-M2`, confirmedAt: new Date() },
        { scopeType: "student", scopeId: sZhangId, semesterKey: semesterId, semesterId, memoryTier: "semester", status: "draft", content: "未确认草稿不可见", sourceFingerprint: `${marker}-M3` },
      ],
    });

    const rewardScope = { classId: classIds[0]!, period: "2094-05", ruleVersion: "test-b1-v1" };
    const { previewHash } = (await run({ operation: "preview_reward", ...rewardScope })).resource as { previewHash: string };
    const settled = await settleReviewedPeriod(rewardScope, previewHash);
    const rewardEntry = await prisma.rewardEntry.findFirstOrThrow({ where: { studentId: sZhangId, settlementId: settled.id, reversalOf: null } });
    await reverseReviewedEntry(rewardEntry.id, settled.id);

    const zhangPlanItem = await prisma.feedbackPlanItem.findFirstOrThrow({ where: { planId, studentId: sZhangId } });
    await run({
      operation: "save_checkpoint", jobId: `${marker}-JOB-1`, expectedRevision: 0, requestKey: `${marker}-CK-1`,
      snapshot: {
        goal: "课后闭环交接", studentIds: [sZhangId], sessionIds: [sessionIds[0]!], planIds: [planId],
        results: [{ ref: zhangPlanItem.id, kind: "feedback_item", version: "1", status: "completed" }, { ref: rewardEntry.id, kind: "reward", version: "1", status: "completed" }],
        questions: [], next: ["核对回执"],
      },
    });
    const cp = (await run({ operation: "get_checkpoint", jobId: `${marker}-JOB-1` })).resource as {
      students: Array<{ communicationPreference: unknown; teachingMemory: Array<{ content: string }> }>;
      teachingMemory: Array<{ content: string; status: string }>;
      reconciliation: Array<{ ref: string; changed: boolean; reversed: boolean }>;
      verifyBeforeRetry: string[];
    };
    expect(cp.students[0]!.communicationPreference).toBeTruthy();
    expect(cp.teachingMemory.map((m) => m.content)).toEqual(expect.arrayContaining(["计算粗心需提醒单位", "一班进度偏快"]));
    expect(cp.teachingMemory.map((m) => m.content)).not.toContain("未确认草稿不可见");
    expect(cp.reconciliation).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: zhangPlanItem.id, changed: true }),
      expect.objectContaining({ ref: rewardEntry.id, reversed: true }),
    ]));
    expect(cp.verifyBeforeRetry).toEqual(expect.arrayContaining([zhangPlanItem.id, rewardEntry.id]));

    const prefs = (await run({ operation: "list_confirmed_preferences", studentIds: [sZhangId], classIds: [classIds[0]!] })).resource as { communicationPreferences: unknown[]; teachingMemory: Array<{ content: string }> };
    expect(prefs.communicationPreferences).toHaveLength(1);
    expect(prefs.teachingMemory).toHaveLength(2);

    await prisma.feedbackPlan.delete({ where: { id: planId } });
    await expect(run({ operation: "list_commitments", studentId: sZhangId })).resolves.toMatchObject({
      resource: [expect.objectContaining({ id: comm.id, milestones: [expect.objectContaining({ stage: "generated" })] })],
    });
  });
});
