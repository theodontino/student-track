import { createHash } from "node:crypto";
import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  CHECKPOINT_EVIDENCE_COMPARABILITY_NOTE,
  TeachingInterpretationSchema,
  type ResolvedTeachingInterpretation,
  type TeachingEvidenceItem,
  type TeachingInterpretation,
  type TeachingStudentFact,
  type TeachingSummaryBundle,
  type TeachingSummaryFacts,
  type TeachingSummaryRequest,
  type TeachingSummaryScope,
} from "@/lib/contracts/teaching-summary";
import {
  FEEDBACK_COMMUNICATION_CATEGORIES,
  isUsefulLegacyFeedbackCommunication,
  parseFeedbackCommunicationSummary,
} from "@/lib/feedback-communication";
import { createLLMClient, getLLMCompletionOptions, getLLMModel } from "@/lib/llm";
import {
  extractFeedbackDateRange,
  feedbackDateRangeLabel,
  replaceFeedbackDatesWithRelativeLabels,
} from "@/lib/feedback-time";
import { prisma } from "@/lib/prisma";
import { readTranscriptFacts } from "@/lib/classroom-transcript";
import {
  averagePresent,
  effectiveScores,
  isRegularSession,
  metricEnabled,
  sessionConfigSnapshot,
  sessionDisplayLabel,
  usesAttendance,
  type NullableScores,
  type SessionType,
} from "@/lib/session-semantics";
import { withLLMCacheOperation } from "@/services/llm-cache-service";
import {
  listTeacherObservations,
  persistObservationCandidates,
  type ResolvedObservationCandidate,
} from "@/services/teacher-observation-service";
import { compactHotGenerationRecordsForClass, recordSuccessfulGeneration } from "@/services/generation-memory-service";
import {
  assertSemesterAvailable,
  assertSessionAvailable,
} from "@/services/academic-scope-recycle-service";

const PROMPT_VERSION = "teaching-summary-v3";
const OBSERVATION_VERSION = "teacher-observation-v1";
const MAX_COMMUNICATIONS_PER_STUDENT = 5;
const MAX_COMMUNICATION_INPUT = 120;

const interpretationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["overview", "classComparisons", "noteworthyChanges", "suggestedActions", "observationCandidates"],
  properties: {
    overview: { type: ["string", "null"], maxLength: 800 },
    classComparisons: { type: "array", maxItems: 8, items: { $ref: "#/$defs/evidence" } },
    noteworthyChanges: { type: "array", maxItems: 12, items: { $ref: "#/$defs/evidence" } },
    suggestedActions: { type: "array", maxItems: 12, items: { $ref: "#/$defs/evidence" } },
    observationCandidates: {
      type: "array",
      maxItems: 30,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["studentRef", "kind", "topic", "title", "evidenceSummary", "communicationRefs", "sessionRefs"],
        properties: {
          studentRef: { type: "string" },
          kind: {
            type: "string",
            enum: [
              "repeated-parent-concern",
              "classroom-alignment",
              "classroom-conflict",
              "pending-teacher-commitment",
              "concern-escalation",
            ],
          },
          topic: { type: "string", enum: FEEDBACK_COMMUNICATION_CATEGORIES },
          title: { type: "string", maxLength: 80 },
          evidenceSummary: { type: "string", maxLength: 360 },
          communicationRefs: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" } },
          sessionRefs: { type: "array", maxItems: 20, items: { type: "string" } },
        },
      },
    },
  },
  $defs: {
    evidence: {
      type: "object",
      additionalProperties: false,
      required: ["title", "detail", "studentRefs", "sessionRefs", "communicationRefs"],
      properties: {
        title: { type: "string", maxLength: 80 },
        detail: { type: "string", maxLength: 360 },
        studentRefs: { type: "array", maxItems: 20, items: { type: "string" } },
        sessionRefs: { type: "array", maxItems: 20, items: { type: "string" } },
        communicationRefs: { type: "array", maxItems: 20, items: { type: "string" } },
      },
    },
  },
} as const;

interface CommunicationInput {
  id: string;
  studentId: string;
  target: string;
  summary: string;
  occurredAt: string;
  category: string;
  priority: string;
  sessionId: string;
  sessionCode: string;
}

interface ReferenceRegistry {
  students: Map<string, { id: string; name: string; href: string }>;
  sessions: Map<string, { id: string; code: string; date: string; href: string }>;
  communications: Map<string, CommunicationInput & { href: string }>;
}

interface TeachingSummaryContext {
  facts: TeachingSummaryFacts;
  sourceFingerprint: string;
  references: ReferenceRegistry;
  promptPayload: unknown;
  involvedStudentIds: Set<string>;
}

function round(value: number, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function composite(metric: { scoreA: number | null; scoreB: number | null; scoreC: number | null }) {
  if (metric.scoreA === null || metric.scoreB === null || metric.scoreC === null) return null;
  return round((metric.scoreA + metric.scoreB + metric.scoreC) / 3, 2);
}

function effectiveCommunicationDate(input: {
  summary: string;
  occurredAt?: string | null;
  createdAt: Date;
  session: { date: string };
}) {
  const parsed = parseFeedbackCommunicationSummary(input.summary);
  const occurredAt = input.occurredAt?.trim() || parsed.occurredAt;
  const range = extractFeedbackDateRange(occurredAt);
  if (range) return feedbackDateRangeLabel(range);
  return input.session.date || input.createdAt.toISOString().slice(0, 10);
}

function scopeKey(scope: TeachingSummaryScope) {
  return scope.type === "session" ? `session:${scope.sessionCode}` : `date:${scope.semesterId}:${scope.date}`;
}

function sessionHref(session: { code: string; semesterId: string }) {
  return `/quick-score?semesterId=${encodeURIComponent(session.semesterId)}&sessionCode=${encodeURIComponent(session.code)}`;
}

function stableHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function replaceDatesInValue<T>(value: T, referenceDate: string): T {
  if (typeof value === "string") return replaceFeedbackDatesWithRelativeLabels(value, referenceDate) as T;
  if (Array.isArray(value)) return value.map((item) => replaceDatesInValue(item, referenceDate)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceDatesInValue(item, referenceDate)])) as T;
  }
  return value;
}

async function resolveScope(db: PrismaClient, scope: TeachingSummaryScope) {
  if (scope.type === "session") {
    const session = await db.classSession.findUnique({
      where: { code: scope.sessionCode },
      include: {
        semester: { select: { id: true, name: true, startDate: true, endDate: true } },
        class: { select: { id: true, code: true, name: true } },
      },
    });
    if (!session) throw new Error("session_not_found");
    await assertSessionAvailable(session.id, db);
    return { semester: session.semester, date: session.date, sessions: [session] };
  }
  await assertSemesterAvailable(scope.semesterId, db);
  const semester = await db.semester.findUnique({ where: { id: scope.semesterId } });
  if (!semester) throw new Error("semester_not_found");
  if (scope.date < semester.startDate || scope.date > semester.endDate) throw new Error("date_outside_semester");
  const sessions = await db.classSession.findMany({
    where: {
      semesterId: semester.id,
      date: scope.date,
      OR: [{ classId: null }, { class: { deletedAt: null } }],
    },
    orderBy: [{ semesterNumber: "asc" }, { code: "asc" }],
    include: { class: { select: { id: true, code: true, name: true } } },
  });
  return { semester, date: scope.date, sessions };
}

export async function buildTeachingSummaryContext(
  request: TeachingSummaryRequest,
  db: PrismaClient = prisma,
): Promise<TeachingSummaryContext> {
  const resolved = await resolveScope(db, request.scope);
  const sessions = resolved.sessions;
  const sessionIds = sessions.map((session) => session.id);
  const sessionCodes = sessions.map((session) => session.code);
  const sessionById = new Map(sessions.map((session) => [session.id, session]));
  const regularSessions = sessions.filter((session) => isRegularSession(session));
  const regularSessionIds = new Set(regularSessions.map((session) => session.id));
  const classIds = sessions.flatMap((session) => session.classId ? [session.classId] : []);
  const hasSchoolSession = sessions.some((session) => !session.classId);

  const [metrics, attendances, events, selectedCommunications, pendingDrafts, feedbackPlans, roster] = await Promise.all([
    db.sessionMetric.findMany({ where: { sessionId: { in: sessionIds } } }),
    db.attendance.findMany({ where: { sessionId: { in: sessionIds } } }),
    db.event.findMany({ where: { sessionId: { in: sessionIds } } }),
    db.communication.findMany({
      where: { sessionId: { in: sessionIds } },
      include: { session: { select: { id: true, code: true, date: true, semesterId: true } } },
    }),
    db.draftRecord.findMany({
      where: { sessionCode: { in: sessionCodes }, status: "pending" },
      select: { id: true, sessionCode: true, studentId: true, kind: true },
    }),
    db.feedbackPlan.findMany({
      where: {
        archivedAt: null,
        OR: [
          { sessionId: { in: sessionIds } },
          { rangeEndSessionId: { in: sessionIds } },
        ],
      },
      select: { sessionId: true, rangeEndSessionId: true },
    }),
    db.student.findMany({
      where: {
        enrollments: {
          some: {
            semesterId: resolved.semester.id,
            rosterStatus: "ACTIVE",
            class: { deletedAt: null },
            ...(hasSchoolSession ? {} : { classId: { in: classIds } }),
          },
        },
      },
      select: {
        id: true,
        name: true,
        enrollments: {
          where: { semesterId: resolved.semester.id },
          include: { class: { select: { id: true, code: true, name: true } } },
        },
      },
    }),
  ]);

  const effectiveMetric = <T extends { scoreA: number | null; scoreB: number | null; scoreC: number | null; scoreD: number | null; sessionId: string | null }>(metric: T) => ({
    ...metric,
    ...effectiveScores({
      scoreA: metric.scoreA,
      scoreB: metric.scoreB,
      scoreC: metric.scoreC,
      scoreD: metric.scoreD,
    }, sessionById.get(metric.sessionId ?? "")),
  });
  const currentMetrics = metrics.map(effectiveMetric);
  const currentAttendances = attendances.filter((attendance) => usesAttendance(sessionById.get(attendance.sessionId)));
  const ordinaryMetrics = currentMetrics.filter((metric) => regularSessionIds.has(metric.sessionId ?? ""));
  const ordinaryAttendances = currentAttendances.filter((attendance) => regularSessionIds.has(attendance.sessionId));

  const participantIds = new Set<string>(roster.map((student) => student.id));
  for (const row of [...metrics, ...attendances, ...events, ...selectedCommunications]) participantIds.add(row.studentId);
  const missingIds = [...participantIds].filter((id) => !roster.some((student) => student.id === id));
  const missingStudents = missingIds.length
    ? await db.student.findMany({
        where: { id: { in: missingIds } },
        select: {
          id: true,
          name: true,
          enrollments: {
            where: { semesterId: resolved.semester.id },
            include: { class: { select: { id: true, code: true, name: true } } },
          },
        },
      })
    : [];
  const students = [...roster, ...missingStudents].map((student) => ({
    id: student.id,
    name: student.name,
    classId: student.enrollments[0]?.classId ?? null,
    class: student.enrollments[0]?.class ?? { id: "", code: "", name: null },
  })).sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  const studentById = new Map(students.map((student) => [student.id, student]));

  const sessionStudentIds = new Map<string, Set<string>>();
  for (const session of sessions) {
    const ids = new Set(students.filter((student) => !session.classId || student.classId === session.classId).map((student) => student.id));
    sessionStudentIds.set(session.id, ids);
  }
  for (const row of [...metrics, ...attendances, ...events, ...selectedCommunications]) {
    if (row.sessionId) sessionStudentIds.get(row.sessionId)?.add(row.studentId);
  }

  const historicalMetrics = participantIds.size
    ? await db.sessionMetric.findMany({
        where: {
          studentId: { in: [...participantIds] },
          session: {
            semesterId: resolved.semester.id,
            date: { lte: resolved.date },
            OR: [{ classId: null }, { class: { deletedAt: null } }],
          },
        },
        include: {
          session: {
            select: {
              id: true,
              code: true,
              date: true,
              semesterNumber: true,
              type: true,
              lessonNumber: true,
              displayLabel: true,
              disabledMetrics: true,
              metricDescriptors: true,
            },
          },
        },
      })
    : [];

  const ordinaryHistoricalMetrics = historicalMetrics
    .filter((metric) => metric.session && isRegularSession(metric.session))
    .map((metric) => ({
      ...metric,
      ...effectiveScores({
        scoreA: metric.scoreA,
        scoreB: metric.scoreB,
        scoreC: metric.scoreC,
        scoreD: metric.scoreD,
      }, metric.session),
    }));

  const recentCommunicationRows = request.includeCommunications && participantIds.size
    ? await db.communication.findMany({
        where: {
          studentId: { in: [...participantIds] },
          session: {
            semesterId: resolved.semester.id,
            date: { lte: resolved.date },
            OR: [{ classId: null }, { class: { deletedAt: null } }],
          },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
        include: { session: { select: { id: true, code: true, date: true, semesterId: true } } },
      })
    : [];
  const selectedCommunicationIds = new Set(selectedCommunications.map((communication) => communication.id));
  const eligibleCommunications = recentCommunicationRows
    .filter((communication) => isUsefulLegacyFeedbackCommunication(communication.summary))
    .map((communication) => {
      const parsed = parseFeedbackCommunicationSummary(communication.summary);
      return {
        id: communication.id,
        studentId: communication.studentId,
        target: communication.target,
        summary: parsed.summary,
        occurredAt: effectiveCommunicationDate(communication),
        category: parsed.decision?.category ?? "legacy",
        priority: parsed.decision?.priority ?? "medium",
        sessionId: communication.session.id,
        sessionCode: communication.session.code,
        selected: selectedCommunicationIds.has(communication.id),
      };
    })
    .sort((left, right) => (
      Number(right.selected) - Number(left.selected)
      || right.occurredAt.localeCompare(left.occurredAt)
      || right.id.localeCompare(left.id)
    ));
  const communicationCounts = new Map<string, number>();
  const communicationInputs: CommunicationInput[] = [];
  for (const communication of eligibleCommunications) {
    const count = communicationCounts.get(communication.studentId) ?? 0;
    if (count >= MAX_COMMUNICATIONS_PER_STUDENT || communicationInputs.length >= MAX_COMMUNICATION_INPUT) continue;
    communicationCounts.set(communication.studentId, count + 1);
    communicationInputs.push(communication);
  }
  const communicationInputTruncated = recentCommunicationRows.length === 500
    || eligibleCommunications.length > communicationInputs.length;
  const ordinaryCommunicationInputs = communicationInputs.filter((communication) => {
    const session = sessionById.get(communication.sessionId);
    // Historical communication rows fetched outside the requested scope do
    // not carry the local session map; they remain ordinary for compatibility.
    return !session || isRegularSession(session);
  });

  const metricsBySession = new Map<string, typeof currentMetrics>();
  const attendancesBySession = new Map<string, typeof attendances>();
  const eventsBySession = new Map<string, typeof events>();
  const communicationsBySession = new Map<string, typeof selectedCommunications>();
  for (const metric of currentMetrics) if (metric.sessionId) metricsBySession.set(metric.sessionId, [...(metricsBySession.get(metric.sessionId) ?? []), metric]);
  for (const attendance of attendances) attendancesBySession.set(attendance.sessionId, [...(attendancesBySession.get(attendance.sessionId) ?? []), attendance]);
  for (const event of events) eventsBySession.set(event.sessionId, [...(eventsBySession.get(event.sessionId) ?? []), event]);
  for (const communication of selectedCommunications) communicationsBySession.set(communication.sessionId, [...(communicationsBySession.get(communication.sessionId) ?? []), communication]);
  const feedbackSessionIds = new Set(feedbackPlans.flatMap((plan) => [plan.sessionId, plan.rangeEndSessionId].filter((id): id is string => Boolean(id))));

  const sessionFacts = sessions.map((session) => {
    const isCheckpoint = !isRegularSession(session);
    const config = sessionConfigSnapshot(session);
    const evidenceMetrics = metricsBySession.get(session.id) ?? [];
    const evidenceAttendances = attendancesBySession.get(session.id) ?? [];
    const sessionMetrics = isCheckpoint ? [] : evidenceMetrics;
    const sessionAttendances = isCheckpoint || !usesAttendance(session) ? [] : evidenceAttendances;
    const sessionEvents = eventsBySession.get(session.id) ?? [];
    const sessionCommunications = communicationsBySession.get(session.id) ?? [];
    const studentCount = sessionStudentIds.get(session.id)?.size ?? 0;
    const enabledClassroomDimensions = (["A", "B", "C"] as const).filter((dimension) => metricEnabled(session, dimension));
    const metricRecordedCount = sessionMetrics.filter((metric) => (
      enabledClassroomDimensions.length > 0
      && enabledClassroomDimensions.every((dimension) => metric[`score${dimension}`] !== null)
    )).length;
    const average = (key: keyof NullableScores) => {
      const value = averagePresent(sessionMetrics.map((metric) => metric[key]));
      return value === null ? null : round(value);
    };
    const checkpointMetricEvidence = isCheckpoint ? evidenceMetrics.map((metric) => {
      const student = studentById.get(metric.studentId);
      return {
        metricId: metric.id,
        studentId: metric.studentId,
        studentName: student?.name ?? metric.studentId,
        studentHref: `/students/${encodeURIComponent(metric.studentId)}?semesterId=${encodeURIComponent(resolved.semester.id)}`,
        rawScore: metric.rawScore ?? null,
        maxScore: metric.maxScore ?? null,
        assessmentStatus: metric.assessmentStatus ?? null,
        conversionRuleVersion: metric.conversionRuleVersion ?? null,
        derivedScoreA: metric.scoreA,
        descriptorA: config.metricDescriptors.A,
      };
    }) : [];
    return {
      id: session.id,
      code: session.code,
      date: session.date,
      semesterNumber: session.semesterNumber,
      type: session.type as SessionType,
      lessonNumber: session.lessonNumber ?? null,
      displayLabel: sessionDisplayLabel(session),
      isCheckpoint,
      config,
      classId: session.classId,
      className: session.class?.name ?? session.class?.code ?? "全校",
      studentCount,
      metricRecordedCount,
      attendanceRecordedCount: sessionAttendances.length,
      presentCount: sessionAttendances.filter((attendance) => attendance.present).length,
      absentCount: sessionAttendances.filter((attendance) => !attendance.present).length,
      eventCount: isCheckpoint ? 0 : sessionEvents.length,
      communicationCount: isCheckpoint ? 0 : sessionCommunications.length,
      evidenceMetricRecordedCount: evidenceMetrics.length,
      evidenceAttendanceRecordedCount: evidenceAttendances.length,
      evidenceEventCount: isCheckpoint ? sessionEvents.length : 0,
      evidenceCommunicationCount: isCheckpoint ? sessionCommunications.length : 0,
      checkpointMetricEvidence,
      transcriptLessonFacts: isCheckpoint ? [] : (readTranscriptFacts(session.transcriptFactsSnapshot)?.lessonFacts ?? []).map(({ kind, text }) => ({ kind, text })),
      averages: { A: average("scoreA"), B: average("scoreB"), C: average("scoreC"), D: average("scoreD") },
      pendingDraftCount: isCheckpoint ? 0 : pendingDrafts.filter((draft) => draft.sessionCode === session.code).length,
      feedbackHistoryFound: !isCheckpoint && feedbackSessionIds.has(session.id),
      href: sessionHref(session),
    };
  });

  const selectedMetricByStudent = new Map<string, typeof currentMetrics[number]>();
  for (const metric of ordinaryMetrics) {
    if (!metric.sessionId) continue;
    const current = selectedMetricByStudent.get(metric.studentId);
    const currentSession = current?.sessionId ? sessionById.get(current.sessionId) : null;
    const nextSession = sessionById.get(metric.sessionId);
    if (!current || (nextSession?.semesterNumber ?? 0) >= (currentSession?.semesterNumber ?? 0)) {
      selectedMetricByStudent.set(metric.studentId, metric);
    }
  }
  const historyByStudent = new Map<string, typeof ordinaryHistoricalMetrics>();
  for (const metric of ordinaryHistoricalMetrics) historyByStudent.set(metric.studentId, [...(historyByStudent.get(metric.studentId) ?? []), metric]);
  const selectedSessionIds = regularSessionIds;
  const studentFacts: TeachingStudentFact[] = students.flatMap((student) => {
    const participated = sessions.filter((session) => sessionStudentIds.get(session.id)?.has(student.id));
    if (!participated.length) return [];
    const regularParticipated = participated.filter((session) => isRegularSession(session));
    const checkpointParticipated = participated.filter((session) => !isRegularSession(session));
    const selectedMetric = selectedMetricByStudent.get(student.id);
    const history = [...(historyByStudent.get(student.id) ?? [])]
      .filter((metric): metric is typeof metric & { session: NonNullable<typeof metric.session> } => Boolean(metric.session))
      .sort((left, right) => (
      left.session.date.localeCompare(right.session.date)
      || left.session.semesterNumber - right.session.semesterNumber
      ));
    const previous = [...history].reverse().find((metric) => !selectedSessionIds.has(metric.session.id));
    const selectedComposite = selectedMetric ? composite(selectedMetric) : null;
    const previousComposite = previous ? composite(previous) : null;
    return [{
      id: student.id,
      name: student.name,
      className: student.class.name ?? student.class.code,
      sessionCodes: regularParticipated.map((session) => session.code),
      checkpointSessionCodes: checkpointParticipated.map((session) => session.code),
      checkpointEvidenceCount: [
        ...metrics.filter((metric) => metric.studentId === student.id && metric.sessionId && !regularSessionIds.has(metric.sessionId)),
        ...attendances.filter((attendance) => attendance.studentId === student.id && !regularSessionIds.has(attendance.sessionId)),
        ...events.filter((event) => event.studentId === student.id && !regularSessionIds.has(event.sessionId)),
        ...selectedCommunications.filter((communication) => communication.studentId === student.id && !regularSessionIds.has(communication.sessionId)),
      ].length,
      selectedComposite,
      previousComposite,
      change: selectedComposite !== null && previousComposite !== null ? round(selectedComposite - previousComposite) : null,
      eventCount: events.filter((event) => event.studentId === student.id && regularSessionIds.has(event.sessionId)).length,
      transcriptEvents: events.filter((event) => event.studentId === student.id && event.transcriptDraftId && regularSessionIds.has(event.sessionId))
        .map((event) => ({ sessionId: event.sessionId, type: event.type, description: event.description })),
      communicationCount: ordinaryCommunicationInputs.filter((communication) => communication.studentId === student.id).length,
      href: `/students/${encodeURIComponent(student.id)}?semesterId=${encodeURIComponent(resolved.semester.id)}`,
    }];
  });

  const pendingItems: TeachingSummaryFacts["pendingItems"] = [];
  for (const session of sessionFacts) {
    if (session.isCheckpoint) continue;
    const sessionDefinition = sessionById.get(session.id);
    const hasEnabledClassroomDimension = (["A", "B", "C"] as const).some((dimension) => metricEnabled(sessionDefinition, dimension));
    const missingMetrics = hasEnabledClassroomDimension
      ? Math.max(0, session.studentCount - session.metricRecordedCount)
      : 0;
    const missingAttendance = Math.max(0, session.studentCount - session.attendanceRecordedCount);
    if (missingMetrics) pendingItems.push({ type: "missing-metrics", label: "评分未完整记录", count: missingMetrics, sessionCode: session.code, href: session.href });
    if (missingAttendance) pendingItems.push({ type: "missing-attendance", label: "考勤未完整记录", count: missingAttendance, sessionCode: session.code, href: session.href });
    const transcriptDraftCount = pendingDrafts.filter((draft) => draft.sessionCode === session.code && draft.kind === "classroom_transcript").length;
    if (session.pendingDraftCount > transcriptDraftCount) pendingItems.push({ type: "pending-drafts", label: "存在待复核草案", count: session.pendingDraftCount - transcriptDraftCount, sessionCode: session.code, href: "/review" });
    if (transcriptDraftCount) pendingItems.push({ type: "pending-drafts", label: "逐字稿待处理", count: transcriptDraftCount, sessionCode: session.code, href: `/feedback?semesterId=${encodeURIComponent(resolved.semester.id)}&sessionCode=${encodeURIComponent(session.code)}&view=intake` });
    if (!session.feedbackHistoryFound) pendingItems.push({ type: "feedback-history-missing", label: "未发现反馈计划", count: 1, sessionCode: session.code, href: `/feedback?semesterId=${encodeURIComponent(resolved.semester.id)}&sessionCode=${encodeURIComponent(session.code)}` });
  }

  const facts: TeachingSummaryFacts = {
    scope: request.scope,
    scopeKey: scopeKey(request.scope),
    semester: resolved.semester,
    date: resolved.date,
    totals: {
      sessionCount: sessionFacts.length,
      regularSessionCount: regularSessions.length,
      checkpointSessionCount: sessionFacts.length - regularSessions.length,
      classCount: new Set(regularSessions.map((session) => session.classId ?? "__school__")).size,
      coveredStudentCount: studentFacts.filter((student) => student.sessionCodes.length > 0).length,
      metricRecordedCount: sessionFacts
        .filter((session) => !session.isCheckpoint)
        .reduce((sum, session) => sum + session.metricRecordedCount, 0),
      attendanceRecordedCount: ordinaryAttendances.length,
      presentCount: ordinaryAttendances.filter((attendance) => attendance.present).length,
      absentCount: ordinaryAttendances.filter((attendance) => !attendance.present).length,
      eventCount: events.filter((event) => regularSessionIds.has(event.sessionId)).length,
      pendingDraftCount: pendingDrafts.filter((draft) => {
        const session = sessions.find((item) => item.code === draft.sessionCode);
        return session ? isRegularSession(session) : true;
      }).length,
      missingFeedbackHistoryCount: sessionFacts.filter((session) => !session.isCheckpoint && !session.feedbackHistoryFound).length,
      communicationCount: ordinaryCommunicationInputs.length,
      communicationInputTruncated,
    },
    sessions: sessionFacts,
    students: studentFacts,
    pendingItems,
  };

  const studentReferences = new Map(students.map((student, index) => [
    `S${String(index + 1).padStart(3, "0")}`,
    { id: student.id, name: student.name, href: `/students/${encodeURIComponent(student.id)}?semesterId=${encodeURIComponent(resolved.semester.id)}` },
  ]));
  const sessionReferences = new Map(sessions.map((session, index) => [
    `X${String(index + 1).padStart(3, "0")}`,
    { id: session.id, code: session.code, date: session.date, href: sessionHref(session) },
  ]));
  const communicationReferences = new Map(communicationInputs.map((communication, index) => [
    `C${String(index + 1).padStart(3, "0")}`,
    {
      ...communication,
      href: `/students/${encodeURIComponent(communication.studentId)}?semesterId=${encodeURIComponent(resolved.semester.id)}`,
    },
  ]));
  const studentRefById = new Map([...studentReferences].map(([ref, student]) => [student.id, ref]));
  const sessionRefById = new Map([...sessionReferences].map(([ref, session]) => [session.id, ref]));

  const promptPayload = {
    facts: {
      scope: facts.scope,
      date: facts.date,
      totals: facts.totals,
      sessions: facts.sessions.map((session) => ({
        ref: sessionRefById.get(session.id),
        type: session.type,
        displayLabel: session.displayLabel,
        isCheckpoint: session.isCheckpoint,
        config: session.config,
        className: session.className,
        studentCount: session.studentCount,
        metrics: session.isCheckpoint ? null : session.averages,
        presentCount: session.isCheckpoint ? null : session.presentCount,
        absentCount: session.isCheckpoint ? null : session.absentCount,
        eventCount: session.isCheckpoint ? null : session.eventCount,
        actualLessonFacts: session.transcriptLessonFacts ?? [],
        checkpointEvidence: session.isCheckpoint ? {
          metrics: session.evidenceMetricRecordedCount,
          attendance: session.evidenceAttendanceRecordedCount,
          events: session.evidenceEventCount,
          communications: session.evidenceCommunicationCount,
          metricDetails: session.checkpointMetricEvidence.map((metric) => ({
            metricRef: metric.metricId,
            studentRef: studentRefById.get(metric.studentId),
            rawScore: metric.rawScore,
            maxScore: metric.maxScore,
            assessmentStatus: metric.assessmentStatus,
            conversionRuleVersion: metric.conversionRuleVersion,
            derivedScoreA: metric.derivedScoreA,
            descriptorA: metric.descriptorA,
          })),
          comparabilityNote: CHECKPOINT_EVIDENCE_COMPARABILITY_NOTE,
        } : null,
        pendingDraftCount: session.pendingDraftCount,
        feedbackHistoryFound: session.feedbackHistoryFound,
      })),
      students: facts.students.map((student) => ({
        ref: studentRefById.get(student.id),
        className: student.className,
        selectedComposite: student.selectedComposite,
        previousComposite: student.previousComposite,
        change: student.change,
        eventCount: student.eventCount,
        transcriptEvents: (student.transcriptEvents ?? [])
          .map((event) => ({ sessionRef: sessionRefById.get(event.sessionId), type: event.type, description: event.description })),
        checkpointSessionCodes: student.checkpointSessionCodes,
        checkpointEvidenceCount: student.checkpointEvidenceCount,
      })),
      pendingItems: facts.pendingItems.map((item) => {
        const { href, ...withoutHref } = item;
        void href;
        return withoutHref;
      }),
    },
    communications: [...communicationReferences].map(([ref, communication]) => ({
      ref,
      studentRef: studentRefById.get(communication.studentId),
      sessionRef: sessionRefById.get(communication.sessionId),
      target: communication.target,
      occurredAt: communication.occurredAt,
      category: communication.category,
      priority: communication.priority,
      summary: communication.summary,
    })),
  };
  const sourceFingerprint = stableHash({ facts, communications: communicationInputs, includeCommunications: request.includeCommunications });
  return {
    facts,
    sourceFingerprint,
    references: {
      students: studentReferences,
      sessions: sessionReferences,
      communications: communicationReferences,
    },
    promptPayload,
    involvedStudentIds: new Set(studentFacts.map((student) => student.id)),
  };
}

function resolveEvidence(
  item: TeachingInterpretation["classComparisons"][number],
  references: ReferenceRegistry,
): TeachingEvidenceItem {
  const students = item.studentRefs.map((ref) => references.students.get(ref));
  const sessions = item.sessionRefs.map((ref) => references.sessions.get(ref));
  const communications = item.communicationRefs.map((ref) => references.communications.get(ref));
  if ([...students, ...sessions, ...communications].some((value) => !value)) {
    throw new Error("llm_reference_invalid");
  }
  return {
    title: item.title,
    detail: item.detail,
    sources: {
      students: students.filter((value): value is NonNullable<typeof value> => Boolean(value)),
      sessions: sessions.filter((value): value is NonNullable<typeof value> => Boolean(value)),
      communications: communications.filter((value): value is NonNullable<typeof value> => Boolean(value)),
    },
  };
}

function resolveInterpretation(value: unknown, references: ReferenceRegistry) {
  const parsed = TeachingInterpretationSchema.parse(value);
  const resolveItems = (items: TeachingInterpretation["classComparisons"]) => (
    items.map((item) => resolveEvidence(item, references))
  );
  const observationCandidates: ResolvedObservationCandidate[] = parsed.observationCandidates.map((candidate) => {
    const student = references.students.get(candidate.studentRef);
    const communications = candidate.communicationRefs.map((ref) => references.communications.get(ref));
    const sessions = candidate.sessionRefs.map((ref) => references.sessions.get(ref));
    if (!student || communications.some((communication) => !communication) || sessions.some((session) => !session)) {
      throw new Error("llm_reference_invalid");
    }
    const validCommunications = communications.filter((value): value is NonNullable<typeof value> => Boolean(value));
    if (validCommunications.some((communication) => communication.studentId !== student.id)) {
      throw new Error("llm_reference_invalid");
    }
    return {
      studentId: student.id,
      kind: candidate.kind,
      topic: candidate.topic,
      title: candidate.title,
      evidenceSummary: candidate.evidenceSummary,
      communicationIds: validCommunications.map((communication) => communication.id),
      relatedSessionId: sessions.find((session) => session)?.id ?? validCommunications[0]?.sessionId ?? null,
    };
  });
  return {
    interpretation: {
      overview: parsed.overview,
      classComparisons: resolveItems(parsed.classComparisons),
      noteworthyChanges: resolveItems(parsed.noteworthyChanges),
      suggestedActions: resolveItems(parsed.suggestedActions),
    } satisfies ResolvedTeachingInterpretation,
    observationCandidates,
  };
}

function parseCachedResult(value: string): ResolvedTeachingInterpretation | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed as ResolvedTeachingInterpretation : null;
  } catch {
    return null;
  }
}

function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const direct = (error as { status?: unknown }).status;
  if (typeof direct === "number") return direct;
  const nested = (error as { response?: { status?: unknown } }).response?.status;
  return typeof nested === "number" ? nested : null;
}

function canRetryWithoutStructuredMode(error: unknown) {
  // OpenAI-compatible providers often return a generic 400 when response_format
  // is unsupported. The response is still parsed and reference-validated locally.
  return [400, 422].includes(errorStatus(error) ?? 0);
}

function parseModelJson(content: string) {
  const trimmed = content.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  return JSON.parse(trimmed) as unknown;
}

async function generateStructuredInterpretation(
  prompt: string,
  modelName: string,
  plainOnly = false,
) {
  const client = createLLMClient();
  const base = {
    model: modelName,
    messages: [{ role: "user" as const, content: prompt }],
    // 当前 DeepSeek 配置接受 low、拒绝 none。提高预算是为了给低强度推理
    // 和结构化正文同时留出空间；实际用量仍由模型按完成时停止决定。
    ...getLLMCompletionOptions(undefined, 8192, true),
  };
  const contentOf = (response: { choices?: Array<{ message?: { content?: string | null } }> }) => {
    const content = response.choices?.[0]?.message?.content;
    if (!content) {
      const finishReason = (response as { choices?: Array<{ finish_reason?: string | null }> })
        .choices?.[0]?.finish_reason;
      throw new Error(finishReason === "length" ? "llm_output_truncated" : "llm_output_empty");
    }
    return content;
  };

  if (!plainOnly) {
    try {
      const response = await client.chat.completions.create({
        ...base,
        response_format: {
          type: "json_schema",
          json_schema: { name: "teaching_summary", strict: true, schema: interpretationJsonSchema },
        },
      });
      return parseModelJson(contentOf(response));
    } catch (error) {
      if (!canRetryWithoutStructuredMode(error)) throw error;
    }

    try {
      const response = await client.chat.completions.create({
        ...base,
        response_format: { type: "json_object" },
      });
      return parseModelJson(contentOf(response));
    } catch (error) {
      if (!canRetryWithoutStructuredMode(error)) throw error;
    }
  }

  const response = await client.chat.completions.create({
    ...base,
    messages: [{
      role: "user" as const,
      content: `${prompt}\n\n严格要求：只返回符合上述字段的 JSON 对象，不要 Markdown、解释或前后缀。`,
    }],
  });
  return parseModelJson(contentOf(response));
}

async function observationsForContext(context: TeachingSummaryContext, db: PrismaClient) {
  const rows = await listTeacherObservations({ semesterId: context.facts.semester.id, limit: 100 }, db);
  return rows.filter((row) => context.involvedStudentIds.has(row.student.id));
}

export async function getTeachingSummary(
  request: TeachingSummaryRequest,
  db: PrismaClient = prisma,
): Promise<TeachingSummaryBundle> {
  const context = await buildTeachingSummaryContext(request, db);
  const modelName = getLLMModel();
  const cache = await db.teachingSummaryCache.findUnique({
    where: {
      scopeType_scopeKey_includeCommunications: {
        scopeType: request.scope.type,
        scopeKey: context.facts.scopeKey,
        includeCommunications: request.includeCommunications,
      },
    },
  });
  const valid = cache
    && cache.sourceFingerprint === context.sourceFingerprint
    && cache.promptVersion === PROMPT_VERSION
    && cache.modelName === modelName;
  return {
    facts: context.facts,
    analysis: valid ? parseCachedResult(cache.resultJson) : null,
    observations: await observationsForContext(context, db),
    cache: {
      status: valid ? "hit" : cache ? "stale" : "miss",
      generatedAt: cache?.generatedAt.toISOString() ?? null,
    },
  };
}

export async function generateTeachingSummary(
  request: TeachingSummaryRequest,
  db: PrismaClient = prisma,
): Promise<TeachingSummaryBundle> {
  const context = await buildTeachingSummaryContext(request, db);
  const modelName = getLLMModel();
  const existing = await db.teachingSummaryCache.findUnique({
    where: {
      scopeType_scopeKey_includeCommunications: {
        scopeType: request.scope.type,
        scopeKey: context.facts.scopeKey,
        includeCommunications: request.includeCommunications,
      },
    },
  });
  const cacheValid = existing
    && existing.sourceFingerprint === context.sourceFingerprint
    && existing.promptVersion === PROMPT_VERSION
    && existing.modelName === modelName;
  if (cacheValid && !request.forceRefresh) {
    return {
      facts: context.facts,
      analysis: parseCachedResult(existing.resultJson),
      observations: await observationsForContext(context, db),
      cache: { status: "hit", generatedAt: existing.generatedAt.toISOString() },
    };
  }
  if (context.facts.sessions.length === 0) {
    return {
      facts: context.facts,
      analysis: null,
      observations: await observationsForContext(context, db),
      cache: { status: existing ? "stale" : "miss", generatedAt: existing?.generatedAt.toISOString() ?? null },
    };
  }

  const modelPromptPayload = replaceDatesInValue(context.promptPayload, context.facts.date);
  const prompt = `你是教师内部教学分析助手。只能依据输入中的确定性事实和已确认沟通摘要工作。
本次分析的目标日期作为“今天”的时间锚点。沟通和课堂历史中的时间由程序按实际发生时间换成今天、昨天、前天或更早；不要把历史证据归入今天，也不要在分析文字中附带精确日期。需要表达先后时使用相对时间。
所有数字必须照抄，不得自行计算或补写。每条分析必须引用提供的 S/X/C 短编号。
type=CHECKPOINT 的课次只是独立检查点证据，不能计入普通课次、班级均值、学生表现比较、缺失反馈提醒或风险判断；如需提及，只能明确标注为检查点证据。只有 type=REGULAR 的课次参与普通统计。
检查点的原始分、满分、状态、换算规则和派生 A 只可作为该次检查点的受控证据；不同学校、试卷或换算规则不可直接比较，不得平均、排名、补成课堂分数、推导风险或续班/CRM 结论。null 表示未记录，不是 0。
一般观察不是警告。只有沟通内容与课堂事实有明确呼应、冲突、重复关切、关注升级或未兑现教师承诺时，才输出 observationCandidates。
没有证据时返回空数组。不要输出家长话术，不要评价人格。

输出必须严格使用以下 JSON 结构和字段名，不得改名、缩写或增加字段：
{
  "overview": "字符串或 null",
  "classComparisons": [{ "title": "字符串", "detail": "字符串", "studentRefs": ["S001"], "sessionRefs": ["X001"], "communicationRefs": ["C001"] }],
  "noteworthyChanges": [{ "title": "字符串", "detail": "字符串", "studentRefs": [], "sessionRefs": ["X001"], "communicationRefs": [] }],
  "suggestedActions": [{ "title": "字符串", "detail": "字符串", "studentRefs": ["S001"], "sessionRefs": [], "communicationRefs": [] }],
  "observationCandidates": [{
    "studentRef": "S001",
    "kind": "repeated-parent-concern | classroom-alignment | classroom-conflict | pending-teacher-commitment | concern-escalation",
    "topic": "learning-progress | learning-difficulty | learning-habit | learning-method | learning-confidence | parent-concern | feedback-preference | teacher-commitment | temporary-learning-context",
    "title": "字符串",
    "evidenceSummary": "字符串",
    "communicationRefs": ["C001"],
    "sessionRefs": ["X001"]
  }]
}
每个 classComparisons、noteworthyChanges、suggestedActions 项至少引用一个真实短编号。每个 observationCandidates 项必须引用至少一条真实 C 编号；未纳入沟通时 observationCandidates 必须为空数组。

输入：
${JSON.stringify(modelPromptPayload)}`;

  const resolved = await withLLMCacheOperation("daily-report", "生成教师教学总结", async () => {
    const first = await generateStructuredInterpretation(prompt, modelName);
    try {
      return replaceDatesInValue(resolveInterpretation(first, context.references), context.facts.date);
    } catch (error) {
      if (!(error instanceof z.ZodError) && !(error instanceof Error && error.message === "llm_reference_invalid")) {
        throw error;
      }
      // 某些 OpenAI-compatible 模型不支持 response_format。首次自由 JSON 偏离契约时，
      // 只进行一次明确纠错；第二次仍不合格则交给 API 返回可操作错误。
      const corrected = await generateStructuredInterpretation(
        `${prompt}\n\n上一次输出未通过结构或来源校验。请逐字使用上面的字段名和枚举，只返回完整 JSON 对象。`,
        modelName,
        true,
      );
      return replaceDatesInValue(resolveInterpretation(corrected, context.references), context.facts.date);
    }
  });
  if (request.includeCommunications) {
    await persistObservationCandidates(db, resolved.observationCandidates, OBSERVATION_VERSION);
  } else if (resolved.observationCandidates.length) {
    throw new Error("llm_reference_invalid");
  }
  const generatedAt = new Date();
  await db.teachingSummaryCache.upsert({
    where: {
      scopeType_scopeKey_includeCommunications: {
        scopeType: request.scope.type,
        scopeKey: context.facts.scopeKey,
        includeCommunications: request.includeCommunications,
      },
    },
    create: {
      scopeType: request.scope.type,
      scopeKey: context.facts.scopeKey,
      includeCommunications: request.includeCommunications,
      sourceFingerprint: context.sourceFingerprint,
      resultJson: JSON.stringify(resolved.interpretation),
      promptVersion: PROMPT_VERSION,
      modelName,
      generatedAt,
    },
    update: {
      sourceFingerprint: context.sourceFingerprint,
      resultJson: JSON.stringify(resolved.interpretation),
      promptVersion: PROMPT_VERSION,
      modelName,
      generatedAt,
    },
  });
  const classIds = [...new Set(context.facts.sessions.flatMap((session) => session.classId ? [session.classId] : []))];
  await recordSuccessfulGeneration({
    taskType: "teaching-summary",
    stage: "interpretation",
    semesterId: context.facts.semester.id,
    classId: classIds.length === 1 ? classIds[0] : null,
    sessionId: request.scope.type === "session" ? context.facts.sessions[0]?.id ?? null : null,
    sourceRefs: [
      ...context.facts.sessions.map((session) => ({ type: "session" as const, id: session.id })),
      ...context.facts.students.map((student) => ({ type: "student" as const, id: student.id })),
    ],
    promptVersion: PROMPT_VERSION,
    inputSnapshot: { facts: context.facts, includeCommunications: request.includeCommunications },
    outputSnapshot: { analysis: resolved.interpretation },
  }, db).catch(() => undefined);
  if (classIds.length === 1) await compactHotGenerationRecordsForClass(classIds[0], db).catch(() => undefined);
  return {
    facts: context.facts,
    analysis: resolved.interpretation,
    observations: await observationsForContext(context, db),
    cache: { status: "hit", generatedAt: generatedAt.toISOString() },
  };
}
