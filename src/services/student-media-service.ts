import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { ServiceError } from "@/services/service-error";
import {
  readStudentMedia,
  removeStudentMedia,
  writeRecordingSegment,
  writeStudentPhoto,
} from "@/services/student-media-storage";

type Db = PrismaClient | Prisma.TransactionClient;
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const recordingIdentitySchema = z.object({
  sessionId: z.string().trim().min(1).max(200),
  sourceType: z.literal("step").default("step"),
  sourceSessionId: z.string().trim().min(1).max(200).optional(),
  transferId: z.string().trim().min(1).max(200),
  revision: z.number().int().min(1).max(1_000_000),
  totalSegments: z.number().int().min(1).max(10_000),
}).strict();
const segmentSchema = z.object({
  segmentIndex: z.number().int().min(1).max(10_000),
  startedOffsetMs: z.number().int().min(0).max(24 * 60 * 60 * 1000),
  durationMs: z.number().int().min(1).max(30 * 60 * 1000),
  mimeType: z.enum(["audio/aac", "audio/mp4", "audio/x-m4a", "audio/mpeg", "audio/wav", "audio/x-wav"]),
  sha256: sha256Schema,
  bytes: z.instanceof(Uint8Array),
}).strict();
const photoSourceSchema = z.enum(["step", "wcg", "teacher"]);

function manifestHash(segments: Array<{
  segmentIndex: number;
  startedOffsetMs: number;
  durationMs: number;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}>) {
  return createHash("sha256").update(JSON.stringify(segments
    .sort((a, b) => a.segmentIndex - b.segmentIndex)
    .map((item) => [item.segmentIndex, item.startedOffsetMs, item.durationMs, item.mimeType, item.sizeBytes, item.sha256])))
    .digest("hex");
}

async function resolveRegularSession(sessionId: string, db: Db) {
  const session = await db.classSession.findFirst({
    where: { OR: [{ id: sessionId }, { code: sessionId }] },
    select: { id: true, code: true, type: true, classId: true, semesterId: true },
  });
  if (!session) throw new ServiceError("课次不存在", 404);
  await assertSessionAvailable(session.id, db);
  if (session.type !== "REGULAR" || !session.classId) throw new ServiceError("录音只能绑定一个正常班级课次", 400);
  return session;
}

export async function createOrGetSessionRecording(raw: unknown, db: PrismaClient = prisma) {
  const input = recordingIdentitySchema.parse(raw);
  const session = await resolveRegularSession(input.sessionId, db);
  const identity = { sourceType: input.sourceType, transferId: input.transferId, revision: input.revision };
  const existing = await db.sessionRecording.findUnique({
    where: { sourceType_transferId_revision: identity },
    include: { segments: { orderBy: { segmentIndex: "asc" } } },
  });
  if (existing) {
    if (existing.sessionId !== session.id
      || existing.sourceSessionId !== (input.sourceSessionId ?? null)
      || existing.totalSegments !== input.totalSegments) {
      throw new ServiceError("同一录音传输身份对应了不同课次或清单", 409);
    }
    return existing;
  }
  return db.sessionRecording.create({
    data: {
      sessionId: session.id,
      sourceType: input.sourceType,
      sourceSessionId: input.sourceSessionId,
      transferId: input.transferId,
      revision: input.revision,
      totalSegments: input.totalSegments,
    },
    include: { segments: true },
  });
}

export async function receiveSessionRecordingSegment(input: {
  recordingId: string;
  segment: unknown;
}, db: PrismaClient = prisma) {
  const segment = segmentSchema.parse(input.segment);
  const recording = await db.sessionRecording.findUnique({
    where: { id: input.recordingId },
    include: { segments: { orderBy: { segmentIndex: "asc" } } },
  });
  if (!recording) throw new ServiceError("录音档案不存在", 404);
  await assertSessionAvailable(recording.sessionId, db);
  if (segment.segmentIndex > recording.totalSegments) throw new ServiceError("录音分片序号超出清单", 400);
  const existing = recording.segments.find((item) => item.segmentIndex === segment.segmentIndex);
  if (existing) {
    if (existing.sha256 !== segment.sha256
      || existing.startedOffsetMs !== segment.startedOffsetMs
      || existing.durationMs !== segment.durationMs
      || existing.mimeType !== segment.mimeType
      || existing.sizeBytes !== segment.bytes.byteLength) {
      throw new ServiceError("同一录音分片序号出现不同内容", 409);
    }
    return getSessionRecording(recording.id, db);
  }

  const stored = await writeRecordingSegment({
    recordingId: recording.id,
    segmentIndex: segment.segmentIndex,
    mimeType: segment.mimeType,
    expectedSha256: segment.sha256,
    bytes: segment.bytes,
  });
  try {
    await db.$transaction(async (tx) => {
      const raced = await tx.sessionRecordingSegment.findUnique({
        where: { recordingId_segmentIndex: { recordingId: recording.id, segmentIndex: segment.segmentIndex } },
      });
      if (raced) {
        if (raced.sha256 !== segment.sha256) throw new ServiceError("同一录音分片序号出现不同内容", 409);
        return;
      }
      await tx.sessionRecordingSegment.create({ data: {
        recordingId: recording.id,
        segmentIndex: segment.segmentIndex,
        startedOffsetMs: segment.startedOffsetMs,
        durationMs: segment.durationMs,
        mimeType: segment.mimeType,
        sizeBytes: segment.bytes.byteLength,
        sha256: segment.sha256,
        relativeLocator: stored.relativeLocator,
      } });
      const allSegments = await tx.sessionRecordingSegment.findMany({
        where: { recordingId: recording.id }, orderBy: { segmentIndex: "asc" },
      });
      const ready = allSegments.length === recording.totalSegments;
      await tx.sessionRecording.update({
        where: { id: recording.id },
        data: {
          receivedSegments: allSegments.length,
          totalBytes: allSegments.reduce((sum, item) => sum + item.sizeBytes, 0),
          status: ready ? "ready" : "receiving",
          manifestSha256: ready ? manifestHash(allSegments) : null,
          completedAt: ready ? new Date() : null,
          processingErrorCode: null,
        },
      });
    });
  } catch (error) {
    await stored.discard();
    throw error;
  }
  return getSessionRecording(recording.id, db);
}

export async function getSessionRecording(id: string, db: Db = prisma) {
  const recording = await db.sessionRecording.findUnique({
    where: { id },
    include: {
      session: { select: { id: true, code: true, lessonNumber: true, displayLabel: true, class: { select: { code: true, name: true } } } },
      segments: { orderBy: { segmentIndex: "asc" } },
      transcriptDraft: { select: { id: true, status: true, createdAt: true } },
    },
  });
  if (!recording) throw new ServiceError("录音档案不存在", 404);
  return recording;
}

export async function listSessionRecordings(sessionId: string, db: Db = prisma) {
  const session = await resolveRegularSession(sessionId, db);
  return db.sessionRecording.findMany({
    where: { sessionId: session.id },
    include: { segments: { orderBy: { segmentIndex: "asc" } }, transcriptDraft: { select: { id: true, status: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function createStudentPhotoCandidate(input: {
  studentId: string;
  sourceType: "step" | "wcg" | "teacher";
  sourceId?: string;
  bytes: Uint8Array;
}, db: PrismaClient = prisma) {
  const sourceType = photoSourceSchema.parse(input.sourceType);
  const student = await db.student.findUnique({ where: { id: input.studentId }, select: { id: true } });
  if (!student) throw new ServiceError("学生不存在", 404);
  const stored = await writeStudentPhoto(input.bytes);
  const existing = await db.studentPhoto.findUnique({
    where: { studentId_sha256: { studentId: student.id, sha256: stored.sha256 } },
  });
  if (existing) return existing;
  try {
    return await db.studentPhoto.create({ data: {
      studentId: student.id,
      sourceType,
      sourceId: input.sourceId?.trim().slice(0, 240) || null,
      mimeType: stored.mimeType,
      sizeBytes: input.bytes.byteLength,
      width: stored.width,
      height: stored.height,
      sha256: stored.sha256,
      relativeLocator: stored.relativeLocator,
      avatarSha256: stored.avatarSha256,
      avatarRelativeLocator: stored.avatarRelativeLocator,
    } });
  } catch (error) {
    const raced = await db.studentPhoto.findUnique({
      where: { studentId_sha256: { studentId: student.id, sha256: stored.sha256 } },
    });
    if (raced) return raced;
    await stored.discard();
    throw error;
  }
}

export async function reviewStudentPhoto(input: {
  studentId: string;
  photoId: string;
  action: "confirm" | "reject";
  expectedUpdatedAt: string;
}, db: PrismaClient = prisma) {
  const expectedUpdatedAt = z.iso.datetime().parse(input.expectedUpdatedAt);
  const photo = await db.studentPhoto.findFirst({ where: { id: input.photoId, studentId: input.studentId } });
  if (!photo) throw new ServiceError("学生照片不存在", 404);
  if (photo.status === "current" && input.action === "confirm") return photo;
  if (photo.status !== "pending") throw new ServiceError("该照片候选已处理", 409);
  if (photo.updatedAt.toISOString() !== expectedUpdatedAt) throw new ServiceError("照片候选已变化，请重新载入", 409);
  return db.$transaction(async (tx) => {
    if (input.action === "reject") {
      const updated = await tx.studentPhoto.updateMany({
        where: { id: photo.id, status: "pending", updatedAt: photo.updatedAt },
        data: { status: "rejected", reviewedAt: new Date() },
      });
      if (!updated.count) throw new ServiceError("照片候选已变化，请重新载入", 409);
      return tx.studentPhoto.findUniqueOrThrow({ where: { id: photo.id } });
    }
    await tx.studentPhoto.updateMany({
      where: { studentId: photo.studentId, status: "current", id: { not: photo.id } },
      data: { status: "superseded", reviewedAt: new Date() },
    });
    const updated = await tx.studentPhoto.updateMany({
      where: { id: photo.id, status: "pending", updatedAt: photo.updatedAt },
      data: { status: "current", reviewedAt: new Date() },
    });
    if (!updated.count) throw new ServiceError("照片候选已变化，请重新载入", 409);
    return tx.studentPhoto.findUniqueOrThrow({ where: { id: photo.id } });
  });
}

export async function listStudentPhotos(studentId: string, db: Db = prisma) {
  const student = await db.student.findUnique({ where: { id: studentId }, select: { id: true } });
  if (!student) throw new ServiceError("学生不存在", 404);
  return db.studentPhoto.findMany({
    where: { studentId, status: { not: "deleted" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function getCurrentStudentAvatar(studentId: string, db: Db = prisma) {
  const photo = await db.studentPhoto.findFirst({
    where: { studentId, status: "current" }, orderBy: [{ reviewedAt: "desc" }, { id: "desc" }],
  });
  if (!photo) return null;
  const bytes = await readStudentMedia(photo.avatarRelativeLocator);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== photo.avatarSha256) throw new ServiceError("学生头像文件完整性校验失败", 500);
  return { photo, bytes };
}

export async function deleteStudentPhoto(input: {
  studentId: string;
  photoId: string;
  expectedUpdatedAt: string;
}, db: PrismaClient = prisma) {
  const expected = z.iso.datetime().parse(input.expectedUpdatedAt);
  const photo = await db.studentPhoto.findFirst({ where: { id: input.photoId, studentId: input.studentId } });
  if (!photo) throw new ServiceError("学生照片不存在", 404);
  if (photo.status === "deleted") return { id: photo.id, deleted: true };
  if (photo.updatedAt.toISOString() !== expected) throw new ServiceError("学生照片已变化，请重新载入", 409);
  const updated = await db.studentPhoto.updateMany({
    where: { id: photo.id, updatedAt: photo.updatedAt, status: { not: "deleted" } },
    data: { status: "deleted", deletedAt: new Date() },
  });
  if (!updated.count) throw new ServiceError("学生照片已变化，请重新载入", 409);
  const references = await db.studentPhoto.count({
    where: { id: { not: photo.id }, status: { not: "deleted" }, OR: [
      { relativeLocator: photo.relativeLocator }, { avatarRelativeLocator: photo.avatarRelativeLocator },
    ] },
  });
  if (!references) await removeStudentMedia([photo.relativeLocator, photo.avatarRelativeLocator]);
  return { id: photo.id, deleted: true };
}
