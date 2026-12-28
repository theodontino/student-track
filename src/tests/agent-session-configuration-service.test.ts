import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { TEST_FIXTURE } from "../../scripts/test-fixture-data";
import { runAgentOperation } from "@/services/agent-workflow-service";

const code = "test-agent-checkpoint-configuration";
let sessionId = "";

beforeAll(async () => {
  sessionId = (await prisma.classSession.create({ data: {
    code, semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id,
    type: "CHECKPOINT", date: "2026-08-18", semesterNumber: 80,
  } })).id;
});

afterAll(async () => {
  await prisma.systemLog.deleteMany({ where: { targetId: sessionId } });
  await prisma.sessionMetricHistory.deleteMany({ where: { sessionId } });
  await prisma.sessionMetric.deleteMany({ where: { sessionId } });
  await prisma.classSessionConfigHistory.deleteMany({ where: { sessionId } });
  await prisma.classSession.deleteMany({ where: { id: sessionId } });
});

describe("agent checkpoint and configuration", () => {
  it("saves raw scores without repeat history and rejects stale configuration changes", async () => {
    const roster = await runAgentOperation({ operation: "get_checkpoint_assessments", sessionId, limit: 1 });
    const firstPage = roster.resource as { roster: Array<{ id: string; history?: unknown }>; nextCursor: string | null };
    expect(firstPage.roster).toHaveLength(1);
    expect(firstPage.roster[0].history).toBeUndefined();
    expect(firstPage.roster[0].id).toBe(TEST_FIXTURE.independentStudent.id);
    expect(firstPage.nextCursor).toBeNull();

    const input = { operation: "save_checkpoint_assessments" as const, sessionId,
      results: [{ studentId: TEST_FIXTURE.independentStudent.id, assessmentStatus: "RECORDED" as const, rawScore: 83, maxScore: 100 }] };
    expect(await runAgentOperation(input)).toMatchObject({ resource: { updated: 1, duplicate: false } });
    expect(await runAgentOperation(input)).toMatchObject({ resource: { updated: 0, unchanged: 1, duplicate: true } });
    const saved = await runAgentOperation({ operation: "get_checkpoint_assessments", sessionId, includeHistory: true });
    expect(saved).toMatchObject({ resource: { roster: [expect.objectContaining({ rawScore: 83, maxScore: 100, scoreA: 4.2, history: [] })] } });

    const detail = await runAgentOperation({ operation: "get_session", sessionId });
    const revision = (detail.resource as { configFingerprint: string }).configFingerprint;
    const changed = await runAgentOperation({ operation: "update_session_configuration", sessionId,
      expectedConfigFingerprint: revision, config: { displayLabel: "合成检查点" } });
    expect(changed).toMatchObject({ resource: { config: { displayLabel: "合成检查点" }, duplicate: false } });
    await expect(runAgentOperation({ operation: "update_session_configuration", sessionId,
      expectedConfigFingerprint: revision, config: { displayLabel: "另一标签" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const current = await runAgentOperation({ operation: "get_session", sessionId });
    expect(current).toMatchObject({ resource: { displayLabel: "合成检查点" } });
    const currentRevision = (current.resource as { configFingerprint: string }).configFingerprint;
    expect(await runAgentOperation({ operation: "update_session_configuration", sessionId,
      expectedConfigFingerprint: currentRevision, config: { displayLabel: "合成检查点" } }))
      .toMatchObject({ resource: { duplicate: true } });
  });
});
