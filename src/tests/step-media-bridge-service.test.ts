import { getProductEdition } from "@/lib/product-edition";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  STEP_AUDIO_SEGMENT_V1,
  STEP_AVATAR_REQUEST_V1,
  STEP_LOCAL_AVATARS_V1,
} from "@/lib/contracts/step-media-bridge";
import {
  markStepPresetDelivered,
  queueStepClassroomPreset,
} from "@/services/step-direct-bridge-service";
import {
  getStepAvatarBatch,
  receiveStepAudioSegment,
  receiveStepLocalAvatars,
} from "@/services/step-media-bridge-service";
import {
  createStudentPhotoCandidate,
  reviewStudentPhoto,
} from "@/services/student-media-service";

let root = "";
let fixture: Awaited<ReturnType<typeof createFixture>>;

async function createFixture() {
  const suffix = randomUUID().slice(0, 8);
  const semester = await prisma.semester.create({
    data: { name: `媒体桥合成学期-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const classroom = await prisma.class.create({
    data: { semesterId: semester.id, code: `MB-${suffix}`, name: "媒体桥合成班" },
  });
  const student = await prisma.student.create({
    data: { studentId: `media-bridge-${suffix}`, name: "合成学生", gender: "未知" },
  });
  await prisma.studentClassEnrollment.create({
    data: { semesterId: semester.id, classId: classroom.id, studentId: student.id },
  });
  const session = await prisma.classSession.create({
    data: {
      code: `209911${Date.now().toString().slice(-6)}`,
      semesterId: semester.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-11-30",
      classId: classroom.id,
    },
  });
  return { semester, classroom, student, session };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-step-media-"));
  vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", root);
  fixture = await createFixture();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
  await prisma.classSession.delete({ where: { id: fixture.session.id } });
  await prisma.studentClassEnrollment.deleteMany({ where: { studentId: fixture.student.id } });
  await prisma.class.delete({ where: { id: fixture.classroom.id } });
  await prisma.semester.delete({ where: { id: fixture.semester.id } });
  await prisma.student.delete({ where: { id: fixture.student.id } });
});

it.runIf(getProductEdition() === "core")("Core blocks STEP media bridge before accessing data", async () => {
  await expect(receiveStepAudioSegment({})).rejects.toMatchObject({ code: "feature_unavailable" });
  await expect(receiveStepLocalAvatars({})).rejects.toMatchObject({ code: "feature_unavailable" });
});

describe.runIf(getProductEdition() === "full")("STEP media bridge", () => {
  it("binds uploaded audio to the queued lesson and returns an idempotent progress receipt", async () => {
    const queued = await queueStepClassroomPreset(fixture.session.id);
    await markStepPresetDelivered({
      transferId: queued.transfer.transferId,
      revision: queued.transfer.revision,
      pairId: "synthetic-pair",
    });
    const bytes = Buffer.from("synthetic-m4a-segment");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const packet = {
      format: STEP_AUDIO_SEGMENT_V1,
      transferId: queued.transfer.transferId,
      revision: queued.transfer.revision,
      stepSessionId: randomUUID(),
      totalSegments: 1,
      segment: {
        segmentIndex: 1,
        fileName: "segment_001.m4a",
        startedAtUTC: "2099-11-30T01:00:00.000Z",
        endedAtUTC: "2099-11-30T01:05:00.000Z",
        monotonicOffsetSec: 0,
        durationSec: 300,
        byteCount: bytes.byteLength,
        sha256,
      },
      audioBase64: bytes.toString("base64"),
    };
    await expect(receiveStepAudioSegment(packet)).resolves.toMatchObject({
      kind: "audio", status: "ready", receivedSha256s: [sha256],
    });
    await expect(receiveStepAudioSegment(packet)).resolves.toMatchObject({
      kind: "audio", status: "ready", receivedSha256s: [sha256],
    });
    await expect(prisma.sessionRecording.findFirstOrThrow({ where: { sessionId: fixture.session.id } }))
      .resolves.toMatchObject({ sourceSessionId: packet.stepSessionId, receivedSegments: 1, status: "ready" });
  });

  it("puts STEP photos into review and sends only the ST-confirmed current avatar back", async () => {
    const firstJpeg = await sharp({
      create: { width: 160, height: 160, channels: 3, background: { r: 30, g: 160, b: 90 } },
    }).jpeg({ quality: 78 }).toBuffer();
    const candidate = await createStudentPhotoCandidate({
      studentId: fixture.student.id,
      sourceType: "teacher",
      sourceId: "synthetic-current-photo",
      bytes: firstJpeg,
    });
    const current = await reviewStudentPhoto({
      studentId: fixture.student.id,
      photoId: candidate.id,
      action: "confirm",
      expectedUpdatedAt: candidate.updatedAt.toISOString(),
    });
    const queued = await queueStepClassroomPreset(fixture.session.id);
    expect(queued.preset.students[0]).toMatchObject({
      studentId: fixture.student.studentId,
      avatarHash: current.avatarSha256.slice(0, 16),
    });
    await markStepPresetDelivered({
      transferId: queued.transfer.transferId,
      revision: queued.transfer.revision,
      pairId: "synthetic-pair",
    });
    const batch = await getStepAvatarBatch({
      format: STEP_AVATAR_REQUEST_V1,
      transferId: queued.transfer.transferId,
      revision: queued.transfer.revision,
      hashes: [current.avatarSha256.slice(0, 16)],
    });
    const returned = Buffer.from(batch.avatars[current.avatarSha256.slice(0, 16)]!, "base64");
    expect(createHash("sha256").update(returned).digest("hex")).toBe(current.avatarSha256);

    const stepJpeg = await sharp({
      create: { width: 160, height: 160, channels: 3, background: { r: 180, g: 70, b: 40 } },
    }).jpeg({ quality: 78 }).toBuffer();
    const receipt = await receiveStepLocalAvatars({
      format: STEP_LOCAL_AVATARS_V1,
      transferId: queued.transfer.transferId,
      revision: queued.transfer.revision,
      entries: [{
        studentId: fixture.student.studentId,
        avatarHash: createHash("sha256").update(stepJpeg).digest("hex").slice(0, 16),
        source: "localCamera",
        jpegBase64: stepJpeg.toString("base64"),
      }],
    });
    expect(receipt).toMatchObject({ kind: "photos", status: "received_pending_review" });
    await expect(prisma.studentPhoto.findUniqueOrThrow({ where: { id: receipt.photoIds![0] } }))
      .resolves.toMatchObject({ sourceType: "step", status: "pending" });
  });
});
