import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/services/classroom-input-service", () => ({ createClassroomInputDraft: mocks.create }));

const marker = "test-agent-classroom-input";
let semesterId = "";
let classId = "";
let sessionCode = "";

beforeAll(async () => {
  const semester = await prisma.semester.create({ data: { name: marker, startDate: "2026-01-01", endDate: "2026-12-31" } });
  semesterId = semester.id;
  const klass = await prisma.class.create({ data: { semesterId, code: marker, name: "合成课堂录入班" } });
  classId = klass.id;
  const session = await prisma.classSession.create({ data: {
    semesterId, classId, code: marker, date: "2026-10-01", semesterNumber: 1, lessonNumber: 1,
  } });
  sessionCode = session.code;
  mocks.create.mockImplementation(async (input: { rawText: string; sessionCode: string; draftId: string }) => {
    const draft = await prisma.draftRecord.create({ data: {
      id: input.draftId, rawText: input.rawText, sessionCode: input.sessionCode,
      parsedResult: JSON.stringify({ students: [], alert_suggestion: "" }), status: "pending",
    } });
    return { draftId: draft.id, status: draft.status, corrections: [], warnings: [] };
  });
});

afterAll(async () => {
  await prisma.systemLog.deleteMany({ where: { action: "agent.parse_classroom_text" } });
  await prisma.draftRecord.deleteMany({ where: { sessionCode } });
  await prisma.classSession.deleteMany({ where: { code: sessionCode } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent classroom text input", () => {
  it("creates one reviewable draft and reuses it after an uncertain response", async () => {
    const { runAgentDraftOperation } = await import("@/services/agent-draft-service");
    const input = { operation: "parse_classroom_text" as const, sessionCode, requestKey: "classroom-input-key-001",
      rawText: "合成课堂记录：今天完成了复习。", teacherAcknowledgedExternalProcessing: true as const };
    const created = await runAgentDraftOperation(input);
    expect(created).toMatchObject({ state: "needs_attention", resource: { status: "pending", duplicate: false } });
    const replay = await runAgentDraftOperation(input);
    expect(replay).toMatchObject({ state: "needs_attention", resource: { status: "pending", duplicate: true } });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    await expect(runAgentDraftOperation({ ...input, rawText: "同一键下的另一份课堂记录" }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
  });
});
