import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { processSessionRecording } from "@/services/session-recording-processing-service";
import { ServiceError } from "@/services/service-error";
import {
  getSessionRecording,
  listSessionRecordings,
  listStudentPhotos,
  reviewStudentPhoto,
} from "@/services/student-media-service";
import {
  importWcgStudentPhotoCandidate,
  listWcgStudentPhotoCandidates,
} from "@/services/wcg-student-photo-service";

export type MediaAgentOperation = Extract<AgentOperation, { operation:
  "list_session_recordings" | "get_session_recording" | "process_session_recording" |
  "list_student_photos" | "review_student_photo" | "list_wcg_student_photo_candidates" |
  "import_wcg_student_photo"
}>;

function recordingView(recording: Awaited<ReturnType<typeof getSessionRecording>>) {
  return {
    id: recording.id,
    sessionId: recording.sessionId,
    session: recording.session,
    sourceType: recording.sourceType,
    sourceSessionId: recording.sourceSessionId,
    transferId: recording.transferId,
    revision: recording.revision,
    status: recording.status,
    totalSegments: recording.totalSegments,
    receivedSegments: recording.receivedSegments,
    totalBytes: recording.totalBytes,
    manifestSha256: recording.manifestSha256,
    processingErrorCode: recording.processingErrorCode,
    transcriptDraft: recording.transcriptDraft,
    segments: recording.segments.map((segment) => ({
      segmentIndex: segment.segmentIndex,
      startedOffsetMs: segment.startedOffsetMs,
      durationMs: segment.durationMs,
      mimeType: segment.mimeType,
      sizeBytes: segment.sizeBytes,
      sha256: segment.sha256,
    })),
    createdAt: recording.createdAt,
    updatedAt: recording.updatedAt,
  };
}

function photoView(photo: Awaited<ReturnType<typeof listStudentPhotos>>[number]) {
  return {
    id: photo.id,
    studentId: photo.studentId,
    sourceType: photo.sourceType,
    sourceId: photo.sourceId,
    status: photo.status,
    mimeType: photo.mimeType,
    sizeBytes: photo.sizeBytes,
    width: photo.width,
    height: photo.height,
    sha256: photo.sha256,
    avatarSha256: photo.avatarSha256,
    reviewedAt: photo.reviewedAt,
    createdAt: photo.createdAt,
    updatedAt: photo.updatedAt,
  };
}

function stateForRecording(status: string) {
  return ["receiving", "review_pending", "failed"].includes(status)
    ? "needs_attention" as const
    : "completed" as const;
}

function nextForRecording(recording: ReturnType<typeof recordingView>) {
  if (recording.status === "transcribed") return ["get_session_recording", "process_session_recording"];
  if (recording.status === "ready" || recording.status === "failed") return ["process_session_recording", "get_session_recording"];
  if (recording.status === "review_pending") return ["get_transcript_workspace", "review_transcript_draft"];
  if (recording.status === "completed") return ["get_transcript_workspace", "list_session_facts"];
  return ["get_session_recording"];
}

async function audit(operation: string, targetType: string, targetId: string) {
  await prisma.systemLog.create({
    data: { action: `agent.${operation}`, targetType, targetId, detail: JSON.stringify({ origin: "agent" }) },
  }).catch(() => undefined);
}

export async function runAgentMediaOperation(input: MediaAgentOperation) {
  try {
    if (input.operation === "list_session_recordings") {
      const recordings = await listSessionRecordings(input.sessionId);
      const items = await Promise.all(recordings.map((recording) => getSessionRecording(recording.id).then(recordingView)));
      return {
        operation: input.operation,
        state: items.some((item) => stateForRecording(item.status) === "needs_attention") ? "needs_attention" as const : "completed" as const,
        resource: { recordings: items },
        next: ["get_session_recording", "process_session_recording"],
        retryable: false,
      };
    }
    if (input.operation === "get_session_recording") {
      const recording = recordingView(await getSessionRecording(input.recordingId));
      const text = input.includeTranscript ? await prisma.recordingTranscript.findUnique({ where: { recordingId: recording.id } }) : null;
      return { operation: input.operation, state: stateForRecording(recording.status),
        resource: input.includeTranscript ? { ...recording, transcript: text?.transcript ?? null } : recording,
        next: nextForRecording(recording), retryable: recording.status === "failed" };
    }
    if (input.operation === "process_session_recording") {
      const recording = recordingView(await processSessionRecording(input.recordingId, { transcribeOnly: input.transcribeOnly }));
      await audit(input.operation, "SessionRecording", recording.id);
      return { operation: input.operation, state: stateForRecording(recording.status), resource: recording,
        next: nextForRecording(recording), retryable: recording.status === "failed" };
    }
    if (input.operation === "list_student_photos") {
      const photos = (await listStudentPhotos(input.studentId)).map(photoView);
      return { operation: input.operation,
        state: photos.some((photo) => photo.status === "pending") ? "needs_attention" as const : "completed" as const,
        resource: { studentId: input.studentId, photos },
        next: photos.some((photo) => photo.status === "pending") ? ["review_student_photo"] : [], retryable: false };
    }
    if (input.operation === "list_wcg_student_photo_candidates") {
      return { operation: input.operation, state: "completed" as const,
        resource: await listWcgStudentPhotoCandidates(), next: ["import_wcg_student_photo"], retryable: false };
    }
    if (input.operation === "import_wcg_student_photo") {
      const imported = await importWcgStudentPhotoCandidate(input);
      await audit(input.operation, "StudentPhoto", imported.photo.id);
      return { operation: input.operation, state: "needs_attention" as const,
        resource: { handoff: imported.handoff, photo: photoView(imported.photo) },
        next: ["list_student_photos", "review_student_photo"], retryable: false };
    }
    const reviewed = await reviewStudentPhoto(input);
    await audit(input.operation, "StudentPhoto", reviewed.id);
    return { operation: input.operation, state: "completed" as const, resource: photoView(reviewed),
      next: ["list_student_photos"], retryable: false };
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status,
        error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
