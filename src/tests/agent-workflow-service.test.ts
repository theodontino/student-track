import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const marker = "TEST-AGENT-ISSUE-BOUNDARY";
let semesterId = "";
let classId = "";
let runId = "";

beforeAll(async () => {
  const semester = await prisma.semester.create({ data: { name: marker, startDate: "2026-01-01", endDate: "2026-12-31" } });
  semesterId = semester.id;
  const klass = await prisma.class.create({ data: { semesterId, code: marker, name: "合成班" } });
  classId = klass.id;
  await prisma.classSession.create({ data: { semesterId, classId, code: marker, date: "2026-08-18", semesterNumber: 1, lessonNumber: 1 } });
  const run = await prisma.feedbackIntakeRun.create({ data: {
    sessionCode: marker, sourceFingerprint: marker, status: "needs_review",
    issues: JSON.stringify([{ id: "test-issue", code: "score_conflict", message: "合成评分冲突", severity: "requires_teacher", stage: "fact" }]),
  } });
  runId = run.id;
});

afterAll(async () => {
  await prisma.feedbackIntakeRun.deleteMany({ where: { sessionCode: marker } });
  await prisma.classSession.deleteMany({ where: { code: marker } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent fact confirmation boundary", () => {
  it("requires a disclosure assertion before scanning material through a configured model", async () => {
    await expect(runAgentOperation({ operation: "prepare_intake", sessionCode: marker, source: "inbox" }))
      .rejects.toMatchObject({ status: 400, code: "invalid_request" });
  });

  it("returns needs_attention and leaves a conflicting run untouched", async () => {
    const result = await runAgentOperation({ operation: "confirm_intake", runId, studentIds: ["test-student"] });
    expect(result).toMatchObject({ state: "needs_attention", resource: { run: { status: "needs_review", blockingIssueCount: 1 } } });
    const stored = await prisma.feedbackIntakeRun.findUniqueOrThrow({ where: { id: runId } });
    expect(stored.status).toBe("needs_review");
    expect(stored.appliedSummary).toBe("{}");
    expect(await prisma.systemLog.count({ where: { action: "agent.confirm_intake", targetId: runId } })).toBe(0);
  });
});
