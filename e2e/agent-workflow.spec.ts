import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

const headers = { Authorization: "Bearer test-agent-token-0123456789abcdef0123456789" };

test("an external agent can recover one synthetic after-class workflow by stable IDs", async ({ request }) => {
  const endpoint = "/api/agent/v1";
  const call = async (data: Record<string, unknown>) => {
    const result = await request.post(endpoint, { headers, data });
    expect(result.ok(), JSON.stringify(await result.json())).toBeTruthy();
    return result.json();
  };

  expect((await request.get(endpoint)).status()).toBe(401);
  const catalog = await (await request.get(endpoint, { headers })).json();
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("prepare_intake");
  expect(catalog.outOfScope).toContain("send");

  const created = await request.post(`/api/semesters/${TEST_FIXTURE.semester.id}/session`, { data: {
    classId: TEST_FIXTURE.independentClass.id,
    date: "2026-08-18",
    requestKey: "test-agent-workflow-session-20260818",
    groupProgressIntent: { type: "independent" },
    commonMaterialLessonNumber: null,
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const session = await created.json() as { id: string; code: string };

  const semesters = await call({ operation: "list_semesters" });
  expect(semesters.resource.semesters.some((item: { id: string }) => item.id === TEST_FIXTURE.semester.id)).toBe(true);
  const work = await call({ operation: "list_work", semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id });
  expect(work.resource.sessions.some((item: { id: string; next: string }) => item.id === session.id && item.next === "prepare_intake")).toBe(true);

  const prepared = await call({ operation: "prepare_intake", sessionCode: session.code, source: "existing_facts" });
  expect(prepared.state).toBe("completed");
  const runId = prepared.resource.run.id as string;
  const replayed = await call({ operation: "prepare_intake", sessionCode: session.code, source: "existing_facts", runId });
  expect(replayed.resource.run.id).toBe(runId);
  expect(replayed.resource.duplicate).toBe(true);

  const confirmed = await call({ operation: "confirm_intake", runId, studentIds: [TEST_FIXTURE.independentStudent.id] });
  expect(confirmed.resource.run.scope.studentIds).toEqual([TEST_FIXTURE.independentStudent.id]);
  const duplicateConfirmation = await call({ operation: "confirm_intake", runId, studentIds: [TEST_FIXTURE.independentStudent.id] });
  expect(duplicateConfirmation.resource.duplicate).toBe(true);

  const planInput = {
    operation: "create_plan", runId, requestKey: "test-agent-workflow-plan-20260818",
    type: "event_micro", outputRequirement: "为合成学生写一条可复核的简短反馈，不添加没有证据的具体事件。", generationApproach: "free",
  };
  const [createdPlan, concurrentReplay] = await Promise.all([call(planInput), call(planInput)]);
  const planId = createdPlan.resource.id as string;
  expect(concurrentReplay.resource.id).toBe(planId);
  expect(createdPlan.resource.items.map((item: { studentId: string }) => item.studentId)).toEqual([TEST_FIXTURE.independentStudent.id]);
  expect((await call(planInput)).resource.id).toBe(planId);
  const changedReplay = await request.post(endpoint, { headers, data: { ...planInput, outputRequirement: "另一份合成要求" } });
  expect(changedReplay.status()).toBe(409);
  expect((await changedReplay.json()).error.code).toBe("conflict");

  const launched = await call({ operation: "start_generation", planId, expectedPlanRevision: createdPlan.resource.planRevision, teacherAcknowledgedExternalProcessing: true });
  expect(launched.resource.id).toBe(planId);
  await expect.poll(async () => {
    const result = await call({ operation: "get_plan", planId });
    return result.resource.items[0].status;
  }, { timeout: 30_000 }).toBe("needs_review");
  const progressOnly = await call({ operation: "get_plan", planId });
  expect(progressOnly.resource.items[0]).not.toHaveProperty("finalText");
  const current = await call({ operation: "get_plan", planId, includeText: true });
  expect(current.resource.id).toBe(planId);
  expect(current.resource.items[0].finalText).toBeTruthy();
  expect(current.state).toBe("needs_attention");
  expect(current.next).toContain("teacher_review");
  expect((await call({ operation: "start_generation", planId, teacherAcknowledgedExternalProcessing: true })).resource.duplicate).toBe(true);
  expect((await call({ operation: "continue_generation", planId, teacherAcknowledgedExternalProcessing: true })).resource.duplicate).toBe(true);

  const unsupported = await request.post(endpoint, { headers, data: { operation: "send", planId } });
  expect(unsupported.status()).toBe(400);
});
