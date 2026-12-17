import { GET as photoPreview, POST as uploadPhoto } from "@/app/api/students/[id]/photos/route";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  createOrGetSessionRecording,
  createStudentPhotoCandidate,
  getCurrentStudentAvatar,
  receiveSessionRecordingSegment,
  reviewStudentPhoto,
} from "@/services/student-media-service";
import { readStudentMedia } from "@/services/student-media-storage";
import { runAgentMediaOperation } from "@/services/agent-media-service";
import { processSessionRecording } from "@/services/session-recording-processing-service";
import { analyzeClassroomTranscript } from "@/services/classroom-transcript-service";
import { processDraftReview } from "@/services/review-service";

let root = "";
let fixture: Awaited<ReturnType<typeof createFixture>>;

async function createFixture() {
  const suffix = randomUUID().slice(0, 8);
  const semester = await prisma.semester.create({
    data: { name: `媒体合成学期-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  const classroom = await prisma.class.create({
    data: { semesterId: semester.id, code: `MEDIA-${suffix}`, name: "媒体合成班" },
  });
  const student = await prisma.student.create({
    data: { studentId: `media-student-${suffix}`, name: "合成学生", gender: "未知" },
  });
  await prisma.studentClassEnrollment.create({
    data: { semesterId: semester.id, classId: classroom.id, studentId: student.id },
  });
  const session = await prisma.classSession.create({
    data: {
      code: `209912${suffix.replace(/\D/g, "").padEnd(4, "0").slice(0, 4)}${Math.floor(Math.random() * 90 + 10)}`,
      semesterId: semester.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-12-02",
      classId: classroom.id,
    },
  });
  return { semester, classroom, student, session };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-media-"));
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

describe("session recording archive", () => {
  it("archives out-of-order segments idempotently and becomes ready only when complete", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 2,
    });
    const second = new TextEncoder().encode("synthetic-audio-segment-two");
    const first = new TextEncoder().encode("synthetic-audio-segment-one");
    const payload = (segmentIndex: number, bytes: Uint8Array) => ({
      segmentIndex,
      startedOffsetMs: (segmentIndex - 1) * 300_000,
      durationMs: 300_000,
      mimeType: "audio/aac",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes,
    });

    const partial = await receiveSessionRecordingSegment({ recordingId: recording.id, segment: payload(2, second) });
    expect(partial).toMatchObject({ status: "receiving", receivedSegments: 1, totalSegments: 2 });
    const duplicate = await receiveSessionRecordingSegment({ recordingId: recording.id, segment: payload(2, second) });
    expect(duplicate.segments).toHaveLength(1);
    await expect(receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: payload(2, new TextEncoder().encode("different-segment")),
    })).rejects.toThrow("不同内容");

    const complete = await receiveSessionRecordingSegment({ recordingId: recording.id, segment: payload(1, first) });
    expect(complete).toMatchObject({
      status: "ready",
      receivedSegments: 2,
      totalBytes: first.byteLength + second.byteLength,
    });
    expect(complete.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(complete.segments.map((item) => item.segmentIndex)).toEqual([1, 2]);
    await expect(readStudentMedia(complete.segments[0]!.relativeLocator)).resolves.toEqual(Buffer.from(first));
  });

  it("keeps the recording separate from teaching facts until teacher review", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 1,
    });
    const bytes = new TextEncoder().encode("synthetic-audio-segment");
    await receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: {
        segmentIndex: 1,
        startedOffsetMs: 0,
        durationMs: 60_000,
        mimeType: "audio/aac",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      },
    });

    const processed = await processSessionRecording(recording.id, {
      transcribe: async () => ({ taskId: `synthetic-task-${randomUUID()}`, text: "本节讲解氧化还原反应。" }),
      analyze: (sessionId, transcript, db) => analyzeClassroomTranscript(
        sessionId,
        transcript,
        db,
        async () => ({
          lessonFacts: [{ kind: "content", text: "讲解氧化还原反应", quote: "氧化还原反应" }],
          studentEvents: [],
        }),
      ),
    });
    expect(processed).toMatchObject({ status: "review_pending" });
    expect(processed.transcriptDraft).toMatchObject({ status: "pending" });
    await expect(prisma.classSession.findUniqueOrThrow({ where: { id: fixture.session.id } }))
      .resolves.toMatchObject({ transcriptFactsSnapshot: null });

    await processDraftReview({ draftId: processed.transcriptDraft!.id, action: "confirm" });
    const completed = await prisma.sessionRecording.findUniqueOrThrow({ where: { id: recording.id } });
    expect(completed.status).toBe("completed");
    const session = await prisma.classSession.findUniqueOrThrow({ where: { id: fixture.session.id } });
    expect(JSON.parse(session.transcriptFactsSnapshot!)).toMatchObject({
      draftId: processed.transcriptDraft!.id,
      lessonFacts: [{ kind: "content", text: "讲解氧化还原反应" }],
    });
  });

  it("keeps archived audio and exposes a retryable failure when processing fails", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 1,
    });
    const bytes = new TextEncoder().encode("synthetic-audio-that-must-survive");
    const ready = await receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: {
        segmentIndex: 1,
        startedOffsetMs: 0,
        durationMs: 60_000,
        mimeType: "audio/aac",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      },
    });

    await expect(processSessionRecording(recording.id, {
      transcribe: async () => { throw new Error("synthetic transcription failure"); },
    })).rejects.toThrow("synthetic transcription failure");
    await expect(prisma.sessionRecording.findUniqueOrThrow({ where: { id: recording.id } }))
      .resolves.toMatchObject({ status: "failed", processingErrorCode: "processing_failed" });
    await expect(readStudentMedia(ready.segments[0]!.relativeLocator)).resolves.toEqual(Buffer.from(bytes));
  });

  it("accepts only complete quote-backed recording candidates and never confirms them", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 1,
    });
    const bytes = new TextEncoder().encode("synthetic-audio-transcribe-only");
    await receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: {
        segmentIndex: 1,
        startedOffsetMs: 0,
        durationMs: 60_000,
        mimeType: "audio/aac",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      },
    });

    const transcribedText = "本节讲解氧化还原反应。";
    const transcribed = await processSessionRecording(recording.id, {
      transcribe: async () => ({ taskId: `synthetic-task-${randomUUID()}`, text: transcribedText }),
      transcribeOnly: true,
      analyze: async () => { throw new Error("analyze must not run when transcribeOnly is true"); },
    });
    expect(transcribed).toMatchObject({ status: "transcribed" });
    expect(transcribed.transcriptDraft ?? null).toBeNull();
    const request = { operation: "get_session_recording", recordingId: recording.id } as const;
    expect((await runAgentMediaOperation(request)).resource).not.toHaveProperty("transcript");
    expect((await runAgentMediaOperation({ ...request, includeTranscript: true })).resource)
      .toMatchObject({ transcript: expect.stringContaining(transcribedText) });
    await expect(prisma.sessionRecording.findUniqueOrThrow({ where: { id: recording.id } }))
      .resolves.toMatchObject({ status: "transcribed" });


    const {readRecordingChunk,submitRecordingAnalysis}=await import("@/services/recording-analysis");
    const {fingerprint,evidence}=await readRecordingChunk({operation:"read_recording_chunk",recordingId:recording.id});
    const chunk={index:0,lessonFacts:[{kind:"content",text:"氧化还原",quote:"氧化还原反应"}],studentEvents:[]};
    const input={operation:"submit_recording_analysis",recordingId:recording.id,fingerprint,chunks:[chunk]};
    await expect(submitRecordingAnalysis({...input,fingerprint:"0".repeat(64)})).rejects.toThrow();
    await expect(submitRecordingAnalysis({...input,chunks:[chunk,chunk]})).rejects.toThrow();
    await expect(submitRecordingAnalysis({...input,chunks:[{...chunk,lessonFacts:[{...chunk.lessonFacts[0],quote:"虚构"}]}]})).rejects.toThrow();
    await expect(submitRecordingAnalysis({...input,chunks:[{...chunk,lessonFacts:[{...chunk.lessonFacts[0],quote:"@999999"}]}]})).rejects.toThrow();
    chunk.lessonFacts[0].quote=evidence.find(r=>r.text.includes("氧化还原"))!.id;
    const saved=await submitRecordingAnalysis(input);
    const draft=await prisma.draftRecord.findUniqueOrThrow({where:{id:saved.draftId!}});
    expect(JSON.parse(draft.parsedResult).lessonFacts[0].quote.text).toBe(transcribedText);
    expect(saved.status).toBe("review_pending");
    await expect(submitRecordingAnalysis(input)).rejects.toThrow();
    expect((await prisma.classSession.findUniqueOrThrow({where:{id:fixture.session.id}})).transcriptFactsSnapshot).toBeNull();
  });
  it("transcribeOnly persists the transcript without a draft and default analysis reuses the cached text", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 1,
    });
    const bytes = new TextEncoder().encode("synthetic-audio-transcribe-only");
    await receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: {
        segmentIndex: 1,
        startedOffsetMs: 0,
        durationMs: 60_000,
        mimeType: "audio/aac",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      },
    });

    const transcribedText = "本节讲解氧化还原反应。";
    const transcribed = await processSessionRecording(recording.id, {
      transcribe: async () => ({ taskId: `synthetic-task-${randomUUID()}`, text: transcribedText }),
      transcribeOnly: true,
      analyze: async () => { throw new Error("analyze must not run when transcribeOnly is true"); },
    });
    expect(transcribed).toMatchObject({ status: "transcribed" });
    expect(transcribed.transcriptDraft ?? null).toBeNull();
    const request = { operation: "get_session_recording", recordingId: recording.id } as const;
    expect((await runAgentMediaOperation(request)).resource).not.toHaveProperty("transcript");
    expect((await runAgentMediaOperation({ ...request, includeTranscript: true })).resource)
      .toMatchObject({ transcript: expect.stringContaining(transcribedText) });
    await expect(prisma.sessionRecording.findUniqueOrThrow({ where: { id: recording.id } }))
      .resolves.toMatchObject({ status: "transcribed" });

    let analyzedTranscript: unknown;
    const processed = await processSessionRecording(recording.id, {
      transcribe: async () => { throw new Error("transcribe must not run again when cached text exists"); },
      analyze: (sessionId, transcript, db) => {
        analyzedTranscript = transcript;
        return analyzeClassroomTranscript(
          sessionId,
          transcript,
          db,
          async () => ({
            lessonFacts: [{ kind: "content", text: "讲解氧化还原反应", quote: "氧化还原反应" }],
            studentEvents: [],
          }),
        );
      },
    });
    expect(analyzedTranscript).toContain(transcribedText);
    expect(processed).toMatchObject({ status: "review_pending" });
    expect(processed.transcriptDraft).toMatchObject({ status: "pending" });
  });

  it("rejects and records transcript_analysis_failed when analysis fails after a successful transcription", async () => {
    const recording = await createOrGetSessionRecording({
      sessionId: fixture.session.id,
      transferId: `recording-${randomUUID()}`,
      revision: 1,
      sourceSessionId: `step-${randomUUID()}`,
      totalSegments: 1,
    });
    const bytes = new TextEncoder().encode("synthetic-audio-analysis-failure");
    await receiveSessionRecordingSegment({
      recordingId: recording.id,
      segment: {
        segmentIndex: 1,
        startedOffsetMs: 0,
        durationMs: 60_000,
        mimeType: "audio/aac",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        bytes,
      },
    });

    await expect(processSessionRecording(recording.id, {
      transcribe: async () => ({ taskId: `synthetic-task-${randomUUID()}`, text: "本节讲解氧化还原反应。" }),
      analyze: async () => { throw new Error("synthetic analysis failure"); },
    })).rejects.toThrow("synthetic analysis failure");

    await expect(prisma.sessionRecording.findUniqueOrThrow({ where: { id: recording.id } }))
      .resolves.toMatchObject({ status: "transcribed", processingErrorCode: "transcript_analysis_failed" });
  });
});

describe("student photo archive", () => {
  it("imports a pending teacher candidate and limits previews to the matching student", async () => {
    const bytes = await sharp({create:{width:20,height:16,channels:3,background:"blue"}}).png().toBuffer();
    const params = Promise.resolve({id:fixture.student.id});
    const url = "http://localhost/api/students/test/photos";
    const response = await uploadPhoto(new Request(url,{method:"POST",body:new Uint8Array(bytes),headers:{
      "content-length":String(bytes.length),"content-type":"application/octet-stream"
    }}),{params});
    const item = await response.json();
    expect(item.status).toBe("pending");
    expect(await getCurrentStudentAvatar(fixture.student.id)).toBeNull();
    const preview = await photoPreview(new Request(url+"?avatar="+item.id),{params});
    expect(preview.headers.get("content-type")).toBe("image/jpeg");
    expect(preview.headers.get("cache-control")).toContain("no-store");
    expect((await photoPreview(new Request(url+"?avatar="+item.id),{params:Promise.resolve({id:"test-missing"})})).status).toBe(404);
  });
  it("keeps source versions, produces STEP avatars and changes current photo only after review", async () => {
    const firstBytes = await sharp({
      create: { width: 320, height: 200, channels: 3, background: { r: 20, g: 120, b: 220 } },
    }).png().toBuffer();
    const secondBytes = await sharp({
      create: { width: 200, height: 320, channels: 3, background: { r: 220, g: 80, b: 40 } },
    }).jpeg().toBuffer();

    const first = await createStudentPhotoCandidate({
      studentId: fixture.student.id,
      sourceType: "wcg",
      sourceId: "synthetic-wcg-file",
      bytes: firstBytes,
    });
    expect(first).toMatchObject({ status: "pending", sourceType: "wcg", mimeType: "image/png", width: 320, height: 200 });
    expect((await createStudentPhotoCandidate({
      studentId: fixture.student.id,
      sourceType: "wcg",
      sourceId: "synthetic-wcg-file-retry",
      bytes: firstBytes,
    })).id).toBe(first.id);
    expect(await getCurrentStudentAvatar(fixture.student.id)).toBeNull();

    const current = await reviewStudentPhoto({
      studentId: fixture.student.id,
      photoId: first.id,
      action: "confirm",
      expectedUpdatedAt: first.updatedAt.toISOString(),
    });
    expect(current.status).toBe("current");
    const avatar = await getCurrentStudentAvatar(fixture.student.id);
    expect(avatar?.photo.id).toBe(first.id);
    await expect(sharp(avatar!.bytes).metadata()).resolves.toMatchObject({ format: "jpeg", width: 160, height: 160 });

    const second = await createStudentPhotoCandidate({
      studentId: fixture.student.id,
      sourceType: "step",
      sourceId: "synthetic-step-photo",
      bytes: secondBytes,
    });
    await reviewStudentPhoto({
      studentId: fixture.student.id,
      photoId: second.id,
      action: "confirm",
      expectedUpdatedAt: second.updatedAt.toISOString(),
    });
    await expect(prisma.studentPhoto.findUniqueOrThrow({ where: { id: first.id } }))
      .resolves.toMatchObject({ status: "superseded" });
    expect((await getCurrentStudentAvatar(fixture.student.id))?.photo.id).toBe(second.id);
  });
});
