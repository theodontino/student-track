import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";

export interface StepInboxSessionSummary {
  sessionId: string;
  sessionCode: string;
  date: string;
  lessonNumber: number | null;
  displayLabel: string | null;
  classCode: string | null;
  className: string | null;
  semesterName: string;
  channels: string[];
  latestTransfer: {
    id: string;
    direction: string;
    channel: string;
    transferId: string;
    revision: number;
    status: string;
    resultCode: string | null;
    studentCount: number;
    draftId: string | null;
    draftStatus: string | null;
    createdAt: string;
    committedAt: string | null;
  } | null;
  recording: {
    id: string;
    status: string;
    totalSegments: number;
    receivedSegments: number;
    totalBytes: number;
    durationMs: number;
    transcriptDraftId: string | null;
  } | null;
  elementEncounterCount: number;
  updatedAt: string;
}

export async function listStepInboxSessions(
  options: { limit?: number; semesterId?: string } = {},
  db: PrismaClient = defaultPrisma,
): Promise<StepInboxSessionSummary[]> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const sessions = await db.classSession.findMany({
    where: {
      ...(options.semesterId ? { semesterId: options.semesterId } : {}),
      OR: [
        { stepBridgeTransfers: { some: {} } },
        { recordings: { some: {} } },
        { stepElementEncounters: { some: { deletedAt: null } } },
      ],
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    take: limit,
    select: {
      id: true,
      code: true,
      date: true,
      lessonNumber: true,
      displayLabel: true,
      createdAt: true,
      semester: { select: { name: true } },
      class: { select: { code: true, name: true } },
      stepBridgeTransfers: {
        orderBy: [{ createdAt: "desc" }],
        take: 10,
        select: {
          id: true,
          direction: true,
          channel: true,
          transferId: true,
          revision: true,
          status: true,
          resultCode: true,
          studentCount: true,
          draftId: true,
          createdAt: true,
          updatedAt: true,
          committedAt: true,
          draft: { select: { status: true } },
        },
      },
      recordings: {
        orderBy: [{ createdAt: "desc" }],
        take: 1,
        select: {
          id: true,
          status: true,
          totalSegments: true,
          receivedSegments: true,
          totalBytes: true,
          transcriptDraftId: true,
          updatedAt: true,
          segments: { select: { durationMs: true } },
        },
      },
      _count: { select: { stepElementEncounters: { where: { deletedAt: null } } } },
    },
  });

  return sessions.map((s) => {
    const incoming = s.stepBridgeTransfers.find((t) => t.direction === "from_step") ?? s.stepBridgeTransfers[0] ?? null;
    const rec = s.recordings[0] ?? null;
    const channels = Array.from(new Set(s.stepBridgeTransfers.map((t) => t.channel)));
    const latestTs = Math.max(
      s.createdAt.getTime(),
      incoming ? incoming.updatedAt.getTime() : 0,
      rec ? rec.updatedAt.getTime() : 0,
    );
    return {
      sessionId: s.id,
      sessionCode: s.code,
      date: s.date,
      lessonNumber: s.lessonNumber,
      displayLabel: s.displayLabel,
      classCode: s.class?.code ?? null,
      className: s.class?.name ?? null,
      semesterName: s.semester.name,
      channels,
      latestTransfer: incoming
        ? {
            id: incoming.id,
            direction: incoming.direction,
            channel: incoming.channel,
            transferId: incoming.transferId,
            revision: incoming.revision,
            status: incoming.status,
            resultCode: incoming.resultCode,
            studentCount: incoming.studentCount,
            draftId: incoming.draftId,
            draftStatus: incoming.draft?.status ?? null,
            createdAt: incoming.createdAt.toISOString(),
            committedAt: incoming.committedAt?.toISOString() ?? null,
          }
        : null,
      recording: rec
        ? {
            id: rec.id,
            status: rec.status,
            totalSegments: rec.totalSegments,
            receivedSegments: rec.receivedSegments,
            totalBytes: rec.totalBytes,
            durationMs: rec.segments.reduce((acc, seg) => acc + seg.durationMs, 0),
            transcriptDraftId: rec.transcriptDraftId,
          }
        : null,
      elementEncounterCount: s._count.stepElementEncounters,
      updatedAt: new Date(latestTs).toISOString(),
    };
  });
}

export async function getStepSessionBundle(
  sessionId: string,
  db: PrismaClient = defaultPrisma,
) {
  const session = await db.classSession.findFirst({
    where: { OR: [{ id: sessionId }, { code: sessionId }] },
    select: {
      id: true,
      code: true,
      date: true,
      lessonNumber: true,
      displayLabel: true,
      semester: { select: { id: true, name: true } },
      class: { select: { id: true, code: true, name: true } },
      stepBridgeTransfers: {
        orderBy: [{ createdAt: "desc" }],
        select: {
          id: true,
          direction: true,
          channel: true,
          bundleSha256: true,
          transferId: true,
          revision: true,
          stepSessionId: true,
          status: true,
          resultCode: true,
          studentCount: true,
          draftId: true,
          createdAt: true,
          committedAt: true,
          draft: { select: { id: true, status: true, rawText: true } },
        },
      },
      recordings: {
        orderBy: [{ createdAt: "desc" }],
        select: {
          id: true,
          status: true,
          transferId: true,
          revision: true,
          totalSegments: true,
          receivedSegments: true,
          totalBytes: true,
          transcriptDraftId: true,
          createdAt: true,
          segments: {
            orderBy: { segmentIndex: "asc" },
            select: {
              id: true,
              segmentIndex: true,
              startedOffsetMs: true,
              durationMs: true,
              mimeType: true,
              sizeBytes: true,
              sha256: true,
            },
          },
        },
      },
      cardAssignments: { orderBy: { assignedAt: "asc" } },
      stepElementEncounters: {
        where: { deletedAt: null },
        orderBy: { occurredAt: "asc" },
        select: {
          id: true,
          encounterId: true, assignmentId: true, segmentIndex: true, segmentOffsetMs: true, sourceRevision: true, teacherRevision: true,
          studentId: true,
          studentNumber: true,
          studentName: true,
          elementNumber: true,
          elementSymbol: true,
          elementName: true,
          action: true,
          cardUid: true,
          occurredAt: true,
          endedAt: true,
          knowledgePointName: true,
          recordingId: true,
          audioOffsetMs: true,
          endedAudioOffsetMs: true,
        },
      },
    },
  });
  if (!session) throw new ServiceError("课次不存在", 404);
  return session;
}
