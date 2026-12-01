import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { TEST_FIXTURE } from "../../scripts/test-fixture-data";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { persistObservationCandidates } from "@/services/teacher-observation-service";

const topicPrefix = "test-agent-observation-";
const observationIds: string[] = [];

beforeAll(async () => {
  for (const index of [1, 2]) {
    const [observation] = await persistObservationCandidates(prisma, [{
      studentId: TEST_FIXTURE.students[0].id,
      kind: "repeated-parent-concern",
      topic: `${topicPrefix}${index}`,
      title: `合成观察 ${index}`,
      evidenceSummary: "合成沟通证据。",
      communicationIds: ["test-communication-1"],
      relatedSessionId: TEST_FIXTURE.sessions[0].id,
    }], "test-agent-v1");
    observationIds.push(observation.id);
  }
});

afterAll(async () => {
  await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: null } });
  await prisma.systemLog.deleteMany({ where: { targetId: { in: observationIds } } });
  await prisma.teacherObservation.deleteMany({ where: { id: { in: observationIds } } });
});

describe("agent teacher observations", () => {
  it("pages visible evidence, guards revisions, and hides recycled scope", async () => {
    const first = await runAgentOperation({ operation: "list_observations", semesterId: TEST_FIXTURE.semester.id,
      classId: TEST_FIXTURE.class.id, studentIds: [TEST_FIXTURE.students[0].id], limit: 1 });
    const firstPage = first.resource as { observations: Array<{ id: string; student: { href?: string } }>; nextCursor: string };
    expect(firstPage.observations).toHaveLength(1);
    expect(firstPage.observations[0].student).not.toHaveProperty("href");
    const second = await runAgentOperation({ operation: "list_observations", semesterId: TEST_FIXTURE.semester.id,
      classId: TEST_FIXTURE.class.id, studentIds: [TEST_FIXTURE.students[0].id], limit: 1, cursor: firstPage.nextCursor });
    const secondPage = second.resource as { observations: Array<{ id: string }> };
    expect(new Set([firstPage.observations[0].id, secondPage.observations[0].id])).toEqual(new Set(observationIds));

    const detail = await runAgentOperation({ operation: "get_observation", observationId: observationIds[0] });
    const current = detail.resource as { statusChangedAt: string; status: string };
    expect(current.status).toBe("new");
    const input = { operation: "set_observation_status" as const, observationId: observationIds[0],
      status: "handled" as const, expectedStatusChangedAt: current.statusChangedAt };
    expect(await runAgentOperation(input)).toMatchObject({ resource: { status: "handled", duplicate: false } });
    await expect(runAgentOperation({ ...input, status: "ignored" })).rejects.toMatchObject({ status: 409, code: "conflict" });
    const updated = await runAgentOperation({ operation: "get_observation", observationId: observationIds[0] });
    const revision = (updated.resource as { statusChangedAt: string }).statusChangedAt;
    expect(await runAgentOperation({ ...input, expectedStatusChangedAt: revision })).toMatchObject({ resource: { duplicate: true } });

    await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: new Date() } });
    try {
      await expect(runAgentOperation({ operation: "get_observation", observationId: observationIds[0] }))
        .rejects.toMatchObject({ status: 409, code: "scope_in_recycle_bin" });
    } finally {
      await prisma.class.update({ where: { id: TEST_FIXTURE.class.id }, data: { deletedAt: null } });
    }
  });
});
