import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-errors";
import { agentAccessState } from "@/lib/agent-access";
import { agentCapabilities, AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const ST_AGENT_BIN = fileURLToPath(new URL("../../bin/st-agent.mjs", import.meta.url));
const TOKEN = "test-b108-agent-token-0123456789abcdef";
const M = "TEST-B108";

let server: Server;
let agentUrl = "";
let semesterId = "";
let c1Id = "";
let c2Id = "";
let s1c1Id = "";
let s2c1Id = "";
let s1c2Id = "";
let s2c2Id = "";
let zhangId = "";
let liId = "";
let wangId = "";
let q1Id = "";
let q2Id = "";
let planItemId = "";
let rewardId = "";

function cliCall(payload: unknown): Promise<{ code: number; data: Record<string, unknown>; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ST_AGENT_BIN, "call"], {
      env: {
        ...process.env,
        STUDENT_TRACK_AGENT_URL: agentUrl,
        STUDENT_TRACK_AGENT_TOKEN: TOKEN,
        STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.stdin.end(JSON.stringify(payload));
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ code: code ?? 1, data: stdout.trim() ? JSON.parse(stdout) as Record<string, unknown> : {}, stderr });
    });
  });
}

async function callFrozen<T = Record<string, unknown>>(payload: unknown): Promise<T> {
  const res = await cliCall(payload);
  expect(res.code, `st-agent failed: ${res.stderr} ${JSON.stringify(res.data)}`).toBe(0);
  return res.data.resource as T;
}

beforeAll(async () => {
  vi.stubEnv("STUDENT_TRACK_AGENT_ENABLED", "1");
  vi.stubEnv("STUDENT_TRACK_AGENT_TOKEN", TOKEN);

  server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const access = agentAccessState(req.headers.authorization ?? null);
      if (access !== "allowed") {
        res.statusCode = access === "disabled" ? 404 : 401;
        res.end(JSON.stringify({ state: "blocked", error: { code: access } }));
        return;
      }
      if (req.method === "GET") {
        res.end(JSON.stringify(agentCapabilities));
        return;
      }
      if (req.headers["x-st-agent-data-disclosure"] !== "acknowledged") {
        res.statusCode = 400;
        res.end(JSON.stringify({ state: "blocked", error: { code: "disclosure_required" } }));
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const parsed = AgentOperationSchema.parse(JSON.parse(raw));
      res.end(JSON.stringify(await runAgentOperation(parsed)));
    } catch (err) {
      res.statusCode = err instanceof ApiError ? err.status : 400;
      res.end(JSON.stringify({ state: "blocked", error: { code: err instanceof ApiError ? err.code : "invalid_request", message: err instanceof Error ? err.message : String(err) } }));
    }
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("missing loopback port");
  agentUrl = `http://127.0.0.1:${addr.port}/api/agent/v1`;

  const sem = await prisma.semester.create({ data: { name: `${M}-SEM`, startDate: "2096-01-01", endDate: "2096-12-31" } });
  semesterId = sem.id;
  const [c1, c2] = await Promise.all([
    prisma.class.create({ data: { semesterId, code: `${M}-C1`, name: "合成一班" } }),
    prisma.class.create({ data: { semesterId, code: `${M}-C2`, name: "合成二班" } }),
  ]);
  [c1Id, c2Id] = [c1.id, c2.id];

  const [s1c1, s2c1, s1c2, s2c2] = await Promise.all([
    prisma.classSession.create({ data: { semesterId, classId: c1Id, code: "2096050101", date: "2096-05-01", semesterNumber: 1, lessonNumber: 1 } }),
    prisma.classSession.create({ data: { semesterId, classId: c1Id, code: "2096050801", date: "2096-05-08", semesterNumber: 2, lessonNumber: 2 } }),
    prisma.classSession.create({ data: { semesterId, classId: c2Id, code: "2096050102", date: "2096-05-01", semesterNumber: 1, lessonNumber: 1 } }),
    prisma.classSession.create({ data: { semesterId, classId: c2Id, code: "2096050802", date: "2096-05-08", semesterNumber: 2, lessonNumber: 2 } }),
  ]);
  [s1c1Id, s2c1Id, s1c2Id, s2c2Id] = [s1c1.id, s2c1.id, s1c2.id, s2c2.id];

  const mkStudent = (name: string, code: string, classId: string) =>
    prisma.student.create({ data: { name, studentId: code, gender: "男", enrollments: { create: { semesterId, classId, rosterStatus: "ACTIVE" } } } });
  const [stZ, stL, stW] = await Promise.all([
    mkStudent("张三", `${M}-Z`, c1Id),
    mkStudent("李四", `${M}-L`, c2Id),
    mkStudent("王五", `${M}-W`, c1Id),
  ]);
  [zhangId, liId, wangId] = [stZ.id, stL.id, stW.id];

  const q1 = await prisma.question.create({ data: { subject: "chemistry", level: "L2" } });
  const q2 = await prisma.question.create({ data: { subject: "chemistry", level: "L2" } });
  [q1Id, q2Id] = [q1.id, q2.id];
  const [v1, v2] = await Promise.all([
    prisma.questionVersion.create({ data: { questionId: q1Id, versionNumber: 1, changeKind: "initial_capture", stemText: "合成第1题：氧化还原配平", createdBy: "teacher" } }),
    prisma.questionVersion.create({ data: { questionId: q2Id, versionNumber: 1, changeKind: "initial_capture", stemText: "合成第2题：离子共存判断", createdBy: "teacher" } }),
  ]);
  await Promise.all([
    prisma.question.update({ where: { id: q1Id }, data: { currentVersionId: v1.id } }),
    prisma.question.update({ where: { id: q2Id }, data: { currentVersionId: v2.id } }),
  ]);

  await prisma.studentQuestionResponse.createMany({
    data: [
      { idempotencyKey: `${M}-r1`, questionId: q1Id, questionVersionId: v1.id, studentId: zhangId, classId: c1Id, sessionId: s1c1Id, occurredAt: "2096-05-01", submissionStatus: "submitted", assistLevel: "prompted", outcome: "correct", classification: "prompted_correct", initialAnswerText: "误写沉淀" },
      { idempotencyKey: `${M}-r2`, questionId: q2Id, questionVersionId: v2.id, studentId: zhangId, classId: c1Id, sessionId: s1c1Id, occurredAt: "2096-05-01", submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", classification: "independent_correct", initialAnswerText: "直接写对" },
      { idempotencyKey: `${M}-r3`, questionId: q1Id, questionVersionId: v1.id, studentId: wangId, classId: c1Id, sessionId: s1c1Id, occurredAt: "2096-05-01", submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", classification: "independent_correct", initialAnswerText: "配平正确" },
      { idempotencyKey: `${M}-r4`, questionId: q2Id, questionVersionId: v2.id, studentId: wangId, classId: c1Id, sessionId: s1c1Id, occurredAt: "2096-05-01", submissionStatus: "missing", assistLevel: "unknown", outcome: "ungraded", classification: "missing" },
      { idempotencyKey: `${M}-r5`, questionId: q1Id, questionVersionId: v1.id, studentId: liId, classId: c2Id, sessionId: s1c2Id, occurredAt: "2096-05-01", submissionStatus: "submitted", assistLevel: "prompted", outcome: "correct", classification: "prompted_correct", initialAnswerText: "漏配平" },
      { idempotencyKey: `${M}-r6`, questionId: q2Id, questionVersionId: v2.id, studentId: liId, classId: c2Id, sessionId: s1c2Id, occurredAt: "2096-05-01", submissionStatus: "submitted", assistLevel: "prompted", outcome: "correct", classification: "prompted_correct", initialAnswerText: "条件漏写" },
      { idempotencyKey: `${M}-r7`, questionId: q1Id, questionVersionId: v1.id, studentId: zhangId, classId: c1Id, sessionId: s2c1Id, occurredAt: "2096-05-08", submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", classification: "independent_correct", initialAnswerText: "独立配平" },
      { idempotencyKey: `${M}-r8`, questionId: q2Id, questionVersionId: v2.id, studentId: zhangId, classId: c1Id, sessionId: s2c1Id, occurredAt: "2096-05-08", submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", classification: "independent_correct", initialAnswerText: "判断准确" },
      { idempotencyKey: `${M}-r9`, questionId: q1Id, questionVersionId: v1.id, studentId: wangId, classId: c1Id, sessionId: s2c1Id, occurredAt: "2096-05-08", submissionStatus: "submitted", assistLevel: "prompted", outcome: "correct", classification: "prompted_correct", initialAnswerText: "系数写反" },
      { idempotencyKey: `${M}-r10`, questionId: q2Id, questionVersionId: v2.id, studentId: wangId, classId: c1Id, sessionId: s2c1Id, occurredAt: "2096-05-08", submissionStatus: "missing", assistLevel: "unknown", outcome: "ungraded", classification: "missing" },
      { idempotencyKey: `${M}-r11`, questionId: q1Id, questionVersionId: v1.id, studentId: liId, classId: c2Id, sessionId: s2c2Id, occurredAt: "2096-05-08", submissionStatus: "submitted", assistLevel: "independent", outcome: "correct", classification: "independent_correct", initialAnswerText: "独立完成" },
    ],
  });

  const cZhang = await prisma.teachingCommitment.create({ data: { sourceKey: `${M}-CM-Z`, studentId: zhangId, action: "重做氧化还原配平题", dueDate: "2096-05-12" } });
  await prisma.commitmentMilestone.create({ data: { commitmentId: cZhang.id, stage: "generated", reference: "gen-z-1" } });
  await prisma.teachingCommitment.create({ data: { sourceKey: `${M}-CM-W`, studentId: wangId, action: "补交第2题订正", dueDate: "2096-05-15" } });
  const cLi = await prisma.teachingCommitment.create({ data: { sourceKey: `${M}-CM-L`, studentId: liId, action: "背诵元素周期律口诀", dueDate: "2096-05-10" } });
  await prisma.commitmentMilestone.create({ data: { commitmentId: cLi.id, stage: "answered", reference: "ans-l-1" } });

  await prisma.stepElementEncounter.createMany({
    data: [
      { sessionId: s1c1Id, studentId: zhangId, encounterId: `${M}-E1`, elementNumber: 79, elementSymbol: "Au", elementName: "金", action: "marked", occurredAt: "2096-05-01T09:15:00Z", knowledgePointName: "氧化还原" },
      { sessionId: s1c2Id, studentId: liId, encounterId: `${M}-E2`, elementNumber: 29, elementSymbol: "Cu", elementName: "铜", action: "marked", occurredAt: "2096-05-01T09:25:00Z", knowledgePointName: "元素周期律" },
    ],
  });

  const [set1, set2] = await Promise.all([
    prisma.rewardSettlement.create({ data: { classId: c1Id, period: "2096-05", ruleVersion: "v1", ruleSnapshot: "{}", previewHash: `${M}-H1` } }),
    prisma.rewardSettlement.create({ data: { classId: c2Id, period: "2096-05", ruleVersion: "v1", ruleSnapshot: "{}", previewHash: `${M}-H2` } }),
  ]);
  const rZ = await prisma.rewardEntry.create({ data: { settlementId: set1.id, studentId: zhangId, period: "2096-05", sourceKey: `${M}-RW-Z`, ruleSnapshot: "{}", points: 5 } });
  rewardId = rZ.id;
  const rL = await prisma.rewardEntry.create({ data: { settlementId: set2.id, studentId: liId, period: "2096-05", sourceKey: `${M}-RW-L`, ruleSnapshot: "{}", points: 5 } });
  await prisma.rewardEntry.create({ data: { settlementId: set2.id, studentId: liId, period: "2096-05", sourceKey: `${M}-RW-L-REV`, ruleSnapshot: "{}", points: -5, reversalOf: rL.id } });

  await prisma.communicationPreference.create({
    data: { studentId: zhangId, confirmedAt: new Date(), preferenceSnapshot: JSON.stringify({ version: 1, length: "short", deliveryChannel: "text", phoneContact: "accepted", evidence: "teacher_conclusion", terminology: "plain", familyParticipation: "inform_only", frequency: "stage_only" }) },
  });
  await prisma.teachingMemory.createMany({
    data: [
      { scopeType: "student", scopeId: zhangId, semesterKey: "long-term", memoryTier: "long-term", status: "confirmed", content: "需要分步提示实验现象", sourceFingerprint: `${M}-TM1`, confirmedAt: new Date() },
      { scopeType: "class", scopeId: c1Id, semesterKey: semesterId, semesterId, memoryTier: "semester", status: "confirmed", content: "一班重点强化方程式配平", sourceFingerprint: `${M}-TM2`, confirmedAt: new Date() },
      { scopeType: "student", scopeId: zhangId, semesterKey: semesterId, semesterId, memoryTier: "semester", status: "draft", content: "未确认草稿不得暴露", sourceFingerprint: `${M}-TM3` },
    ],
  });

  await prisma.sessionRecording.createMany({
    data: [
      { sessionId: s1c1Id, transferId: `${M}-REC-1`, revision: 1, totalSegments: 1, receivedSegments: 1, status: "transcribed" },
      { sessionId: s2c1Id, transferId: `${M}-REC-2`, revision: 1, totalSegments: 1, receivedSegments: 1, status: "failed", processingErrorCode: "asr_timeout" },
      { sessionId: s1c2Id, transferId: `${M}-REC-3`, revision: 1, totalSegments: 1, receivedSegments: 1, status: "transcribed" },
    ],
  });
  await prisma.event.createMany({
    data: [
      { sessionId: s1c1Id, studentId: zhangId, type: "课堂表现", description: "张三主动板演氧化还原配平", rawText: "合成课堂记录" },
      { sessionId: s1c2Id, studentId: liId, type: "课堂表现", description: "李四完成元素卡互动", rawText: "合成课堂记录" },
    ],
  });

  const plan = await prisma.feedbackPlan.create({
    data: {
      type: "event_micro", outputRequirement: "合成交接", status: "draft", semesterId, classId: c1Id, sessionId: s1c1Id, inputFingerprint: `${M}-FP`,
      items: { create: { studentId: zhangId, classId: c1Id, sessionId: s1c1Id, itemRevision: 2, finalText: "合成修订稿" } },
    },
    include: { items: true },
  });
  planItemId = plan.items[0]!.id;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.agentCheckpoint.deleteMany({ where: { jobId: { startsWith: M } } });
  await prisma.teachingMemory.deleteMany({ where: { scopeId: { in: [zhangId, c1Id] } } });
  await prisma.communicationPreference.deleteMany({ where: { studentId: zhangId } });
  await prisma.rewardEntry.deleteMany({ where: { studentId: { in: [zhangId, liId] }, reversalOf: { not: null } } });
  await prisma.rewardEntry.deleteMany({ where: { studentId: { in: [zhangId, liId] } } });
  await prisma.rewardSettlement.deleteMany({ where: { classId: { in: [c1Id, c2Id] } } });
  await prisma.teachingCommitment.deleteMany({ where: { studentId: { in: [zhangId, liId, wangId] } } });
  await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: [q1Id, q2Id] } } });
  await prisma.question.deleteMany({ where: { id: { in: [q1Id, q2Id] } } });
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.stepElementEncounter.deleteMany({ where: { sessionId: { in: [s1c1Id, s1c2Id] } } });
  await prisma.sessionRecording.deleteMany({ where: { sessionId: { in: [s1c1Id, s2c1Id, s1c2Id, s2c2Id] } } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.student.deleteMany({ where: { id: { in: [zhangId, liId, wangId] } } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("Beta 1 Frozen-Interface Handoff (B1-05) & Blind Cross-Session Queries (B1-08)", () => {
  it("B1-05: hands off across 2 separate bin/st-agent.mjs child processes, reconciles verify_receipt & rejects stale revision 1", async () => {
    const jobId = `${M}-HANDOFF-01`;
    const planId = (await prisma.feedbackPlanItem.findUniqueOrThrow({ where: { id: planItemId }, select: { planId: true } })).planId;

    // Host 1 child process: saves checkpoint rev 1 with verify_receipt + student/class scope
    const host1Save = await callFrozen<{ jobId: string; revision: number }>({
      operation: "save_checkpoint", jobId, requestKey: `${M}-H1-REV1`, expectedRevision: 0,
      snapshot: {
        goal: "跨宿主交接：核验课后反馈与奖励状态", studentIds: [zhangId], sessionIds: [s1c1Id], planIds: [planId],
        results: [
          { ref: planItemId, kind: "feedback_item", version: "1", status: "verify_receipt" },
          { ref: rewardId, kind: "reward", version: "1", status: "completed" },
        ],
        questions: ["确认张三第2版反馈正文"], next: ["复核后保存对账修订"],
      },
    });
    expect(host1Save).toMatchObject({ jobId, revision: 1 });

    // Host 2 separate child process (zero prior context): discovers checkpoint via list_checkpoints + get_checkpoint
    const list = await callFrozen<Array<{ jobId: string; goal: string; revision: number }>>({ operation: "list_checkpoints", limit: 10 });
    expect(list.find((c) => c.jobId === jobId)).toMatchObject({ revision: 1, goal: "跨宿主交接：核验课后反馈与奖励状态" });

    const cp = await callFrozen<{
      revision: number;
      verifyBeforeRetry: string[];
      students: Array<{ id: string; communicationPreference: { preferenceSnapshot: string } | null; teachingMemory: Array<{ content: string }> }>;
      teachingMemory: Array<{ content: string; status: string }>;
      reconciliation: Array<{ ref: string; changed: boolean; verify: boolean }>;
    }>({ operation: "get_checkpoint", jobId });
    expect(cp.revision).toBe(1);
    expect(cp.verifyBeforeRetry).toContain(planItemId);
    expect(cp.reconciliation.find((r) => r.ref === planItemId)).toMatchObject({ changed: true, verify: true });
    expect(cp.students[0]?.communicationPreference).toBeTruthy();
    expect(cp.teachingMemory.map((m) => m.content)).toEqual(expect.arrayContaining(["需要分步提示实验现象", "一班重点强化方程式配平"]));
    expect(cp.teachingMemory.map((m) => m.content)).not.toContain("未确认草稿不得暴露");

    // Host 2 reconciles at expectedRevision 1 -> revision 2
    const host2Reconcile = await callFrozen<{ jobId: string; revision: number }>({
      operation: "save_checkpoint", jobId, requestKey: `${M}-H2-REV2`, expectedRevision: 1,
      snapshot: {
        goal: "跨宿主交接：已完成核验与偏好确认", studentIds: [zhangId], sessionIds: [s1c1Id], planIds: [planId],
        results: [
          { ref: planItemId, kind: "feedback_item", version: "2", status: "completed" },
          { ref: rewardId, kind: "reward", version: "1", status: "completed" },
        ],
        questions: [], next: ["等待教师人工审批"],
      },
    });
    expect(host2Reconcile.revision).toBe(2);

    // Host 1 late write at stale expectedRevision 1 is rejected with 409 conflict
    const staleWrite = await cliCall({
      operation: "save_checkpoint", jobId, requestKey: `${M}-H1-STALE`, expectedRevision: 1,
      snapshot: {
        goal: "迟到宿主覆盖尝试", studentIds: [zhangId], sessionIds: [s1c1Id], planIds: [planId],
        results: [], questions: [], next: [],
      },
    });
    expect(staleWrite.code).toBe(1);
    expect(staleWrite.data).toMatchObject({ state: "blocked", error: { code: "conflict" } });
    const latest = await callFrozen<{ revision: number }>({ operation: "get_checkpoint", jobId });
    expect(latest.revision).toBe(2);
  });

  it("B1-08: answers 2 unscripted cross-session analytical questions strictly via frozen CLI operations with explicit gap callouts", async () => {
    const sessRes = await callFrozen<{ sessions: Array<{ id: string; classId: string; date: string; semesterNumber: number }> }>({
      operation: "list_sessions", semesterId,
    });
    const round1Ids = sessRes.sessions.filter((s) => s.semesterNumber === 1).map((s) => s.id);
    const round2Ids = sessRes.sessions.filter((s) => s.semesterNumber === 2).map((s) => s.id);
    expect(round1Ids).toHaveLength(2);
    expect(round2Ids).toHaveLength(2);

    // Question 1: Compare Session 1 vs Session 2 across both classes — independent vs prompted_correct, plus missing/uncollected gaps & recording gaps
    const [m1, m2, q1Detail, q2Detail, colStatus] = await Promise.all([
      callFrozen<{ rows: Array<{ studentId: string; studentName: string; cells: Record<string, { classification: string; submissionStatus: string }> }>; summary: { independentCorrectRateBySubmitted: { display: string }; independentCorrectRateByAssigned: { display: string }; classificationCounts: Record<string, number> } }>({
        operation: "get_question_matrix", semesterId, sessionIds: round1Ids, questionIds: [q1Id, q2Id],
      }),
      callFrozen<{ rows: Array<{ studentId: string; studentName: string; cells: Record<string, { classification: string; submissionStatus: string }> }>; summary: { independentCorrectRateBySubmitted: { display: string }; independentCorrectRateByAssigned: { display: string }; classificationCounts: Record<string, number> } }>({
        operation: "get_question_matrix", semesterId, sessionIds: round2Ids, questionIds: [q1Id, q2Id],
      }),
      callFrozen<{ question: { id: string }; responses: unknown[] }>({ operation: "get_question_detail", questionId: q1Id }),
      callFrozen<{ question: { id: string }; responses: unknown[] }>({ operation: "get_question_detail", questionId: q2Id }),
      callFrozen<Array<{ id: string; recordings: Array<{ status: string; processingErrorCode: string | null }> }>>({
        operation: "get_collection_status", sessionIds: [s1c1Id, s2c1Id, s1c2Id, s2c2Id],
      }),
    ]);

    expect(q1Detail.responses).toHaveLength(6);
    expect(q2Detail.responses).toHaveLength(5);
    expect(m1.summary.independentCorrectRateBySubmitted.display).toBe("2/5");
    expect(m1.summary.independentCorrectRateByAssigned.display).toBe("2/6");
    expect(m1.summary.classificationCounts.prompted_correct).toBe(3);
    expect(m1.summary.classificationCounts.missing).toBe(1);

    expect(m2.summary.independentCorrectRateBySubmitted.display).toBe("3/4");
    expect(m2.summary.independentCorrectRateByAssigned.display).toBe("3/5");
    expect(m2.summary.classificationCounts.prompted_correct).toBe(1);
    expect(m2.summary.classificationCounts.missing).toBe(1);

    // Explicit response gaps: 王五 missing q2 in both sessions; 李四 not_collected q2 in Session 2
    const wangR2 = m2.rows.find((r) => r.studentId === wangId)!;
    const liR2 = m2.rows.find((r) => r.studentId === liId)!;
    expect(wangR2.cells[q2Id]?.classification).toBe("missing");
    expect(liR2.cells[q2Id]?.submissionStatus).toBe("not_collected");

    // Explicit recording gaps: s2c1 failed recording, s2c2 0 recordings
    const recGapBySession = Object.fromEntries(colStatus.map((s) => [s.id, s.recordings]));
    expect(recGapBySession[s2c1Id]?.[0]).toMatchObject({ status: "failed", processingErrorCode: "asr_timeout" });
    expect(recGapBySession[s2c2Id]).toEqual([]);

    // Question 2: Students who needed prompts across sessions + open/due commitments + STEP encounters + rewards + confirmed preferences + session facts
    const promptedStudents = [...new Set(
      [...m1.rows, ...m2.rows]
        .filter((row) => Object.values(row.cells).some((cell) => cell.classification === "prompted_correct"))
        .map((row) => row.studentId),
    )];
    expect(promptedStudents.sort()).toEqual([liId, wangId, zhangId].sort());

    const [dueCommitments, zhangComm, bundle1, bundle2, rwZ, rwL, prefs, facts1] = await Promise.all([
      callFrozen<Array<{ studentId: string; action: string; milestones: Array<{ stage: string }> }>>({ operation: "list_due_commitments", through: "2096-05-20" }),
      callFrozen<Array<{ studentId: string; action: string }>>({ operation: "list_commitments", studentId: zhangId }),
      callFrozen<{ bundle: { stepElementEncounters: Array<{ studentId: string; elementSymbol: string }> } }>({ operation: "get_step_session_bundle", sessionId: s1c1Id }),
      callFrozen<{ bundle: { stepElementEncounters: Array<{ studentId: string; elementSymbol: string }> } }>({ operation: "get_step_session_bundle", sessionId: s1c2Id }),
      callFrozen<{ balance: number; entries: unknown[] }>({ operation: "list_rewards", studentId: zhangId, period: "2096-05" }),
      callFrozen<{ balance: number; entries: unknown[] }>({ operation: "list_rewards", studentId: liId, period: "2096-05" }),
      callFrozen<{ communicationPreferences: Array<{ studentId: string }>; teachingMemory: Array<{ content: string }> }>({
        operation: "list_confirmed_preferences", studentIds: promptedStudents, classIds: [c1Id, c2Id],
      }),
      callFrozen<{ items: Array<{ studentId: string; description: string }> }>({ operation: "list_session_facts", sessionId: s1c1Id, kind: "events" }),
    ]);

    expect(dueCommitments.map((c) => c.studentId).sort()).toEqual([wangId, zhangId].sort());
    expect(zhangComm).toHaveLength(1);
    expect(bundle1.bundle.stepElementEncounters[0]).toMatchObject({ studentId: zhangId, elementSymbol: "Au" });
    expect(bundle2.bundle.stepElementEncounters[0]).toMatchObject({ studentId: liId, elementSymbol: "Cu" });
    expect(rwZ.balance).toBe(5);
    expect(rwL.balance).toBe(0);
    expect(rwL.entries).toHaveLength(2);
    expect(prefs.communicationPreferences.map((p) => p.studentId)).toEqual([zhangId]);
    expect(prefs.teachingMemory.map((m) => m.content)).toEqual(expect.arrayContaining(["需要分步提示实验现象", "一班重点强化方程式配平"]));
    expect(prefs.teachingMemory.map((m) => m.content)).not.toContain("未确认草稿不得暴露");
    expect(facts1.items[0]).toMatchObject({ studentId: zhangId, description: "张三主动板演氧化还原配平" });
  });
});
