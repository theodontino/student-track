import { recordCommunicationPreferenceCandidate } from "@/services/communication-preference-service";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { normalizeDimensionScore, normalizeScoreA } from "@/config/rules";
import { metricEnabled, usesAttendance, type SessionSemantics } from "@/lib/session-semantics";
import { normalizeAttentionSignalCandidates } from "@/lib/attention-labels";
import { parseFeedbackCommunicationSummary } from "@/lib/feedback-communication";
import {
  communicationPreferenceFromSignals,
  inferCommunicationPreferenceCandidate,
} from "@/lib/communication-preference";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import { logAction } from "@/lib/logger";
import type { ParseResult, ParsedStudent } from "@/lib/parser";
import type { TeacherIntervention } from "@/lib/types";
import { prisma } from "@/lib/prisma";
import { recalculateScoreDForStudents } from "@/lib/scoreD";
import { ServiceError } from "@/services/service-error";
import { addHighConfidenceAttentionLabels } from "@/services/student-label-service";
import { adoptGenerationByOperationKey, compactHotGenerationRecordsForClass } from "@/services/generation-memory-service";
import { invalidateFeedbackPlans } from "@/services/feedback-plan-invalidation-service";
import { ASSISTANT_ROSTER_RAW_TEXT_PREFIX } from "@/lib/classroom-import-source";
import { restrictStepResultToTeacherObservations } from "@/services/step-classroom-import-service";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { assertProductCapability } from "@/lib/product-capability-guard";
import { STEP_BRIDGE_RECEIPT_V1 } from "@/lib/contracts/step-direct-bridge";
import { draftFingerprint } from "@/lib/draft-fingerprint";
import { reviewTranscriptDraft } from "@/services/classroom-transcript-service";

type ReviewAction = "confirm" | "reject";
type ReviewDb = PrismaClient | Prisma.TransactionClient;

function isPrismaClient(db: ReviewDb): db is PrismaClient {
  return "$connect" in db && "$disconnect" in db;
}

interface ProcessDraftInput {
  draftId: string;
  action: ReviewAction;
  edits?: unknown;
  expectedFingerprint?: string;
  /** The UI's selected semester, used to prevent confirming a draft in another term. */
  semesterId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeOptionalScore(value: unknown, dimension: "A" | "B" | "C"): number | null {
  if (value === null || value === undefined) return null;
  const score = dimension === "A" ? normalizeScoreA(value) : normalizeDimensionScore(value);
  if (score === null) throw new ServiceError("评分必须是有效数字", 400);
  return score;
}

function normalizeTeacherInterventions(value: unknown): TeacherIntervention[] {
  if (!Array.isArray(value)) return [];
  const normalized = value.flatMap((item) => {
    if (!isRecord(item)) return [];
    const observedProblem = typeof item.observedProblem === "string" ? item.observedProblem.trim() : "";
    const teacherAction = typeof item.teacherAction === "string" ? item.teacherAction.trim() : "";
    const evidenceText = typeof item.evidenceText === "string" ? item.evidenceText.trim() : "";
    const outcome = typeof item.outcome === "string" ? item.outcome.trim() : "";
    // A confirmed teacher observation may contain only the part the teacher
    // actually knows. Keep any non-empty observation; do not silently require
    // a complete intervention narrative before it can enter the evidence set.
    if (!observedProblem && !teacherAction && !outcome && !evidenceText) return [];
    return [{ observedProblem, teacherAction, ...(outcome ? { outcome } : {}), evidenceText }];
  });
  const seen = new Set<string>();
  return normalized.filter((item) => {
    const key = `${item.observedProblem}\u0000${item.teacherAction}\u0000${item.evidenceText}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 20);
}

function normalizeStudent(value: unknown): ParsedStudent {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name.trim()) {
    throw new ServiceError("草案中的学生姓名无效", 400);
  }
  if (!isRecord(value.scores)) throw new ServiceError(`${value.name} 的评分格式无效`, 400);

  const events = Array.isArray(value.events)
    ? Array.from(new Set(value.events.filter((event): event is string => (
        typeof event === "string" && Boolean(event.trim())
      )).map((event) => event.trim())))
    : [];

  let communication: ParsedStudent["communication"] = null;
  if (value.communication !== null && value.communication !== undefined) {
    if (
      !isRecord(value.communication)
      || typeof value.communication.type !== "string"
      || typeof value.communication.summary !== "string"
    ) {
      throw new ServiceError(`${value.name} 的沟通记录格式无效`, 400);
    }
    communication = {
      type: value.communication.type.trim(),
      summary: value.communication.summary.trim(),
      ...(typeof value.communication.occurredAt === "string" && value.communication.occurredAt.trim()
        ? { occurredAt: value.communication.occurredAt.trim() }
        : (() => {
          const storedDate = parseFeedbackCommunicationSummary(value.communication.summary).occurredAt;
          return storedDate ? { occurredAt: storedDate } : {};
        })()),
    };
  }

  const teacherInterventions = normalizeTeacherInterventions(value.teacherInterventions);
  return {
    name: value.name.trim(),
    ...(typeof value.studentId === "string" && value.studentId.trim() ? { studentId: value.studentId.trim() } : {}),
    scores: {
      A: normalizeOptionalScore(value.scores.A, "A"),
      B: normalizeOptionalScore(value.scores.B, "B"),
      C: normalizeOptionalScore(value.scores.C, "C"),
    },
    events,
    communication,
    attentionSignals: normalizeAttentionSignalCandidates(value.attentionSignals),
    ...(teacherInterventions.length > 0
      ? { teacherInterventions }
      : {}),
    ...(typeof value.present === "boolean" ? { present: value.present } : {}),
  };
}

function isStepDraft(rawText: string, parsedData: ParseResult): boolean {
  if (!parsedData.students.length) return false;
  try {
    const source = JSON.parse(rawText) as unknown;
    return isRecord(source)
      && typeof source.stepSessionId === "string"
      && isRecord(source.class)
      && Array.isArray(source.students);
  } catch {
    return false;
  }
}

function isFeedbackIntakeDraft(rawText: string): boolean {
  try {
    const source = JSON.parse(rawText) as unknown;
    return isRecord(source)
      && typeof source.stepSessionId === "string"
      && source.stepSessionId.startsWith("feedback-intake:");
  } catch {
    return false;
  }
}

function resolvePartialScores(
  incoming: ParsedStudent["scores"],
  existing?: { scoreA: number | null; scoreB: number | null; scoreC: number | null } | null,
  session?: SessionSemantics | null,
) {
  return {
    scoreA: (metricEnabled(session, "A") ? incoming.A : null) ?? existing?.scoreA ?? null,
    scoreB: (metricEnabled(session, "B") ? incoming.B : null) ?? existing?.scoreB ?? null,
    scoreC: (metricEnabled(session, "C") ? incoming.C : null) ?? existing?.scoreC ?? null,
  };
}

function normalizeParsedData(value: unknown): ParseResult {
  if (!isRecord(value) || !Array.isArray(value.students)) {
    throw new ServiceError("草案内容格式无效", 400);
  }
  return {
    students: value.students.map(normalizeStudent),
    alert_suggestion: typeof value.alert_suggestion === "string" ? value.alert_suggestion : "",
  };
}

function inferEventType(description: string): string {
  const lower = description.toLowerCase();
  if (lower.includes("测验") || lower.includes("考试") || lower.includes("成绩")) return "测验成绩";
  if (lower.includes("作业") || lower.includes("笔记") || lower.includes("预习")) return "课后任务";
  if (lower.includes("情绪") || lower.includes("心理") || lower.includes("低")) return "心理状态";
  if (lower.includes("家长") || lower.includes("电话") || lower.includes("沟通")) return "家校沟通";
  return "课堂表现";
}

/**
 * Confirms or rejects a pending NL draft. Confirming is atomic across all
 * business records. A confirmed correction accepts repeated confirmation as a
 * no-op so retries cannot apply the same communication revision twice.
 */
export async function processDraftReview(input: ProcessDraftInput, db: ReviewDb = prisma) {
  if (!input.draftId) throw new ServiceError("draftId 和 action 为必填项", 400);
  if (input.action !== "confirm" && input.action !== "reject") {
    throw new ServiceError("action 必须是 confirm 或 reject", 400);
  }

  const transactionBody = async (tx: Prisma.TransactionClient) => {
    const draft = await tx.draftRecord.findUnique({ where: { id: input.draftId } });
    if (!draft) throw new ServiceError("草稿不存在", 404);
    if (input.expectedFingerprint && draftFingerprint(draft) !== input.expectedFingerprint) {
      throw new ServiceError("草案内容已变化，请重新读取后复核", 409);
    }
    if (draft.kind === "classroom_transcript") return reviewTranscriptDraft(input, draft, tx);
    const stepBridgeTransfer = await tx.stepBridgeTransfer.findUnique({
      where: { draftId: draft.id },
      select: {
        id: true,
        transferId: true,
        revision: true,
        stepSessionId: true,
        status: true,
        studentCount: true,
        resultCode: true,
      },
    });
    if (draft.id.startsWith("wcc-")) assertProductCapability("wecomIntegration");
    if (stepBridgeTransfer && draft.status === "confirmed" && input.action === "confirm") {
      return {
        status: "confirmed" as const,
        warnings: [input.edits === undefined
          ? "该 STEP 课堂已经确认，本次重复请求未再次写入"
          : "该 STEP 课堂已经确认；本次重试未再次写入，也未把页面内容作为修订。需要修订时请从 STEP 发送更高 revision。"],
        logs: [],
        stepBridgeReceipt: {
          format: STEP_BRIDGE_RECEIPT_V1,
          transferId: stepBridgeTransfer.transferId,
          revision: stepBridgeTransfer.revision,
          status: "committed" as const,
          studentCount: stepBridgeTransfer.studentCount,
        },
      };
    }
    if (
      draft.kind === "correction"
      && draft.status === "confirmed"
      && input.action === "confirm"
    ) {
      return {
        status: "confirmed" as const,
        warnings: ["纠错草案已经确认，本次重复请求未再次更新沟通"],
        logs: [],
      };
    }
    const isConfirmedAmendment = (
      draft.status === "confirmed"
      && draft.kind !== "correction"
      && !draft.id.startsWith("wcc-")
      && input.action === "confirm"
      && input.edits !== undefined
    );
    if (draft.status !== "pending" && !isConfirmedAmendment) {
      throw new ServiceError("草稿已经处理，不能重复提交", 409);
    }

    const session = draft.sessionCode
      ? await tx.classSession.findUnique({
          where: { code: draft.sessionCode },
          select: { id: true, date: true, semesterId: true, classId: true, type: true, disabledMetrics: true },
        })
      : null;
    if (draft.sessionCode && !session) {
      throw new ServiceError(`关联课次 ${draft.sessionCode} 已被删除，请重新录入`, 409);
    }
    if (session) await assertSessionAvailable(session.id, tx);

    if (input.action === "reject") {
      await tx.draftRecord.update({
        where: { id: draft.id },
        data: { status: "rejected" },
      });
      if (stepBridgeTransfer) {
        await tx.stepBridgeTransfer.update({
          where: { id: stepBridgeTransfer.id },
          data: { status: "needs_attention", resultCode: "teacher_rejected" },
        });
      }
      return {
        status: "rejected" as const,
        warnings: [],
        logs: [],
        ...(stepBridgeTransfer ? {
          stepBridgeReceipt: {
            format: STEP_BRIDGE_RECEIPT_V1,
            transferId: stepBridgeTransfer.transferId,
            revision: stepBridgeTransfer.revision,
            status: "needs_attention" as const,
            studentCount: stepBridgeTransfer.studentCount,
            resultCode: "teacher_rejected",
          },
        } : {}),
      };
    }

    if (session?.type === "CHECKPOINT") throw new ServiceError("检查点不接受普通课堂草案，请使用检查点指标录入", 400);
    const isWccDraft = draft.id.startsWith("wcc-");
    if (isWccDraft && input.edits !== undefined) {
      throw new ServiceError("WCC 草案不支持编辑后确认，请保留原始证据", 400);
    }
    if (isWccDraft && (!draft.studentId || !draft.sessionCode)) {
      throw new ServiceError("WCC 草案必须先绑定学生和课次才能确认", 409);
    }

    let storedSource: unknown;
    try {
      storedSource = JSON.parse(draft.parsedResult);
    } catch {
      throw new ServiceError("草稿内容已损坏，无法确认", 422);
    }
    const source: unknown = input.edits ?? storedSource;
    const sourceRecord = isRecord(source) ? source : {};
    const wccSource = isRecord(sourceRecord.wccSource) ? sourceRecord.wccSource : {};
    const wccPreferenceCandidate = isWccDraft
      ? communicationPreferenceFromSignals(wccSource.preferenceSignals)
      : null;
    let parsedData = normalizeParsedData(source);
    const stepDraft = isStepDraft(draft.rawText, parsedData);
    const feedbackIntakeDraft = stepDraft && isFeedbackIntakeDraft(draft.rawText);
    if (stepDraft && parsedData.students.some((student) => !student.studentId)) {
      throw new ServiceError("STEP 草案缺少学号绑定，不能按姓名猜测学生", 409);
    }
    const today = new Date().toISOString().split("T")[0];
    if (input.semesterId && (!session || session.semesterId !== input.semesterId)) {
      throw new ServiceError("草案不属于所选学期", 409);
    }

    if (isWccDraft && !session) {
      throw new ServiceError("WCC 草案必须关联有效课次才能确认", 409);
    }

    let stepRestrictedByAssistantRoster = false;
    if (stepDraft && !feedbackIntakeDraft && session) {
      const assistantRosterDraft = await tx.draftRecord.findFirst({
        where: {
          id: { not: draft.id },
          sessionCode: draft.sessionCode,
          status: { in: ["pending", "confirmed"] },
          rawText: { startsWith: ASSISTANT_ROSTER_RAW_TEXT_PREFIX },
        },
        select: { id: true },
      });
      if (assistantRosterDraft) {
        parsedData = restrictStepResultToTeacherObservations(parsedData);
        stepRestrictedByAssistantRoster = true;
      }
    }

    const boundWccStudent = isWccDraft && draft.studentId
      ? await tx.student.findUnique({
        where: { id: draft.studentId },
        select: {
          id: true,
          name: true,
          enrollments: session?.classId
            ? { where: { semesterId: session.semesterId, classId: session.classId }, select: { id: true } }
            : { where: { semesterId: session?.semesterId ?? "" }, select: { id: true } },
        },
      })
      : null;
    if (isWccDraft && (!boundWccStudent || boundWccStudent.enrollments.length !== 1)) {
      throw new ServiceError("WCC 草案绑定的学生已不存在或与课次班级不一致", 409);
    }
    if (isWccDraft && parsedData.students.length !== 1) {
      throw new ServiceError("WCC 草案必须只包含一名已绑定学生", 422);
    }

    if (draft.kind === "correction") {
      if (!draft.communicationId || !draft.studentId || !session) {
        throw new ServiceError("纠错草案缺少原沟通、学生或课次谱系", 409);
      }
      const parsedStudent = parsedData.students[0];
      if (!parsedStudent?.communication) {
        throw new ServiceError("纠错草案缺少可确认的沟通内容", 422);
      }
      const communication = await tx.communication.findUnique({
        where: { id: draft.communicationId },
      });
      if (!communication || communication.studentId !== draft.studentId) {
        throw new ServiceError("纠错草案关联的原沟通不存在或学生不一致", 409);
      }
      const nextTarget = parsedStudent.communication.type.includes("家长")
        ? "家长"
        : parsedStudent.communication.type;
      const nextSummary = parsedStudent.communication.summary;
      const previousOccurredAt = communication.occurredAt || parseFeedbackCommunicationSummary(communication.summary).occurredAt;
      const nextOccurredAt = parsedStudent.communication.occurredAt ?? previousOccurredAt;
      await tx.communicationRevision.create({
        data: {
          communicationId: communication.id,
          draftId: draft.id,
          handoffPackageId: draft.handoffPackageId,
          previousTarget: communication.target,
          nextTarget,
          previousSummary: communication.summary,
          nextSummary,
          previousOccurredAt,
          nextOccurredAt,
          previousSessionId: communication.sessionId,
          nextSessionId: session.id,
        },
      });
      await tx.communication.update({
        where: { id: communication.id },
        data: {
          target: nextTarget,
          summary: nextSummary,
          occurredAt: nextOccurredAt,
          sessionId: session.id,
          // sourceKey intentionally remains the original communication identity.
        },
      });
      const observationSources = await tx.teacherObservationSource.findMany({
        where: { communicationId: communication.id },
        select: { observationId: true },
      });
      await tx.teacherObservationSource.updateMany({
        where: { communicationId: communication.id },
        data: { relatedSessionId: session.id },
      });
      if (observationSources.length > 0) {
        const now = new Date();
        await tx.teacherObservation.updateMany({
          where: { id: { in: [...new Set(observationSources.map((item) => item.observationId))] } },
          data: { status: "new", lastDetectedAt: now, statusChangedAt: now },
        });
      }
      await tx.draftRecord.update({
        where: { id: draft.id },
        data: { status: "confirmed", parsedResult: JSON.stringify(parsedData) },
      });
      return { status: "confirmed" as const, warnings: [], logs: [] };
    }

    const names = Array.from(new Set(parsedData.students.map((student) => student.name)));
    const stepStudentIds = Array.from(new Set(parsedData.students.map((student) => student.studentId).filter((id): id is string => Boolean(id))));
    const matchingStudents = await tx.student.findMany({
      where: {
        ...(stepDraft ? { studentId: { in: stepStudentIds } } : { name: { in: names } }),
        ...(session?.classId ? {
          OR: [
            { enrollments: { some: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" } } },
            { sessionMetrics: { some: { sessionId: session.id } } },
            { attendances: { some: { sessionId: session.id } } },
          ],
        } : {}),
      },
      select: { id: true, name: true, studentId: true },
    });
    const studentsByName = new Map<string, typeof matchingStudents>();
    for (const student of matchingStudents) {
      studentsByName.set(student.name, [...(studentsByName.get(student.name) ?? []), student]);
    }
    const studentsByBusinessId = new Map(matchingStudents.map((student) => [student.studentId, student]));

    const warnings: string[] = [];
    if (stepRestrictedByAssistantRoster) warnings.push("本课次已有助教表；STEP 仅写入教师观察，未改动评分和考勤");
    const affectedStudentIds: string[] = [];
    const logs: Array<{ studentId: string; studentName: string; scores: { A: number | null; B: number | null; C: number | null } }> = [];
    let confirmedCommunicationId: string | null = null;

    if (session && stepBridgeTransfer?.stepSessionId) {
      await tx.event.deleteMany({
        where: {
          sessionId: session.id,
          stepBridgeSessionId: stepBridgeTransfer.stepSessionId,
        },
      });
    }

    for (const parsedStudent of parsedData.students) {
      const matches = stepDraft
        ? (parsedStudent.studentId && studentsByBusinessId.has(parsedStudent.studentId)
          ? [studentsByBusinessId.get(parsedStudent.studentId)!]
          : [])
        : isWccDraft && boundWccStudent
        ? [boundWccStudent]
        : studentsByName.get(parsedStudent.name) ?? [];
      if (matches.length === 0) {
        if (stepDraft) throw new ServiceError(`STEP 学号 ${parsedStudent.studentId ?? ""} 不属于目标课次班级`, 409);
        warnings.push(`未找到学生 ${parsedStudent.name}，相关内容未写入`);
        continue;
      }
      if (stepDraft && matches[0].name !== parsedStudent.name) {
        throw new ServiceError(`STEP 学号 ${parsedStudent.studentId} 与姓名不一致`, 409);
      }
      if (matches.length > 1) {
        throw new ServiceError(`学生姓名 ${parsedStudent.name} 存在重名，无法安全确认`, 409);
      }
      const student = matches[0];
      affectedStudentIds.push(student.id);
      const hasScores = Object.values(parsedStudent.scores).some((score) => score !== null);
      await addHighConfidenceAttentionLabels(tx, student.id, parsedStudent.attentionSignals ?? []);

      if (hasScores) {
        if (session) {
          const existing = await tx.sessionMetric.findUnique({
            where: { studentId_sessionId: { studentId: student.id, sessionId: session.id } },
          });
          const resolved = resolvePartialScores(parsedStudent.scores, existing, session);
          const metricChanged = !existing
            || existing.scoreA !== resolved.scoreA
            || existing.scoreB !== resolved.scoreB
            || existing.scoreC !== resolved.scoreC;
          if (existing && metricChanged) await archiveMetricBeforeUpdate(existing.id, "update", tx);
          if (metricChanged) await tx.sessionMetric.upsert({
            where: { studentId_sessionId: { studentId: student.id, sessionId: session.id } },
            create: {
              studentId: student.id,
              date: session.date,
              sessionId: session.id,
              ...resolved,
              operator: "nlReview",
            },
            update: resolved,
          });
          if (metricChanged) {
            logs.push({
              studentId: student.id,
              studentName: student.name,
              scores: { A: resolved.scoreA, B: resolved.scoreB, C: resolved.scoreC },
            });
          }
        } else {
          const existing = await tx.sessionMetric.findFirst({
            where: { studentId: student.id, date: today, sessionId: null },
            orderBy: { createdAt: "desc" },
          });
          const resolved = resolvePartialScores(parsedStudent.scores, existing);
          if (existing) {
            const metricChanged = existing.scoreA !== resolved.scoreA
              || existing.scoreB !== resolved.scoreB
              || existing.scoreC !== resolved.scoreC;
            if (metricChanged) {
              await archiveMetricBeforeUpdate(existing.id, "update", tx);
              await tx.sessionMetric.update({
                where: { id: existing.id },
                data: resolved,
              });
              logs.push({
                studentId: student.id,
                studentName: student.name,
                scores: { A: resolved.scoreA, B: resolved.scoreB, C: resolved.scoreC },
              });
            }
          } else {
            await tx.sessionMetric.create({
              data: {
                studentId: student.id,
                date: today,
                sessionId: null,
                ...resolved,
                operator: "nlReview",
              },
            });
            logs.push({
              studentId: student.id,
              studentName: student.name,
              scores: { A: resolved.scoreA, B: resolved.scoreB, C: resolved.scoreC },
            });
          }
        }
      }

      if (session && usesAttendance(session) && typeof parsedStudent.present === "boolean") {
        await tx.attendance.upsert({
          where: { sessionId_studentId: { sessionId: session.id, studentId: student.id } },
          create: { sessionId: session.id, studentId: student.id, present: parsedStudent.present },
          update: { present: parsedStudent.present },
        });
      }

      if (parsedStudent.events.length > 0) {
        if (!session) {
          warnings.push(`${student.name} 的 ${parsedStudent.events.length} 个事件因无课次关联被跳过`);
        } else {
          for (const description of parsedStudent.events) {
            await tx.event.upsert({
              where: {
                studentId_sessionId_description: {
                  studentId: student.id,
                  sessionId: session.id,
                  description,
                },
              },
              create: {
                studentId: student.id,
                sessionId: session.id,
                type: inferEventType(description),
                description,
                rawText: draft.rawText,
                ...(stepBridgeTransfer?.stepSessionId ? {
                  stepBridgeSessionId: stepBridgeTransfer.stepSessionId,
                  stepBridgeRevision: stepBridgeTransfer.revision,
                } : {}),
              },
              update: {},
            });
          }
        }
      }

      if (parsedStudent.teacherInterventions?.length) {
        if (!session) {
          warnings.push(`${student.name} 的教师处理记录因无课次关联被跳过`);
        } else {
          for (const intervention of parsedStudent.teacherInterventions) {
            const description = [
              intervention.observedProblem ? `观察问题：${intervention.observedProblem}` : "",
              intervention.teacherAction ? `教师处理：${intervention.teacherAction}` : "",
              intervention.outcome ? `处理结果：${intervention.outcome}` : "",
              intervention.evidenceText ? `证据：${intervention.evidenceText}` : "",
            ].filter(Boolean).join("；");
            await tx.event.upsert({
              where: {
                studentId_sessionId_description: {
                  studentId: student.id,
                  sessionId: session.id,
                  description,
                },
              },
              create: {
                studentId: student.id,
                sessionId: session.id,
                type: "教师处理",
                description,
                rawText: draft.rawText,
                ...(stepBridgeTransfer?.stepSessionId ? {
                  stepBridgeSessionId: stepBridgeTransfer.stepSessionId,
                  stepBridgeRevision: stepBridgeTransfer.revision,
                } : {}),
              },
              update: {},
            });
          }
        }
      }

      if (parsedStudent.communication) {
        if (!session) {
          warnings.push(`${student.name} 的家校沟通记录因无课次关联被跳过`);
        } else {
          const target = parsedStudent.communication.type.includes("家长")
            ? "家长"
            : parsedStudent.communication.type;
          const summary = parsedStudent.communication.summary;
          const occurredAt = parsedStudent.communication.occurredAt ?? "";
          // Derive a stable sourceKey from the draft to prevent duplicate writes
          // on re-confirmation. Falls back to <studentId|sessionId|summary-hash>
          // when draft has no WCC id.
          const sourceKey = draft.id.startsWith("wcc-")
            ? `draft:${draft.id}:${student.id}`
            : `draft:${student.id}:${session.id}:${createHash("sha256").update(summary).digest("hex").slice(0, 16)}`;
          const existing = await tx.communication.findFirst({
            where: {
              OR: [
                { sourceKey },
                { studentId: student.id, sessionId: session.id, summary, occurredAt },
              ],
            },
            select: { id: true },
          });
          if (existing) {
            warnings.push(`${student.name} 的家校沟通记录已存在，跳过重复写入`);
            confirmedCommunicationId = existing.id;
          } else {
            const communication = await tx.communication.create({
              data: {
                studentId: student.id,
                sessionId: session.id,
                target,
                summary,
                occurredAt,
                sourceKey,
              },
            });
            confirmedCommunicationId = communication.id;
          }
          const preferenceCandidate = isWccDraft
            ? wccPreferenceCandidate
            : inferCommunicationPreferenceCandidate(summary);
          if (preferenceCandidate && confirmedCommunicationId) {
            await recordCommunicationPreferenceCandidate({
              studentId: student.id,
              communicationId: confirmedCommunicationId,
              preference: preferenceCandidate.preference,
              evidence: {
                signals: preferenceCandidate.signals,
                ...(isWccDraft && "messageIds" in preferenceCandidate
                  ? { messageIds: preferenceCandidate.messageIds }
                  : {}),
              },
            }, tx);
          }
        }
      }
    }

    if (session && affectedStudentIds.length > 0) {
      await recalculateScoreDForStudents({
        semesterId: session.semesterId,
        studentIds: affectedStudentIds,
        classId: session.classId,
        targetSessionId: session.id,
        targetDate: session.date,
        createMissingForTargetSession: false,
        updateExistingInSemester: true,
      }, tx);
      await invalidateFeedbackPlans({
        classId: session.classId ?? undefined,
        semesterId: session.semesterId,
        sessionId: session.id,
        studentIds: affectedStudentIds,
      }, tx);
    }

    await tx.draftRecord.update({
      where: { id: draft.id },
      data: {
        status: "confirmed",
        parsedResult: JSON.stringify(parsedData),
        ...(confirmedCommunicationId ? { communicationId: confirmedCommunicationId } : {}),
      },
    });
    if (stepBridgeTransfer) {
      await tx.stepBridgeTransfer.update({
        where: { id: stepBridgeTransfer.id },
        data: { status: "committed", resultCode: null, committedAt: new Date() },
      });
    }

    return {
      status: "confirmed" as const,
      warnings: isConfirmedAmendment
        ? ["已更新教师确认后的结构化记录", ...warnings]
        : warnings,
      logs,
      ...(stepBridgeTransfer ? {
        stepBridgeReceipt: {
          format: STEP_BRIDGE_RECEIPT_V1,
          transferId: stepBridgeTransfer.transferId,
          revision: stepBridgeTransfer.revision,
          status: "committed" as const,
          studentCount: stepBridgeTransfer.studentCount,
        },
      } : {}),
    };
  };
  const clientDb = isPrismaClient(db) ? db : null;
  const result = clientDb
    ? await clientDb.$transaction(transactionBody, { timeout: 15_000 })
    : await transactionBody(db);

  for (const entry of result.logs) {
    void logAction({
      action: "score.updated",
      targetType: "Student",
      targetId: entry.studentId,
      targetName: entry.studentName,
      detail: { ...entry.scores, operator: "nlReview" },
    });
  }

  if (result.status === "confirmed" && clientDb) {
    await adoptGenerationByOperationKey(input.draftId).catch(() => undefined);
    const draftSession = await clientDb.draftRecord.findUnique({ where: { id: input.draftId } });
    if (draftSession?.sessionCode) {
      const session = await clientDb.classSession.findUnique({ where: { code: draftSession.sessionCode }, select: { classId: true } });
      if (session?.classId) await compactHotGenerationRecordsForClass(session.classId).catch(() => undefined);
    }
  }

  return {
    success: true,
    status: result.status,
    ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
    ...("stepBridgeReceipt" in result && result.stepBridgeReceipt
      ? { stepBridgeReceipt: result.stepBridgeReceipt }
      : {}),
  };
}
