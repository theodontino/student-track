import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  ST_AVATAR_BATCH_V1,
  ST_MEDIA_RECEIPT_V1,
  StepAudioSegmentV1Schema,
  StepAvatarRequestV1Schema,
  StepLocalAvatarsV1Schema,
  type StepMediaReceiptV1,
} from "@/lib/contracts/step-media-bridge";
import { StepClassroomPresetV1Schema } from "@/lib/contracts/step-direct-bridge";
import { prisma } from "@/lib/prisma";
import { assertProductCapability } from "@/lib/product-capability-guard";
import { ServiceError } from "@/services/service-error";
import {
  createOrGetSessionRecording,
  createStudentPhotoCandidate,
  getCurrentStudentAvatar,
  receiveSessionRecordingSegment,
} from "@/services/student-media-service";

function decodeBase64(value: string, label: string) {
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.toString("base64") !== value) throw new ServiceError(`${label} Base64 无效`, 400);
  return bytes;
}

function stepAvatarHash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

async function outgoingTransfer(
  transferId: string,
  revision: number,
  db: PrismaClient,
) {
  const transfer = await db.stepBridgeTransfer.findUnique({
    where: { direction_transferId_revision: { direction: "to_step", transferId, revision } },
    select: { sessionId: true, presetSnapshot: true, status: true },
  });
  if (!transfer || !transfer.presetSnapshot) throw new ServiceError("STEP 课次发送记录不存在", 404);
  if (transfer.status !== "sent" && transfer.status !== "pending_send") throw new ServiceError("STEP 课次发送记录不可用于媒体交换", 409);
  try {
    return { transfer, preset: StepClassroomPresetV1Schema.parse(JSON.parse(transfer.presetSnapshot)) };
  } catch {
    throw new ServiceError("STEP 课次预设无法读取", 409);
  }
}

export async function receiveStepAudioSegment(raw: unknown, db: PrismaClient = prisma): Promise<StepMediaReceiptV1> {
  assertProductCapability("stepDirectBridge");
  const input = StepAudioSegmentV1Schema.parse(raw);
  const { transfer } = await outgoingTransfer(input.transferId, input.revision, db);
  const bytes = decodeBase64(input.audioBase64, "录音分片");
  if (bytes.byteLength !== input.segment.byteCount) throw new ServiceError("录音分片字节数与清单不一致", 400);
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== input.segment.sha256) throw new ServiceError("录音分片 SHA-256 不匹配", 400);
  const startedAt = Date.parse(input.segment.startedAtUTC);
  const endedAt = Date.parse(input.segment.endedAtUTC);
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt <= startedAt) {
    throw new ServiceError("录音分片时间范围无效", 400);
  }

  const recording = await createOrGetSessionRecording({
    sessionId: transfer.sessionId,
    sourceType: "step",
    sourceSessionId: input.stepSessionId,
    transferId: input.transferId,
    revision: input.revision,
    totalSegments: input.totalSegments,
  }, db);
  const updated = await receiveSessionRecordingSegment({
    recordingId: recording.id,
    segment: {
      segmentIndex: input.segment.segmentIndex,
      startedOffsetMs: Math.round(input.segment.monotonicOffsetSec * 1000),
      durationMs: Math.round(input.segment.durationSec * 1000),
      mimeType: "audio/mp4",
      sha256: input.segment.sha256,
      bytes,
    },
  }, db);
  return {
    format: ST_MEDIA_RECEIPT_V1,
    transferId: input.transferId,
    revision: input.revision,
    kind: "audio",
    status: updated.status === "ready" ? "ready" : "receiving",
    receivedSha256s: updated.segments.map((segment) => segment.sha256),
  };
}

export async function receiveStepLocalAvatars(raw: unknown, db: PrismaClient = prisma): Promise<StepMediaReceiptV1> {
  assertProductCapability("stepDirectBridge");
  const input = StepLocalAvatarsV1Schema.parse(raw);
  const { preset } = await outgoingTransfer(input.transferId, input.revision, db);
  const allowed = new Set(preset.students.map((student) => student.studentId));
  const businessIds = input.entries.map((entry) => entry.studentId);
  if (businessIds.some((studentId) => !allowed.has(studentId))) throw new ServiceError("照片学生不属于该 STEP 课次预设", 409);
  const students = await db.student.findMany({
    where: { studentId: { in: businessIds } }, select: { id: true, studentId: true },
  });
  const byBusinessId = new Map(students.map((student) => [student.studentId, student.id]));
  if (byBusinessId.size !== new Set(businessIds).size) throw new ServiceError("照片学生无法在 ST 花名册中唯一定位", 409);

  const photoIds: string[] = [];
  for (const entry of input.entries) {
    const bytes = decodeBase64(entry.jpegBase64, "学生照片");
    if (stepAvatarHash(bytes) !== entry.avatarHash) throw new ServiceError("STEP 学生照片哈希不匹配", 400);
    const photo = await createStudentPhotoCandidate({
      studentId: byBusinessId.get(entry.studentId)!,
      sourceType: "step",
      sourceId: `${input.transferId}:${input.revision}:${entry.avatarHash}:${entry.source}`,
      bytes,
    }, db);
    photoIds.push(photo.id);
  }
  return {
    format: ST_MEDIA_RECEIPT_V1,
    transferId: input.transferId,
    revision: input.revision,
    kind: "photos",
    status: "received_pending_review",
    photoIds,
  };
}

export async function getStepAvatarBatch(raw: unknown, db: PrismaClient = prisma) {
  assertProductCapability("stepDirectBridge");
  const input = StepAvatarRequestV1Schema.parse(raw);
  const { preset } = await outgoingTransfer(input.transferId, input.revision, db);
  const allowed = new Map(preset.students
    .filter((student): student is typeof student & { avatarHash: string } => Boolean(student.avatarHash))
    .map((student) => [student.avatarHash, student.studentId]));
  for (const hash of input.hashes) {
    if (!allowed.has(hash)) throw new ServiceError("请求的学生头像不属于该 STEP 课次预设", 409);
  }
  const students = await db.student.findMany({
    where: { studentId: { in: input.hashes.map((hash) => allowed.get(hash)!) } },
    select: { id: true, studentId: true },
  });
  const internalByBusinessId = new Map(students.map((student) => [student.studentId, student.id]));
  const avatars: Record<string, string> = {};
  for (const hash of input.hashes) {
    const studentId = internalByBusinessId.get(allowed.get(hash)!);
    if (!studentId) throw new ServiceError("学生头像绑定已变化，请重新发送课次预设", 409);
    const current = await getCurrentStudentAvatar(studentId, db);
    if (!current || current.photo.avatarSha256.slice(0, 16) !== hash) {
      throw new ServiceError("学生头像版本已变化，请重新发送课次预设", 409);
    }
    avatars[hash] = Buffer.from(current.bytes).toString("base64");
  }
  return {
    format: ST_AVATAR_BATCH_V1,
    transferId: input.transferId,
    revision: input.revision,
    avatars,
  };
}
