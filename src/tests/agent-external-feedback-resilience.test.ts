import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { RESTRICTED_WRITER_OUTPUT_INVALID_CODE } from "@/lib/feedback-plan";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { blockAuditForRestrictedWriter, createAuditSnapshot, sha256 } from "@/services/feedback-plan-audit";
import { createFeedbackPlan } from "@/services/feedback-plan/lifecycle";
import { parseCompositionSnapshot } from "@/services/feedback-plan/model";
import { approveFeedbackPlanItems, patchFeedbackPlanItem } from "@/services/feedback-plan/review";

const marker = "TEST-EXT-HARNESS-RESIL";
let semesterId = "";
let classId = "";
let sessionId = "";
const studentIds: string[] = [];
const studentNames = ["张三", "李四", "王五", "赵六", "孙七", "周八"];

beforeAll(async () => {
  const semester = await prisma.semester.create({ data: { name: `${marker}-SEM`, startDate: "2095-01-01", endDate: "2095-06-30" } });
  semesterId = semester.id;
  const klass = await prisma.class.create({ data: { semesterId, code: `${marker}-CLS`, name: "合成韧性测试班" } });
  classId = klass.id;
  const session = await prisma.classSession.create({ data: { semesterId, classId, code: "2095040101", date: "2095-04-01", semesterNumber: 1, lessonNumber: 1 } });
  sessionId = session.id;
  for (const [index, name] of studentNames.entries()) {
    const student = await prisma.student.create({ data: {
      name, studentId: `${marker}-STU-${index}`, gender: "女",
      enrollments: { create: { semesterId, classId } },
    } });
    studentIds.push(student.id);
    await prisma.event.create({ data: {
      studentId: student.id, sessionId, type: "课堂表现",
      description: `${name}完成课堂核心练习`, rawText: "合成课堂记录",
    } });
  }
});

afterAll(async () => {
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.student.deleteMany({ where: { studentId: { startsWith: marker } } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("external agent feedback attribution, audit, and resilience", () => {
  it("locks model reviewMode, preserves restricted writer blockers across agent rewrites, and enforces parent-audience checks", async () => {
    const plan = await createFeedbackPlan({
      requestKey: `${marker}-ATTRIBUTION`, semesterId, classId, sessionId,
      studentIds: studentIds.slice(0, 3), type: "event_micro",
      outputRequirement: "面向家长总结课堂表现", generationApproach: "restricted",
    });
    const [itemA, itemB, itemC] = plan.items;

    // 1. Direct edit_plan_item cannot spoof reviewMode="teacher_edited"
    const forged = await runAgentOperation({
      operation: "edit_plan_item", itemId: itemA!.id,
      patch: { expectedItemRevision: itemA!.itemRevision, finalText: "家长您好，张三本节课完成课堂练习。", reviewMode: "teacher_edited" },
    });
    expect((forged.resource as { reviewMode: string }).reviewMode).toBe("model");

    // 2. Pre-blocked restricted writer item cannot be cleared by Agent text rewrite, only by teacher
    const blockedText = "存在受限校验拦截的原模型草稿。";
    const blockedComp = parseCompositionSnapshot("{}", "event_micro", blockedText);
    const blockedAudit = blockAuditForRestrictedWriter(createAuditSnapshot(blockedComp, JSON.parse(itemB!.evidenceSnapshot)), "受限草稿待教师核查");
    const preBlocked = await prisma.feedbackPlanItem.update({
      where: { id: itemB!.id },
      data: {
        status: "needs_review", finalText: blockedText, finalTextHash: sha256(blockedText),
        compositionSnapshot: JSON.stringify(blockedComp), auditSnapshot: JSON.stringify(blockedAudit),
        reviewMode: "model", itemRevision: { increment: 1 },
      },
    });
    const agentRewrite = await runAgentOperation({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: `${marker}-REWRITE-BLOCKED`,
      drafts: [{ itemId: itemB!.id, expectedItemRevision: preBlocked.itemRevision, finalText: "家长您好，李四课堂专注完成练习。" }],
    });
    const rewrittenRes = (agentRewrite.resource as { results: Array<{ outcome: string; reviewMode: string; itemRevision: number; finalTextHash: string; audit: { issues: Array<{ code: string }> } }> }).results[0]!;
    expect(rewrittenRes.outcome).toBe("saved_audit_blocked");
    expect(rewrittenRes.reviewMode).toBe("model");
    expect(rewrittenRes.audit.issues.some((issue) => issue.code === RESTRICTED_WRITER_OUTPUT_INVALID_CODE)).toBe(true);
    await expect(approveFeedbackPlanItems({ planId: plan.id, itemIds: [itemB!.id], expectedHashes: { [itemB!.id]: rewrittenRes.finalTextHash } })).rejects.toThrow("受限草稿待教师核查");

    const teacherFixed = await patchFeedbackPlanItem(itemB!.id, {
      expectedItemRevision: rewrittenRes.itemRevision, finalText: "家长您好，李四课堂认真完成练习，老师已核对。",
    }, prisma, { actor: "teacher" });
    expect(teacherFixed.reviewMode).toBe("teacher_edited");
    await expect(approveFeedbackPlanItems({ planId: plan.id, itemIds: [itemB!.id], expectedHashes: { [itemB!.id]: teacherFixed.finalTextHash! } })).resolves.toMatchObject({ status: "partially_approved" });

    // 3. Student-directed wording from Agent hits recipient_mismatch hard blocker
    const badTone = await runAgentOperation({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: `${marker}-RECIPIENT-CHECK`,
      drafts: [{ itemId: itemC!.id, expectedItemRevision: itemC!.itemRevision, finalText: "你今天课堂表现很棒，下次继续加油！" }],
    });
    const badRes = (badTone.resource as { results: Array<{ outcome: string; finalTextHash: string; audit: { issues: Array<{ code: string }> } }> }).results[0]!;
    expect(badRes.outcome).toBe("saved_audit_blocked");
    expect(badRes.audit.issues.some((issue) => issue.code === "recipient_mismatch")).toBe(true);
    await expect(approveFeedbackPlanItems({ planId: plan.id, itemIds: [itemC!.id], expectedHashes: { [itemC!.id]: badRes.finalTextHash } })).rejects.toThrow("第二人称");
  });

  it("supports idempotent replay, protects teacher edits, isolates partial audit blockers, and resumes unfinished items", async () => {
    const plan = await createFeedbackPlan({
      requestKey: `${marker}-RESILIENCE`, semesterId, classId, sessionId,
      studentIds, type: "event_micro", outputRequirement: "逐生汇总课堂表现", generationApproach: "free",
    });
    const byName = new Map(plan.items.map((item) => [item.student!.name, item]));
    const firstItem = byName.get("张三")!;
    const teacherItem = byName.get("李四")!;
    const crossItem = byName.get("王五")!;
    const cleanItem = byName.get("赵六")!;
    const remainingItem = byName.get("孙七")!;
    const protectedSameRevItem = byName.get("周八")!;

    // Teacher edits 李四 mid-flight (advancing revision) and 周八 at current revision via direct teacher mode
    const teacherDraftText = "教师亲自核定：李四本节课表现稳健。";
    await patchFeedbackPlanItem(teacherItem.id, { expectedItemRevision: teacherItem.itemRevision, finalText: teacherDraftText }, prisma, { actor: "teacher" });
    await prisma.feedbackPlanItem.update({ where: { id: protectedSameRevItem.id }, data: { status: "needs_review", reviewMode: "teacher_edited", finalText: "教师旧稿不可默认覆盖。", finalTextHash: sha256("教师旧稿不可默认覆盖。") } });

    expect(AgentOperationSchema.safeParse({
      operation: "edit_plan_item",
      itemId: protectedSameRevItem.id,
      patch: { expectedItemRevision: protectedSameRevItem.itemRevision, finalText: "机器强覆稿" },
      allowOverwriteTeacherEdit: true,
    }).success).toBe(false);
    await expect(runAgentOperation({
      operation: "edit_plan_item",
      itemId: protectedSameRevItem.id,
      patch: { expectedItemRevision: protectedSameRevItem.itemRevision, finalText: "机器强覆稿" },
    })).rejects.toMatchObject({ status: 409, code: "conflict" });

    const reqKey1 = `${marker}-BATCH-RETRY-01`;
    const firstSubmit = await runAgentOperation(AgentOperationSchema.parse({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: reqKey1,
      drafts: [
        { itemId: remainingItem.id, expectedItemRevision: 1, finalText: " " },
        { itemId: firstItem.id, expectedItemRevision: firstItem.itemRevision, finalText: "家长您好，张三今日专注完成核心练习。" },
        { itemId: teacherItem.id, expectedItemRevision: teacherItem.itemRevision, finalText: "不应覆盖的机器稿。" },
        { itemId: crossItem.id, expectedItemRevision: crossItem.itemRevision, finalText: "家长您好，王五与赵六同组完成了练习。" },
        { itemId: cleanItem.id, expectedItemRevision: cleanItem.itemRevision, finalText: "家长您好，赵六今日独立完成练习。" },
        { itemId: protectedSameRevItem.id, expectedItemRevision: protectedSameRevItem.itemRevision, finalText: "也不应覆盖的机器稿。" },
      ],
    }));
    expect(firstSubmit.next).toContain("teacher_review");
    const firstRes = firstSubmit.resource as {
      counts: { saved: number; savedAuditBlocked: number; conflict: number; failed: number };
      remainingUnfinishedItemIds: string[];
      results: Array<{ itemId: string; outcome: string; code?: string; duplicate?: boolean; itemRevision?: number }>;
    };
    expect(firstRes.counts).toMatchObject({ saved: 2, savedAuditBlocked: 1, conflict: 2, failed: 1 });
    expect(firstRes.results[0]).toMatchObject({ index: 0, itemId: remainingItem.id, code: "invalid_draft" });
    expect(firstRes.results.find((entry) => entry.itemId === teacherItem.id)?.code).toBe("teacher_edited_conflict");
    expect(firstRes.results.find((entry) => entry.itemId === protectedSameRevItem.id)?.code).toBe("teacher_edited_protected");
    expect(firstRes.results.find((entry) => entry.itemId === crossItem.id)?.outcome).toBe("saved_audit_blocked");
    expect((await prisma.feedbackPlanItem.findUniqueOrThrow({ where: { id: teacherItem.id } })).finalText).toBe(teacherDraftText);
    expect(firstRes.remainingUnfinishedItemIds).toEqual([remainingItem.id]);

    // Replay same requestKey for dropped response -> duplicate=true without revision bump
    const replay = await runAgentOperation({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: reqKey1,
      drafts: [{ itemId: firstItem.id, expectedItemRevision: firstItem.itemRevision, finalText: "家长您好，张三今日专注完成核心练习。" }],
    });
    expect((replay.resource as { counts: { duplicate: number }; results: Array<{ outcome: string; duplicate: boolean; itemRevision: number }> }).results[0]).toMatchObject({
      outcome: "saved", duplicate: true, itemRevision: firstItem.itemRevision + 1,
    });

    // Different worker with stale revision gets conflict, preserving first worker's saved text
    const racing = await runAgentOperation({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: `${marker}-WORKER-2`,
      drafts: [{ itemId: firstItem.id, expectedItemRevision: firstItem.itemRevision, finalText: "另一 worker 抢写稿件。" }],
    });
    expect((racing.resource as { results: Array<{ outcome: string; code: string }> }).results[0]).toMatchObject({
      outcome: "conflict", code: "revision_conflict",
    });

    // Resume unfinished item only via statuses filter
    const todo = await runAgentOperation({ operation: "get_feedback_items", planId: plan.id, statuses: ["evidence_ready"] });
    const todoItems = (todo.resource as { items: Array<{ itemId: string; itemRevision: number }> }).items;
    expect(todoItems.map((entry) => entry.itemId)).toEqual([remainingItem.id]);
    const resumed = await runAgentOperation({
      operation: "submit_feedback_drafts", planId: plan.id, requestKey: `${marker}-RESUME-01`,
      drafts: [{ itemId: todoItems[0]!.itemId, expectedItemRevision: todoItems[0]!.itemRevision, finalText: "家长您好，孙七今日按要求完成练习。" }],
    });
    expect((resumed.resource as { remainingUnfinishedItemIds: string[] }).remainingUnfinishedItemIds).toEqual([]);
  });
});