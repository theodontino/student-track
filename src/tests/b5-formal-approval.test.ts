import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { experimentalRules } from "@/config/evaluation";
import { previewCandidate } from "@/services/evaluation/candidates";
import {
  registerFormalScoringRules,
  submitFormalAssessmentCandidate,
} from "@/services/evaluation/formal-assessment-service";
import {
  decideApprovalBatch,
  executeApprovedBatch,
  freezePersistedApprovalBatch,
} from "@/services/evaluation/formal-approval-service";

const P = "b5-apv-";
const TEACHER = { role: "teacher" as const, actorId: "teacher-main" };
const AGENT = { role: "agent" as const, actorId: "agent-worker" };

afterEach(async () => {
  await prisma.class.updateMany({ where: { id: { startsWith: P } }, data: { deletedAt: new Date() } });
  await prisma.semester.updateMany({ where: { id: { startsWith: P } }, data: { deletedAt: new Date() } });
});

describe("B5-03 frozen teacher approval batch & Agent execution gate", () => {
  it("blocks Agent freeze/self-approve, enforces hash match, executes approved assessment publish with partial invalidation, and guards external_send / wcg_prefill", async () => {
    const sem = await prisma.semester.create({
      data: { id: `${P}sem`, name: "B5 Approval Sem", startDate: "2026-09-01", endDate: "2027-01-31" },
    });
    const cls = await prisma.class.create({
      data: { id: `${P}cls`, code: `${P}CLS`, name: "B5 审批班", semesterId: sem.id },
    });
    const stu = await prisma.student.create({
      data: { id: `${P}stu`, studentId: `${P}S01`, name: "宋知行", gender: "男" },
    });
    await prisma.studentClassEnrollment.create({
      data: { semesterId: sem.id, classId: cls.id, studentId: stu.id },
    });
    const sess = await prisma.classSession.create({
      data: {
        id: `${P}sess`,
        code: `${P}SESS`,
        date: "2026-10-18",
        type: "REGULAR",
        semesterNumber: 1,
        semesterId: sem.id,
        classId: cls.id,
      },
    });
    const evt = await prisma.event.create({
      data: {
        id: `${P}evt`,
        sessionId: sess.id,
        studentId: stu.id,
        type: "课堂发言",
        description: "准确写出氧化还原配平步骤",
        rawText: "准确写出氧化还原配平步骤",
      },
    });

    const rule = await registerFormalScoringRules(prisma, {
      ...experimentalRules,
      version: "b5-apv-rule-1",
    });
    const access = { classIds: [cls.id], studentIds: [stu.id], semesterId: sem.id };
    const basis = await previewCandidate(
      prisma,
      { source: { kind: "event", id: evt.id }, rulesId: rule.id, dimension: "initiative" },
      access,
    );
    const cand = await submitFormalAssessmentCandidate(
      prisma,
      {
        source: { kind: "event", id: evt.id },
        rulesId: rule.id,
        dimension: "initiative",
        expectedRevision: basis.expectedRevision,
        expectedSourceHash: basis.expectedSourceHash,
        signedGrade: 4,
      },
      access,
    );

    const payload = {
      batchType: "assessment_publish",
      title: "十月课堂评价发布批次",
      createdBy: "agent-worker",
      items: [
        { itemId: "item-1", summary: "发布宋知行主动性评价", payload: { assessmentId: cand.id } },
        { itemId: "item-missing", summary: "已失效评价项", payload: { assessmentId: "non-existent-id" } },
      ],
    };

    // Agent cannot freeze
    await expect(freezePersistedApprovalBatch(prisma, payload, AGENT)).rejects.toThrow(/仅可信教师/);

    // Teacher freezes
    const frozen = await freezePersistedApprovalBatch(prisma, payload, TEACHER);
    expect(frozen.status).toBe("frozen");

    // SQLite trigger prevents tampering with frozen batchHash or deleting
    await expect(
      prisma.$executeRawUnsafe(`UPDATE ApprovalBatch SET title = 'tampered' WHERE id = '${frozen.id}'`),
    ).rejects.toThrow(/immutable frozen approval batch/);
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM ApprovalBatch WHERE id = '${frozen.id}'`),
    ).rejects.toThrow(/immutable frozen approval batch/);

    // Agent cannot execute before teacher approval
    await expect(
      executeApprovedBatch(prisma, {
        batchId: frozen.id,
        expectedBatchHash: frozen.batchHash,
        executionKey: `${P}exec-early`,
        actor: AGENT,
      }),
    ).rejects.toThrow(/尚未获教师批准/);

    // Agent cannot self-approve
    await expect(
      decideApprovalBatch(prisma, {
        batchId: frozen.id,
        decision: "approve",
        expectedBatchHash: frozen.batchHash,
        actor: AGENT,
      }),
    ).rejects.toThrow(/仅可信教师/);

    // Wrong batchHash blocked
    await expect(
      decideApprovalBatch(prisma, {
        batchId: frozen.id,
        decision: "approve",
        expectedBatchHash: "0".repeat(64),
        actor: TEACHER,
      }),
    ).rejects.toThrow(/哈希不匹配/);

    // Teacher approves -> Agent can now execute under gate -> partial invalidation handled
    await decideApprovalBatch(prisma, {
      batchId: frozen.id,
      decision: "approve",
      expectedBatchHash: frozen.batchHash,
      actor: TEACHER,
    });

    const exec = await executeApprovedBatch(prisma, {
      batchId: frozen.id,
      expectedBatchHash: frozen.batchHash,
      executionKey: `${P}exec-1`,
      actor: AGENT,
    });
    expect(exec.idempotentReplay).toBe(false);
    expect(exec.batch.status).toBe("partially_invalidated");
    expect(exec.results.find((r) => r.itemId === "item-1")?.status).toBe("executed");
    expect(exec.results.find((r) => r.itemId === "item-missing")?.status).toBe("invalidated");

    // Idempotent replay
    const execReplay = await executeApprovedBatch(prisma, {
      batchId: frozen.id,
      expectedBatchHash: frozen.batchHash,
      executionKey: `${P}exec-1`,
      actor: AGENT,
    });
    expect(execReplay.idempotentReplay).toBe(true);

    // external_send always requires_human_send; wcg_prefill always noSendOnly
    const sendBatch = await freezePersistedApprovalBatch(
      prisma,
      {
        batchType: "external_send",
        title: "家校反馈外发确认",
        createdBy: "agent-worker",
        items: [{ itemId: "msg-1", summary: "宋知行家长反馈", payload: { studentId: stu.id } }],
      },
      TEACHER,
    );
    expect(sendBatch.requiresHumanSend).toBe(true);
    await expect(executeApprovedBatch(prisma, {
      batchId: sendBatch.id, expectedBatchHash: sendBatch.batchHash,
      executionKey: `${P}exec-1`, actor: AGENT,
    })).rejects.toThrow("executionKey 已绑定");
    await decideApprovalBatch(prisma, {
      batchId: sendBatch.id,
      decision: "approve",
      expectedBatchHash: sendBatch.batchHash,
      actor: TEACHER,
    });
    const sendExec = await executeApprovedBatch(prisma, {
      batchId: sendBatch.id,
      expectedBatchHash: sendBatch.batchHash,
      executionKey: `${P}exec-send`,
      actor: AGENT,
    });
    expect(sendExec.results[0]?.status).toBe("requires_human_send");

    const wcgBatch = await freezePersistedApprovalBatch(
      prisma,
      {
        batchType: "wcg_prefill",
        title: "WCG 无发送草稿预填",
        createdBy: "agent-worker",
        items: [{ itemId: "wcg-1", summary: "预填宋知行反馈", payload: { studentId: stu.id } }],
      },
      TEACHER,
    );
    expect(wcgBatch.noSendOnly).toBe(true);
    await decideApprovalBatch(prisma, {
      batchId: wcgBatch.id,
      decision: "approve",
      expectedBatchHash: wcgBatch.batchHash,
      actor: TEACHER,
    });
    const wcgExec = await executeApprovedBatch(prisma, {
      batchId: wcgBatch.id,
      expectedBatchHash: wcgBatch.batchHash,
      executionKey: `${P}exec-wcg`,
      actor: AGENT,
    });
    expect(wcgExec.results[0]?.status).toBe("prefill_ready_no_send");

    const resetBatch = await freezePersistedApprovalBatch(prisma, {
      batchType: "element_reset", title: "合成清算批次",
      items: [{ itemId: "reset-1", summary: "合成清算", payload: {} }],
    }, TEACHER);
    await decideApprovalBatch(prisma, {
      batchId: resetBatch.id, decision: "approve", expectedBatchHash: resetBatch.batchHash, actor: TEACHER,
    });
    await expect(executeApprovedBatch(prisma, {
      batchId: resetBatch.id, expectedBatchHash: resetBatch.batchHash, executionKey: `${P}exec-reset`, actor: AGENT,
    })).rejects.toThrow("未执行任何清算");
    expect((await prisma.approvalBatch.findUniqueOrThrow({ where: { id: resetBatch.id } })).status).toBe("approved");
  });
});
