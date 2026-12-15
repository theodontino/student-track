import { ApiError } from "@/lib/api-errors";
import type { AfterClassOp } from "@/lib/contracts/after-class-ops";
import { prisma } from "@/lib/prisma";
import { feedbackHistory, reviewFeedbackRecording } from "./feedback-recording-review-service";
import { assertClassAvailable, assertFeedbackPlanAvailable, assertSessionAvailable } from "./academic-scope-recycle-service";
import { prepareWeComPrefill } from "./feedback-export-service";
import { previewSettlement } from "./reward-settlement-service";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

type IntakeIssueLike = {
  id?: string;
  code?: string;
  message?: string;
  severity?: string;
  stage?: string;
  sourceName?: string;
  rosterHint?: string;
  reportedStudent?: { name?: string; studentId?: string };
  candidates?: Array<unknown>;
};

const PENDING_CLAIM_CODES = new Set([
  "student_mismatch",
  "student_identity_conflict",
  "assessment_needs_match",
  "assessment_student_mismatch",
  "assessment_identity_conflict",
  "step_student_mismatch",
]);

function isPendingClaimIssue(issue: IntakeIssueLike) {
  return issue.stage === "student" || (typeof issue.code === "string" && PENDING_CLAIM_CODES.has(issue.code));
}

function projectIntakeIssue(issue: IntakeIssueLike) {
  return {
    id: issue.id ?? "",
    code: issue.code ?? "unknown",
    message: issue.message ?? "",
    severity: issue.severity ?? "requires_teacher",
    ...(issue.stage ? { stage: issue.stage } : {}),
    ...(issue.sourceName ? { sourceName: issue.sourceName } : {}),
    ...(issue.rosterHint ? { rosterHint: issue.rosterHint } : {}),
    ...(issue.reportedStudent ? { reportedStudent: issue.reportedStudent } : {}),
    candidateCount: Array.isArray(issue.candidates) ? issue.candidates.length : 0,
  };
}

async function confirmedTeachingMemories(studentIds: string[], classIds: string[]) {
  const filters: Array<
    | { scopeType: "student"; scopeId: { in: string[] } }
    | { scopeType: "class"; scopeId: { in: string[] } }
  > = [];
  if (studentIds.length) filters.push({ scopeType: "student", scopeId: { in: studentIds } });
  if (classIds.length) filters.push({ scopeType: "class", scopeId: { in: classIds } });
  if (!filters.length) return [];
  const rows = await prisma.teachingMemory.findMany({
    where: { status: "confirmed", OR: filters },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      scopeType: true,
      scopeId: true,
      semesterKey: true,
      semesterId: true,
      memoryTier: true,
      status: true,
      content: true,
      effectiveThrough: true,
      confirmedAt: true,
      updatedAt: true,
    },
  });
  const semesterIds = [...new Set(rows.map((row) => row.semesterId).filter((id): id is string => Boolean(id)))];
  if (!semesterIds.length) return rows;
  const activeSemesters = await prisma.semester.findMany({
    where: { id: { in: semesterIds }, deletedAt: null },
    select: { id: true },
  });
  const activeSet = new Set(activeSemesters.map((semester) => semester.id));
  return rows.filter((row) => !row.semesterId || activeSet.has(row.semesterId));
}

function conflict(): never {
  throw new ApiError("版本或来源内容已变化，请读取当前记录后核对", 409, "conflict", false);
}

function missing(): never {
  throw new ApiError("未找到对应记录", 404, "not_found", false);
}

async function collection(sessionIds: string[]) {
  const sessions = await prisma.classSession.findMany({
    where: { id: { in: sessionIds } },
    select: {
      id: true, classId: true, code: true,
      feedbackIntakeRuns: { select: { id: true, status: true, issues: true, appliedSummary: true, updatedAt: true }, orderBy: { createdAt: "desc" } },
      recordings: { select: { id: true, status: true, processingErrorCode: true, revision: true } },
      stepBridgeTransfers: { where: { direction: "from_step" }, select: { id: true, status: true } },
      _count: { select: { events: true, sessionMetrics: true, attendances: true,
        stepElementEncounters: { where: { deletedAt: null } } } },
    },
  });
  return Promise.all(sessionIds.map(async sessionId => {
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return { sessionId, status: "not_found" };
    await assertSessionAvailable(sessionId);
    const { _count, feedbackIntakeRuns, ...rest } = session;
    const runs = feedbackIntakeRuns.map((run) => {
      const rawIssues = parseJson<IntakeIssueLike[]>(run.issues, []);
      const summary = parseJson<{ pendingClaims?: IntakeIssueLike[] }>(run.appliedSummary, {});
      const isolatedClaims = Array.isArray(summary.pendingClaims) ? summary.pendingClaims : [];
      const seenIds = new Set<string>();
      const mergedIssues = [...rawIssues, ...isolatedClaims]
        .filter((issue) => {
          const key = issue.id || `${issue.code ?? ""}:${issue.sourceName ?? ""}:${issue.message ?? ""}`;
          if (seenIds.has(key)) return false;
          seenIds.add(key);
          return true;
        })
        .map(projectIntakeIssue);
      const pendingClaimCount = mergedIssues.filter(isPendingClaimIssue).length;
      return {
        id: run.id,
        status: run.status,
        issueCount: mergedIssues.length,
        pendingClaimCount,
        issues: mergedIssues,
        updatedAt: run.updatedAt,
      };
    });
    const latestRun = runs[0] ?? null;
    return {
      ...rest,
      intake: {
        latestRunId: latestRun?.id ?? null,
        status: latestRun?.status ?? null,
        issueCount: latestRun?.issueCount ?? 0,
        pendingClaimCount: latestRun?.pendingClaimCount ?? 0,
        issues: latestRun?.issues ?? [],
      },
      assessments: { runs, metrics: _count.sessionMetrics },
      observations: { events: _count.events, contacts: _count.stepElementEncounters, attendance: _count.attendances },
    };
  }));
}

async function checkpoint(input: Extract<AfterClassOp, { operation: "save_checkpoint" }>) {
  const { jobId, expectedRevision, requestKey } = input;
  if (/^lesson(-review)?:/i.test(jobId)) conflict();
  const snapshot = JSON.stringify(input.snapshot);
  return prisma.$transaction(async tx => {
    const prior = await tx.agentCheckpoint.findUnique({ where: { jobId_requestKey: { jobId, requestKey } } });
    if (prior) {
      if (prior.snapshot !== snapshot || prior.revision !== expectedRevision + 1) conflict();
      return { jobId, revision: prior.revision, duplicate: true };
    }
    const latest = await tx.agentCheckpoint.findFirst({ where: { jobId }, orderBy: { revision: "desc" } });
    if ((latest?.revision ?? 0) !== expectedRevision) conflict();
    const revision = expectedRevision + 1;
    await tx.agentCheckpoint.create({ data: { jobId, requestKey, revision, snapshot } });
    return { jobId, revision, duplicate: false };
  });
}

async function resume(jobId: string, revision?: number) {
  if (/^lesson(-review)?:/i.test(jobId)) missing();
  const row = await prisma.agentCheckpoint.findFirst({ where: { jobId, revision }, orderBy: { revision: "desc" } });
  if (!row) missing();
  const snapshot: Extract<AfterClassOp, { operation: "save_checkpoint" }>["snapshot"] = JSON.parse(row.snapshot);
  const [rawStudents, checkpointSessions] = await Promise.all([
    prisma.student.findMany({
      where: { id: { in: snapshot.studentIds } },
      select: { id: true, communicationPreference: { select: { preferenceSnapshot: true, confirmedAt: true } } },
    }),
    snapshot.sessionIds.length
      ? prisma.classSession.findMany({
          where: { id: { in: snapshot.sessionIds }, semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }] },
          select: { id: true, classId: true },
        })
      : Promise.resolve([]),
  ]);
  const sessionClassIds = [...new Set(checkpointSessions.map((s) => s.classId).filter((id): id is string => Boolean(id)))];
  const teachingMemory = await confirmedTeachingMemories(snapshot.studentIds, sessionClassIds);
  const students = rawStudents.map((student) => ({
    ...student,
    teachingMemory: teachingMemory.filter((memory) => memory.scopeType === "student" && memory.scopeId === student.id),
  }));
  const plans = await prisma.feedbackPlan.findMany({
    where: { id: { in: snapshot.planIds }, archivedAt: null },
    select: { id: true, planRevision: true, items: {
      where: { studentId: { in: snapshot.studentIds } },
      select: { id: true, studentId: true, itemRevision: true, status: true, reviewMode: true, finalTextHash: true },
    } },
  });
  const refs = (kind: "commitment" | "response" | "reward" | "recording") =>
    snapshot.results.filter(r => r.kind === kind).map(r => r.ref);
  const scoped = { studentId: { in: snapshot.studentIds } };
  const [commitments, responses, rewards, recordings] = await Promise.all([
    prisma.teachingCommitment.findMany({
      where: { ...scoped, id: { in: refs("commitment") } },
      select: { id: true, studentId: true, dueDate: true, milestones: { select: { stage: true, reference: true } } },
    }),
    prisma.studentQuestionResponse.findMany({
      where: { ...scoped, id: { in: refs("response") } },
      select: { id: true, studentId: true, questionVersionId: true, submissionStatus: true },
    }),
    prisma.rewardEntry.findMany({
      where: { ...scoped, OR: [{ id: { in: refs("reward") } }, { reversalOf: { in: refs("reward") } }] },
      select: { id: true, studentId: true, points: true, reversalOf: true },
    }),
    prisma.sessionRecording.findMany({
      where: { id: { in: refs("recording") }, sessionId: { in: snapshot.sessionIds } },
      select: { id: true, sessionId: true, status: true, revision: true },
    }),
  ]);
  const items = plans.flatMap(p => p.items);
  const reconciliation = snapshot.results.map(({ kind, ref, version, status }) => {
    const match = {
      feedback_item: () => items.find(i => i.id === ref),
      commitment: () => commitments.find(c => c.id === ref),
      recording: () => recordings.find(r => r.id === ref),
      reward: () => rewards.find(r => r.id === ref),
      response: () => responses.find(r => r.id === ref),
      external: () => undefined,
    }[kind ?? "external"]();
    const currentVersion = match && ("itemRevision" in match ? String(match.itemRevision)
      : "revision" in match ? String(match.revision)
        : "questionVersionId" in match ? match.questionVersionId : undefined);
    const changed = currentVersion !== undefined && currentVersion !== version;
    const reversed = kind === "reward" && rewards.some(r => r.reversalOf === ref);
    const verify = status === "verify_receipt" || changed || reversed || Boolean(kind && kind !== "external" && !match);
    return { ref, kind, current: match ?? null, changed, reversed, verify };
  });
  return { jobId, revision: row.revision, snapshot, students, teachingMemory, plans, reconciliation,
    verifyBeforeRetry: reconciliation.filter(r => r.verify).map(r => r.ref) };
}

async function execute(input: AfterClassOp) {
  switch (input.operation) {
    case "get_feedback_history": return feedbackHistory(input);
    case "review_feedback_recording": return reviewFeedbackRecording(input);
    case "list_due_commitments": {
      if (input.classId) await assertClassAvailable(input.classId);
      return prisma.teachingCommitment.findMany({
        where: { dueDate: { lte: input.through }, milestones: { none: { stage: "answered" } },
          ...(input.classId ? { student: { enrollments: { some: { classId: input.classId, rosterStatus: "ACTIVE" } } } } : {}) },
        include: { student: { select: { name: true } }, milestones: true },
        orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: input.limit ?? 50, skip: input.offset ?? 0,
      });
    }
    case "correct_step_encounter": {
      const { sessionId, encounterId, studentId, knowledgePointName } = input;
      return prisma.$transaction(async tx => {
        await assertSessionAvailable(sessionId, tx);
        const row = await tx.stepElementEncounter.findUnique({
          where: { sessionId_encounterId: { sessionId, encounterId } },
          include: { session: { select: { classId: true, semesterId: true } } },
        });
        if (!row || row.deletedAt || !row.session.classId) missing();
        if (row.sourceRevision !== input.expectedSourceRevision) conflict();
        if (row.studentId === studentId && row.knowledgePointName === knowledgePointName &&
            row.teacherRevision === input.expectedTeacherRevision + 1) {
          return { encounterId, teacherRevision: row.teacherRevision, duplicate: true };
        }
        if (row.teacherRevision !== input.expectedTeacherRevision) conflict();
        const member = studentId ? await tx.studentClassEnrollment.findFirst({
          where: { studentId, classId: row.session.classId, semesterId: row.session.semesterId },
          select: { student: { select: { studentId: true, name: true } } },
        }) : null;
        if (studentId && !member) missing();
        const history = JSON.parse(row.teacherEditHistory);
        history.push({ studentId: row.studentId, knowledgePointName: row.knowledgePointName,
          revision: row.teacherRevision, changedAt: new Date().toISOString() });
        const saved = await tx.stepElementEncounter.updateMany({
          where: { id: row.id, teacherRevision: row.teacherRevision, sourceRevision: row.sourceRevision },
          data: { studentId, knowledgePointName, studentNumber: member?.student.studentId ?? null,
            studentName: member?.student.name ?? null, teacherRevision: { increment: 1 },
            teacherEditHistory: JSON.stringify(history) },
        });
        if (!saved.count) conflict();
        return { encounterId, teacherRevision: row.teacherRevision + 1, duplicate: false };
      });
    }
    case "get_card_history": {
      await assertSessionAvailable(input.sessionId);
      const where = { sessionId: input.sessionId, studentId: input.studentId };
      const assignments = await prisma.stepCardAssignment.findMany({ where, orderBy: { assignedAt: "asc" } });
      const encounters = await prisma.stepElementEncounter.findMany({
        where: { ...where, deletedAt: null }, orderBy: { occurredAt: "asc" },
        select: { encounterId: true, assignmentId: true, studentId: true, occurredAt: true, teacherRevision: true, sourceRevision: true,
          recordingId: true, segmentIndex: true, segmentOffsetMs: true, knowledgePointName: true },
      });
      return { assignments, encounters,
        unreturned: assignments.filter(card => card.issuedAt && !card.returnedAt).map(card => card.assignmentId),
        unresolved: encounters.filter(e => !e.studentId).map(e => e.encounterId) };
    }
    case "get_collection_status": return collection(input.sessionIds);
    case "save_checkpoint": return checkpoint(input);
    case "list_checkpoints": {
      const groups = await prisma.agentCheckpoint.groupBy({
        where:{NOT:[{jobId:{startsWith:"lesson:"}},{jobId:{startsWith:"lesson-review:"}}]},
        by: ["jobId"], _max: { revision: true, createdAt: true },
        orderBy: [{ _max: { createdAt: "desc" } }, { jobId: "asc" }],
        take: input.limit ?? 20, skip: input.offset ?? 0,
      });
      if (!groups.length) return [];
      const rows = await prisma.agentCheckpoint.findMany({
        where: { OR: groups.map(g => ({ jobId: g.jobId, revision: g._max.revision! })) },
      });
      return groups.map(({ jobId }) => {
        const row = rows.find(r => r.jobId === jobId)!;
        return { jobId, goal: JSON.parse(row.snapshot).goal as string, revision: row.revision, createdAt: row.createdAt };
      });
    }
    case "get_checkpoint": return resume(input.jobId, input.revision);
    case "list_commitments": return prisma.teachingCommitment.findMany({
      where: { studentId: input.studentId }, include: { milestones: { orderBy: { createdAt: "asc" } } }, orderBy: { dueDate: "asc" },
    });
    case "record_commitment": {
      const { sourceKey, studentId, action, dueDate } = input;
      const student = await prisma.student.findUnique({
        where: { id: studentId },
        select: {
          id: true,
          enrollments: {
            select: {
              rosterStatus: true,
              class: { select: { deletedAt: true } },
              semester: { select: { deletedAt: true } },
            },
          },
        },
      });
      if (!student) missing();
      if (student.enrollments.length > 0) {
        const hasActiveEnrollment = student.enrollments.some(
          (enrollment) => enrollment.rosterStatus === "ACTIVE" && !enrollment.class.deletedAt && !enrollment.semester.deletedAt,
        );
        if (!hasActiveEnrollment) {
          if (student.enrollments.some((enrollment) => enrollment.rosterStatus === "ACTIVE")) {
            throw new ApiError("学生所在班级或学期位于回收站，当前不可用", 409, "scope_in_recycle_bin", false);
          }
          throw new ApiError("该学生在当前花名册中已停用，无法新建承诺", 409, "conflict", false);
        }
      }
      const row = await prisma.teachingCommitment.upsert({
        where: { sourceKey }, create: { sourceKey, studentId, action, dueDate }, update: {},
      });
      if (row.studentId !== studentId || row.action !== action || row.dueDate !== dueDate) conflict();
      return row;
    }
    case "record_commitment_stage": {
      const { commitmentId, studentId, stage, reference } = input;
      if (!await prisma.teachingCommitment.count({ where: { id: commitmentId, studentId } })) missing();
      const row = await prisma.commitmentMilestone.upsert({
        where: { commitmentId_stage: { commitmentId, stage } }, create: { commitmentId, stage, reference }, update: {},
      });
      if (row.reference !== reference) conflict();
      return row;
    }
    case "preview_reward": return previewSettlement({ classId: input.classId, period: input.period, ruleVersion: input.ruleVersion });
    case "get_class_rewards": {
      await assertClassAvailable(input.classId);
      const ledger = { period: input.period, settlement: { classId: input.classId } };
      const rows = await prisma.student.findMany({
        where: { OR: [{ enrollments: { some: { classId: input.classId, rosterStatus: "ACTIVE" } } }, { rewards: { some: ledger } }] },
        select: { id: true, name: true, rewards: { where: ledger, select: { points: true, reversalOf: true } } },
      });
      return rows.map(student => ({
        studentId: student.id, name: student.name, period: input.period,
        balance: student.rewards.reduce((n, entry) => n + entry.points, 0),
        reversals: student.rewards.filter(entry => entry.reversalOf).length,
        awards: student.rewards.filter(entry => !entry.reversalOf).length,
      }));
    }
    case "list_rewards": {
      const entries = await prisma.rewardEntry.findMany({
        where: { studentId: input.studentId, period: input.period }, orderBy: { createdAt: "asc" },
      });
      return { entries, balance: entries.reduce((sum, entry) => sum + entry.points, 0) };
    }
    case "prepare_wecom_prefill": {
      await assertFeedbackPlanAvailable(input.planId);
      return prepareWeComPrefill(prisma, input.planId, { itemIds: input.itemIds });
    }
    case "list_confirmed_preferences": {
      const studentIds = [...new Set(input.studentIds ?? [])];
      const classIds = [...new Set(input.classIds ?? [])];
      if (!studentIds.length && !classIds.length) {
        throw new ApiError("至少需要提供 studentIds 或 classIds", 400, "invalid_request", false);
      }
      for (const classId of classIds) await assertClassAvailable(classId);
      const prefFilters = [
        ...(studentIds.length ? [{ studentId: { in: studentIds } }] : []),
        ...(classIds.length
          ? [{ student: { enrollments: { some: { classId: { in: classIds }, rosterStatus: "ACTIVE" as const, class: { deletedAt: null }, semester: { deletedAt: null } } } } }]
          : []),
      ];
      const [prefs, teachingMemory] = await Promise.all([
        prisma.communicationPreference.findMany({
          where: { OR: prefFilters },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          select: { studentId: true, preferenceSnapshot: true, confirmedAt: true, updatedAt: true },
        }),
        confirmedTeachingMemories(studentIds, classIds),
      ]);
      return {
        communicationPreferences: prefs.map((pref) => ({
          studentId: pref.studentId,
          confirmedAt: pref.confirmedAt,
          updatedAt: pref.updatedAt,
          preference: parseJson(pref.preferenceSnapshot, {}),
        })),
        teachingMemory,
      };
    }
  }
}

export async function runAfterClass(input: AfterClassOp) {
  const resource = await execute(input);
  const attention = ("verifyBeforeRetry" in resource && resource.verifyBeforeRetry.length > 0)
    || ("needsAttention" in resource && resource.needsAttention)
    || ("manualDeliveryFallback" in resource && resource.manualDeliveryFallback)
    || ("prefillStatus" in resource && resource.prefillStatus !== "prefilled");
  return { operation: input.operation, resource, state: attention ? "needs_attention" as const : "completed" as const,
    next: [] as string[], retryable: false };
}
