import { afterAll, beforeAll, expect, it } from "vitest";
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

it("previews, confirms once and reverses without changing any response", async () => {
  const key = { studentId, period: "test-term" };
  const preview = { operation: "preview_reward", ...key, sourceKey: "test-source", ruleVersion: "test-v1", base: 3, multiplierBps: 15000 };
  const result = await run(preview) as { previewHash: string; points: number };
  expect(result.points).toBe(5);
  const list = { operation: "list_rewards", ...key };
  expect(await run(list)).toMatchObject({ balance: 0, entries: [] });
  const confirm = { ...preview, operation: "confirm_reward", previewHash: result.previewHash, teacherConfirmed: true };
  await expect(run({ ...confirm, teacherConfirmed: false })).rejects.toThrow();
  await expect(run({ ...confirm, base: 6 })).rejects.toThrow(/版本/);
  const entry = await run(confirm) as { id: string };
  expect(await run(confirm)).toEqual(entry);
  await run({ ...preview, ruleVersion: "test-v2", base: 100 });
  expect(await run(list)).toMatchObject({ balance: 5, entries: [{ points: 5 }] });
  const reverse = { operation: "reverse_reward", studentId, entryId: entry.id, teacherConfirmed: true };
  await run(reverse);
  await run(reverse);
  expect(await run(list)).toMatchObject({ balance: 0, entries: expect.any(Array) });
  expect(await prisma.rewardEntry.count({ where: { studentId } })).toBe(2);
  expect(await prisma.studentQuestionResponse.count({ where: { studentId } })).toBe(0);
});
