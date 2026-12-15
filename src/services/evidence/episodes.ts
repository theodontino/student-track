import { prisma } from "@/lib/prisma";

export type EvidenceAuthorization = { classIds: string[]; studentIds: string[] };
export type EvidenceScope = {
  semesterId: string;
  studentIds: string[];
  classIds: string[];
  from: string; // inclusive YYYY-MM-DD
  through: string; // inclusive YYYY-MM-DD
  asOf: Date;
};

export type EvidenceRef =
  | { type: "question_response"; id: string; version: string }
  | { type: "event"; id: string }
  | { type: "recording"; id: string; offsetMs: number; segmentIndex: number; sha256: string }
  | { type: "step_transfer"; id: string; revision: number };

export type EvidenceEpisode = {
  canonicalKey: string;
  studentId: string;
  classId: string;
  sessionId: string | null;
  occurredAt: string | null;
  timePrecision: "day" | "source" | "unknown";
  recordedAt: string;
  kind: "question_response" | "event";
  description: string | null;
  result: { submissionStatus: string; assistLevel: string; outcome: string } | null;
  evidence: EvidenceRef[];
};

export type Opportunity = {
  studentId: string;
  classId: string;
  sessionId: string | null;
  sourceId: string;
  kind: "question" | "attendance";
  outcome: "submitted" | "missing" | "not_assigned" | "absent" | "unknown";
  observation: "unknown";
};

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function validDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** Live projection only: deleted sources disappear and past revisions cannot be reconstructed. */
/** Authorization must be supplied separately by a trusted caller. Candidate matching is not performed. */
export async function queryEvidenceEpisodes(
  scope: EvidenceScope,
  authorization: EvidenceAuthorization,
): Promise<{ episodes: EvidenceEpisode[]; opportunities: Opportunity[]; crossSourceMatching: "not_evaluated" }> {
  if (
    !scope.semesterId ||
    !authorization ||
    !Array.isArray(authorization.studentIds) ||
    !Array.isArray(authorization.classIds) ||
    !validDate(scope.from) ||
    !validDate(scope.through) ||
    scope.from > scope.through ||
    !Number.isFinite(scope.asOf.valueOf())
  )
    throw new Error("Invalid evidence time window");
  const students = scope.studentIds.filter((id) => authorization.studentIds.includes(id));
  const classes = scope.classIds.filter((id) => authorization.classIds.includes(id));
  if (!students.length || !classes.length)
    return { episodes: [], opportunities: [], crossSourceMatching: "not_evaluated" };
  // Day-only source dates are included only after the entire UTC day has elapsed.
  const lastCompleteDay = new Date(scope.asOf.valueOf() - 86400000).toISOString().slice(0, 10);
  const through = scope.through < lastCompleteDay ? scope.through : lastCompleteDay;
  const sessionWhere = {
    semesterId: scope.semesterId,
    classId: { in: classes },
    date: { gte: scope.from, lte: through },
    semester: { deletedAt: null },
    class: { deletedAt: null, semesterId: scope.semesterId },
  };
  const [events, responses, attendance] = await Promise.all([
    prisma.event.findMany({
      where: { studentId: { in: students }, session: sessionWhere, createdAt: { lte: scope.asOf } },
      include: {
        session: { select: { classId: true, date: true } },
        recording: {
          select: {
            id: true,
            sessionId: true,
            createdAt: true,
            segments: {
              where: { createdAt: { lte: scope.asOf } },
              select: { segmentIndex: true, startedOffsetMs: true, durationMs: true, sha256: true },
            },
          },
        },
      },
    }),
    prisma.studentQuestionResponse.findMany({
      where: {
        studentId: { in: students },
        classId: { in: classes },
        occurredAt: { gte: scope.from, lte: `${scope.through}\uffff` },
        createdAt: { lte: scope.asOf },
        updatedAt: { lte: scope.asOf },
        class: { deletedAt: null, semesterId: scope.semesterId, semester: { deletedAt: null } },
        OR: [
          { sessionId: null },
          {
            session: {
              semesterId: scope.semesterId,
              classId: { in: classes },
              semester: { deletedAt: null },
              class: { deletedAt: null, semesterId: scope.semesterId },
            },
          },
        ],
      },
      include: { session: { select: { classId: true, semesterId: true } } },
    }),
    prisma.attendance.findMany({
      where: { studentId: { in: students }, session: sessionWhere, createdAt: { lte: scope.asOf } },
      include: { session: { select: { classId: true } } },
    }),
  ]);
  const transferGroups = new Map<string, { id: string; revision: number }[]>();
  const sessionIds = [
    ...new Set(
      events
        .filter((event) => event.stepBridgeSessionId && event.stepBridgeRevision !== null)
        .map((event) => event.sessionId),
    ),
  ];
  // Bound the IN list independently of the number of events.
  for (let i = 0; i < sessionIds.length; i += 400) {
    const transfers = await prisma.stepBridgeTransfer.findMany({
      where: {
        sessionId: { in: sessionIds.slice(i, i + 400) },
        status: "committed",
        committedAt: { lte: scope.asOf },
        updatedAt: { lte: scope.asOf },
      },
      select: { id: true, sessionId: true, stepSessionId: true, revision: true },
    });
    for (const transfer of transfers) {
      if (!transfer.stepSessionId) continue;
      const key = JSON.stringify([transfer.sessionId, transfer.stepSessionId, transfer.revision]);
      const group = transferGroups.get(key) ?? [];
      group.push(transfer);
      transferGroups.set(key, group);
    }
  }
  const episodes: EvidenceEpisode[] = events.map((event) => {
    const evidence: EvidenceRef[] = [{ type: "event", id: event.id }];
    const offset = event.audioOffsetMs;
    if (
      event.recording &&
      event.recording.sessionId === event.sessionId &&
      event.recording.createdAt <= scope.asOf &&
      offset !== null &&
      offset >= 0
    ) {
      const segments = event.recording.segments.filter(
        (segment) =>
          segment.startedOffsetMs >= 0 &&
          offset >= segment.startedOffsetMs &&
          offset < segment.startedOffsetMs + segment.durationMs,
      );
      if (segments.length === 1 && /^[a-f0-9]{64}$/i.test(segments[0].sha256)) {
        evidence.push({
          type: "recording",
          id: event.recording.id,
          offsetMs: offset,
          segmentIndex: segments[0].segmentIndex,
          sha256: segments[0].sha256,
        });
      }
    }
    const matches =
      transferGroups.get(JSON.stringify([event.sessionId, event.stepBridgeSessionId, event.stepBridgeRevision])) ??
      [];
    if (matches.length === 1)
      evidence.push({ type: "step_transfer", id: matches[0].id, revision: matches[0].revision });
    return {
      canonicalKey: `event:${event.id}`,
      studentId: event.studentId,
      classId: event.session.classId!,
      sessionId: event.sessionId,
      occurredAt: event.session.date,
      timePrecision: "day",
      recordedAt: event.createdAt.toISOString(),
      kind: "event",
      description: event.description,
      result: null,
      evidence,
    };
  });
  const opportunities: Opportunity[] = attendance.map((row) => ({
    studentId: row.studentId,
    classId: row.session.classId!,
    sessionId: row.sessionId,
    sourceId: row.id,
    kind: "attendance",
    outcome: row.present ? "unknown" : "absent",
    observation: "unknown",
  }));
  for (const row of responses) {
    // Contradictory lineage cannot safely be assigned to either class.
    if (row.session && (row.session.classId !== row.classId || row.session.semesterId !== scope.semesterId)) continue;
    // String dates are accepted only when their calendar day is valid and in range.
    const day = row.occurredAt.slice(0, 10);
    if (!validDate(day) || day < scope.from || day > scope.through) continue;
    const isDay = row.occurredAt === day;
    if (isDay) {
      if (day > through) continue;
    } else {
      // Require an explicit offset: local time without a zone cannot be compared safely.
      if (
        !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
          row.occurredAt,
        )
      )
        continue;
      const instant = new Date(row.occurredAt);
      if (!Number.isFinite(instant.valueOf()) || instant > scope.asOf) continue;
    }
    const outcome =
      row.submissionStatus === "submitted" ||
      row.submissionStatus === "missing" ||
      row.submissionStatus === "not_assigned"
        ? row.submissionStatus
        : "unknown";
    opportunities.push({
      studentId: row.studentId,
      classId: row.classId!,
      sessionId: row.sessionId,
      sourceId: row.id,
      kind: "question",
      outcome,
      observation: "unknown",
    });
    if (outcome !== "submitted") continue;
    episodes.push({
      canonicalKey: `question_response:${row.idempotencyKey}`,
      studentId: row.studentId,
      classId: row.classId!,
      sessionId: row.sessionId,
      occurredAt: row.occurredAt,
      timePrecision: isDay ? "day" : "source",
      recordedAt: row.createdAt.toISOString(),
      kind: "question_response",
      description: null,
      result: { submissionStatus: row.submissionStatus, assistLevel: row.assistLevel, outcome: row.outcome },
      evidence: [{ type: "question_response", id: row.id, version: row.questionVersionId }],
    });
  }
  episodes.sort(
    (a, b) => (a.occurredAt ?? "").localeCompare(b.occurredAt ?? "") || a.canonicalKey.localeCompare(b.canonicalKey),
  );
  return { episodes, opportunities, crossSourceMatching: "not_evaluated" };
}
