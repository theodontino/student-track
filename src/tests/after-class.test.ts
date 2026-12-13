import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reverseReviewedEntry, settleReviewedPeriod } from "@/services/reward-settlement-service";
import { vi, afterAll, beforeAll, expect, it } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const studentId = "test-after-class-student";
const jobId = "test-after-class-job";
const run = async (input: unknown) => (await runAgentOperation(AgentOperationSchema.parse(input))).resource;
beforeAll(async () => {
  await prisma.student.create({ data: { id: studentId, studentId, name: "张三", gender: "男" } });
});
afterAll(async () => {
  await prisma.agentCheckpoint.deleteMany({ where: { jobId } });
  await prisma.rewardEntry.deleteMany({ where: { studentId } });
  await prisma.teachingCommitment.deleteMany({ where: { studentId } });
  await prisma.student.delete({ where: { id: studentId } });
});

it("keeps promises independent of sessions and plans and never infers delivery", async () => {
  const input = { operation: "record_commitment", studentId, sourceKey: "test-promise", dueDate: "2099-01-02", action: "补两道题" };
  const first = await run(input) as { id: string };
  expect(await run(input)).toEqual(first);
  await expect(run({ ...input, action: "补三道题" })).rejects.toThrow(/版本/);
  const stage = { operation: "record_commitment_stage", commitmentId: first.id, studentId, stage: "generated", reference: "test-paper" };
  await expect(run({ ...stage, studentId: "test-other" })).rejects.toThrow(/未找到/);
  await run(stage);
  await run(stage);
  expect(await run({ operation: "list_commitments", studentId })).toMatchObject([{ milestones: [{ stage: "generated" }] }]);
  for (const kind of ["delivered", "answered"]) await run({ ...stage, stage: kind, reference: "test-" + kind });
  expect(await prisma.commitmentMilestone.count({ where: { commitmentId: first.id } })).toBe(3);
});

it("reconciles missing receipts, replays writes and rejects a late host", async () => {
  const first = { operation: "save_checkpoint", jobId, expectedRevision: 0, requestKey: "test-a",
    snapshot: { goal: "收课", studentIds: [studentId], sessionIds: [], planIds: [], questions: [], next: ["核对回执"],
      results: [{ ref: "test-delivery", version: "1", status: "verify_receipt" }] } };
  expect(await run(first)).toMatchObject({ revision: 1 });
  expect(await run({ operation: "get_checkpoint", jobId })).toMatchObject({ verifyBeforeRetry: ["test-delivery"], snapshot: first.snapshot });
  await run({ ...first, requestKey: "test-b", expectedRevision: 1, snapshot: { ...first.snapshot, results: [] } });
  expect(await run(first)).toMatchObject({ revision: 1, duplicate: true });
  await expect(run({ ...first, requestKey: "test-late", expectedRevision: 1 })).rejects.toThrow(/版本/);
  expect(await run({ operation: "list_checkpoints" })).toMatchObject([{ jobId, goal: "收课", revision: 2 }]);
  expect(await run({ operation: "get_checkpoint", jobId })).toMatchObject({ revision: 2, verifyBeforeRetry: [] });
});

it("freezes reviewed classroom events once and reverses by compensating entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "st-rule-"));
  const path = join(dir, "rules.json");
  vi.stubEnv("STUDENT_TRACK_REWARD_RULES", path);
  const semester = await prisma.semester.create({ data: { name: "test-rewards", startDate: "2099-01-01", endDate: "2099-12-31" } });
  const { id: classId } = await prisma.class.create({ data: { code: "test-rewards", name: "测试", semesterId: semester.id } });
  const scope = { classId, period: "2099-01", ruleVersion: "test-v1" };
  try {
    await writeFile(path, JSON.stringify([{ version: scope.ruleVersion, basePoints: 3, eventBps: 15000, periodBps: 20000 }]));
    const session = await prisma.classSession.create({ data: { classId, semesterId: semester.id, date: "2099-01-05",
      code: "209901050001", semesterNumber: 1, lessonNumber: 1 } });
    const event = await prisma.event.create({ data: { sessionId: session.id, studentId, type: "课堂表现", description: "回答", rawText: "回答" } });
    const preview = { operation: "preview_reward", ...scope };
    await expect(run(preview)).rejects.toThrow(/归属/);
    await prisma.studentClassEnrollment.create({ data: { studentId, classId, semesterId: semester.id } });
    const result = await run(preview) as { previewHash: string };
    expect(result).toMatchObject({ frozen: false, entries: [{ sourceEventId: event.id, points: 9 }] });
    expect(AgentOperationSchema.safeParse({ ...preview, operation: "confirm_reward", teacherConfirmed: true }).success).toBe(false);
    await prisma.event.update({ where: { id: event.id }, data: { description: "修订" } });
    await expect(settleReviewedPeriod(scope, result.previewHash)).rejects.toThrow(/重新预览/);
    const { previewHash } = await run(preview) as { previewHash: string };
    const settlement = await settleReviewedPeriod(scope, previewHash);
    expect(await settleReviewedPeriod(scope, previewHash)).toEqual(settlement);
    await writeFile(path, "[]");
    expect(await run(preview)).toMatchObject({ frozen: true, entries: [{ points: 9 }] });
    const entry = await prisma.rewardEntry.findUniqueOrThrow({ where: { sourceEventId: event.id } });
    await reverseReviewedEntry(entry.id, settlement.id);
    await reverseReviewedEntry(entry.id, settlement.id);
    expect(await run({ operation: "list_rewards", studentId, period: scope.period })).toMatchObject({ balance: 0 });
    expect(await prisma.rewardEntry.count({ where: { studentId } })).toBe(2);
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true });
    await prisma.rewardEntry.deleteMany({ where: { studentId } });
    await prisma.rewardSettlement.deleteMany({ where: { classId } });
    await prisma.studentClassEnrollment.deleteMany({ where: { classId } });
    await prisma.classSession.deleteMany({ where: { classId } });
    await prisma.class.delete({ where: { id: classId } });
    await prisma.semester.delete({ where: { id: semester.id } });
  }
});
