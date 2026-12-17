import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { STEP_CLASSROOM_RESULT_V1 } from "@/lib/contracts/step-direct-bridge";
import { STEP_CLASSROOM_HEADER_V2 } from "@/lib/step-classroom-format";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { processDraftReview } from "@/services/review-service";
import { reverseReviewedEntry, settleReviewedPeriod } from "@/services/reward-settlement-service";
import {
  STEP_INTERPRETATION_PROMPT_V2,
  STEP_PROMPT_VERSION_V2,
} from "@/services/step-classroom-import-service";
import { getStepSessionBundle } from "@/services/step-inbox-service";
import { ingestStepUsbBundleDir } from "@/services/step-usb-ingest-service";

const tempDirs: string[] = [];
const createdSemesterIds: string[] = [];
const createdStudentIds: string[] = [];

function mkTempDir(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createSyntheticRoster(label: string) {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const semester = await prisma.semester.create({
    data: { name: `test-beta1-${label}-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  createdSemesterIds.push(semester.id);
  const klass = await prisma.class.create({
    data: { semesterId: semester.id, code: `B1-${suffix.slice(-5)}`, name: "Beta1测试班" },
  });
  const s1 = await prisma.student.create({ data: { name: "张三", studentId: `test-b1-${suffix}-1`, gender: "男" } });
  const s2 = await prisma.student.create({ data: { name: "李四", studentId: `test-b1-${suffix}-2`, gender: "女" } });
  const s3 = await prisma.student.create({ data: { name: "王五", studentId: `test-b1-${suffix}-3`, gender: "男" } });
  createdStudentIds.push(s1.id, s2.id, s3.id);
  await prisma.studentClassEnrollment.createMany({
    data: [s1, s2, s3].map((st) => ({ studentId: st.id, semesterId: semester.id, classId: klass.id, rosterStatus: "ACTIVE" })),
  });
  return { suffix, semester, klass, students: [s1, s2, s3] as const };
}

function makeSemanticExport(opts: {
  classCode: string;
  className: string;
  stepSessionId: string;
  students: Array<{ studentId: string; name: string; present: boolean; note?: string }>;
}) {
  const payload = {
    class: { code: opts.classCode, name: opts.className },
    stepSessionId: opts.stepSessionId,
    title: "无卡语义场降级课",
    startedAt: "2099-03-10T09:00:00+08:00",
    completedAt: "2099-03-10T10:00:00+08:00",
    knowledgePointCount: 1,
    students: opts.students.map((st) => ({
      studentId: st.studentId,
      name: st.name,
      present: st.present,
      scores: { A: null, B: null, C: null },
      observations: [{
        knowledgePointID: "00000000-0000-0000-0000-000000000021",
        knowledgePointNameSnapshot: "离子反应",
        recordScope: "knowledgePoint",
        semanticModelVersion: 2,
        performance: {
          masteryDirection: "sufficient",
          paceDirection: "fasterThanExpected",
          primaryEmphasis: "mastery",
        },
        intervention: null,
        recordedAt: "2099-03-10T09:20:00+08:00",
      }],
      notes: st.note ? [{ knowledgePointID: null, knowledgePointNameSnapshot: null, recordScope: "session", text: st.note, recordedAt: "2099-03-10T09:30:00+08:00" }] : [],
    })),
  };
  return `${STEP_CLASSROOM_HEADER_V2}\nPROMPT_VERSION: ${STEP_PROMPT_VERSION_V2}\n\n=== DATA BEGIN ===\n${JSON.stringify(payload)}\n=== DATA END ===\n=== PROMPT BEGIN ===\n${STEP_INTERPRETATION_PROMPT_V2}\n=== PROMPT END ===`;
}

function writeUsbBundle(opts: {
  bundleDir: string;
  date: string;
  stepSessionId: string;
  title: string;
  classCode: string;
  completedAt: string;
  snapshot: Record<string, unknown>;
  classroomResult?: Record<string, unknown>;
  audioSegments?: Array<{ segmentIndex: number; fileName: string; durationSec?: number | null; monotonicOffsetSec?: number; content?: string }>;
}) {
  const sessDir = path.join(opts.bundleDir, opts.stepSessionId);
  fs.mkdirSync(sessDir, { recursive: true });
  const relFiles: string[] = [];

  fs.writeFileSync(path.join(sessDir, "snapshot.json"), JSON.stringify(opts.snapshot));
  relFiles.push("snapshot.json");

  if (opts.classroomResult) {
    fs.writeFileSync(path.join(sessDir, "classroom-result.json"), JSON.stringify(opts.classroomResult));
    relFiles.push("classroom-result.json");
  }

  if (opts.audioSegments && opts.audioSegments.length > 0) {
    const audioDir = path.join(sessDir, "audio");
    fs.mkdirSync(audioDir, { recursive: true });
    const manifestSegments = opts.audioSegments.map((seg) => {
      const bytes = Buffer.from(seg.content ?? `FAKE-AUDIO-${opts.stepSessionId}-${seg.segmentIndex}`);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      fs.writeFileSync(path.join(audioDir, seg.fileName), bytes);
      relFiles.push(`audio/${seg.fileName}`);
      return {
        segmentIndex: seg.segmentIndex,
        fileName: seg.fileName,
        ...(seg.durationSec !== undefined ? { durationSec: seg.durationSec } : {}),
        ...(seg.monotonicOffsetSec !== undefined ? { monotonicOffsetSec: seg.monotonicOffsetSec } : {}),
        sha256,
      };
    });
    fs.writeFileSync(path.join(audioDir, "audio-manifest.json"), JSON.stringify({
      sessionId: opts.stepSessionId,
      segments: manifestSegments,
    }));
    relFiles.push("audio/audio-manifest.json");
  }

  const files = relFiles.map((rel) => {
    const buf = fs.readFileSync(path.join(sessDir, rel));
    return {
      relativePath: `${opts.stepSessionId}/${rel}`,
      byteCount: buf.byteLength,
      sha256: createHash("sha256").update(buf).digest("hex"),
    };
  });

  fs.writeFileSync(path.join(opts.bundleDir, "bundle-manifest.json"), JSON.stringify({
    format: "step.android-usb-daily-bundle.v1",
    date: opts.date,
    exportedAt: opts.completedAt,
    devicePlatform: "android",
    sessions: [{
      sessionId: opts.stepSessionId,
      title: opts.title,
      classCode: opts.classCode,
      completedAt: opts.completedAt,
      hasClassroomResult: Boolean(opts.classroomResult),
      hasExportV2: false,
      hasElements: true,
      encounterCount: 0,
      audioSegmentCount: opts.audioSegments?.length ?? 0,
      files,
    }],
  }));
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const semesterId of createdSemesterIds.splice(0)) {
    const classes = await prisma.class.findMany({ where: { semesterId }, select: { id: true } });
    const classIds = classes.map((c) => c.id);
    const sessions = await prisma.classSession.findMany({ where: { semesterId }, select: { id: true, code: true } });
    const sessionIds = sessions.map((s) => s.id);
    const sessionCodes = sessions.map((s) => s.code);
    await prisma.rewardEntry.deleteMany({ where: { settlement: { classId: { in: classIds } } } });
    await prisma.rewardSettlement.deleteMany({ where: { classId: { in: classIds } } });
    await prisma.draftRecord.deleteMany({ where: { sessionCode: { in: sessionCodes } } });
    await prisma.stepBridgeTransfer.deleteMany({ where: { sessionId: { in: sessionIds } } });
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.studentClassEnrollment.deleteMany({ where: { semesterId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.deleteMany({ where: { id: semesterId } });
  }
  if (createdStudentIds.length > 0) {
    const ids = createdStudentIds.splice(0);
    await prisma.rewardEntry.deleteMany({ where: { studentId: { in: ids } } });
    await prisma.student.deleteMany({ where: { id: { in: ids } } });
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Beta 1 §7 STEP Elements & Independent Reward Settlement", () => {
  it("Row 1: tracks full-class, supplemental, redraw, rebind, returnedAt, overlapping windows, and next-session card reuse", async () => {
    const { suffix, semester, klass, students: [s1, s2, s3] } = await createSyntheticRoster("row1");
    const session1 = await prisma.classSession.create({
      data: { code: `20990301${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, type: "REGULAR", date: "2099-03-01", classId: klass.id },
    });
    const session2 = await prisma.classSession.create({
      data: { code: `20990308${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 2, lessonNumber: 2, type: "REGULAR", date: "2099-03-08", classId: klass.id },
    });

    const b1 = mkTempDir("beta1-r1-s1-");
    writeUsbBundle({
      bundleDir: b1,
      date: "2099-03-01",
      stepSessionId: `step-r1-s1-${suffix}`,
      title: "元素卡课次一",
      classCode: klass.code,
      completedAt: "2099-03-01T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        session: {
          id: `step-r1-s1-${suffix}`,
          students: [
            { id: "loc-1", name: s1.name, studentNumber: s1.studentId },
            { id: "loc-2", name: s2.name, studentNumber: s2.studentId },
            { id: "loc-3", name: s3.name, studentNumber: s3.studentId },
          ],
          elements: {
            enabled: true,
            assignments: [
              // Full-class initial draw + redraw for s1
              { assignmentId: "a-s1-init", studentID: "loc-1", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-01T09:00:00Z", assignedAt: "2099-03-01T09:00:00Z", replacedAt: "2099-03-01T09:15:00Z", drawType: "initial" },
              { assignmentId: "a-s1-redraw", studentID: "loc-1", cardId: "card-80", atomicNumber: 80, symbol: "Hg", issuedAt: "2099-03-01T09:15:00Z", assignedAt: "2099-03-01T09:15:00Z", drawType: "redraw" },
              // Initial draw for s2 then returned at 09:20
              { assignmentId: "a-s2-init", studentID: "loc-2", cardId: "card-29", atomicNumber: 29, symbol: "Cu", issuedAt: "2099-03-01T09:00:00Z", assignedAt: "2099-03-01T09:00:00Z", returnedAt: "2099-03-01T09:20:00Z", drawType: "initial" },
              // Supplemental draw for s3 (unreturned)
              { assignmentId: "a-s3-supp", studentID: "loc-3", cardId: "card-47", atomicNumber: 47, symbol: "Ag", issuedAt: "2099-03-01T09:10:00Z", assignedAt: "2099-03-01T09:10:00Z", drawType: "supplemental" },
              // Rebind card-79 to s2 after 09:15 replacement
              { assignmentId: "a-s2-rebind", studentID: "loc-2", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-01T09:25:00Z", assignedAt: "2099-03-01T09:25:00Z", returnedAt: "2099-03-01T09:40:00Z", drawType: "rebind" },
            ],
            encounters: [
              { id: "e-s1-before", studentID: "loc-1", assignmentId: "a-s1-init", recordedAt: "2099-03-01T09:05:00Z" },
              { id: "e-s1-after-replace", studentID: "loc-1", assignmentId: "a-s1-init", recordedAt: "2099-03-01T09:16:00Z" },
              { id: "e-s1-redraw", studentID: "loc-1", assignmentId: "a-s1-redraw", recordedAt: "2099-03-01T09:18:00Z" },
              { id: "e-s2-before-ret", studentID: "loc-2", assignmentId: "a-s2-init", recordedAt: "2099-03-01T09:10:00Z" },
              { id: "e-s2-after-ret", studentID: "loc-2", assignmentId: "a-s2-init", recordedAt: "2099-03-01T09:21:00Z" },
              { id: "e-s2-carduid-after-ret", cardUid: "card-29", recordedAt: "2099-03-01T09:22:00Z" },
              { id: "e-s2-rebind", cardUid: "card-79", recordedAt: "2099-03-01T09:30:00Z" },
              { id: "e-s3-supp", studentID: "loc-3", assignmentId: "a-s3-supp", recordedAt: "2099-03-01T09:35:00Z" },
              { id: "e-unknown-card", cardUid: "card-999", recordedAt: "2099-03-01T09:36:00Z" },
            ],
          },
        },
      },
    });

    const ingest1 = await ingestStepUsbBundleDir({ bundleDir: b1, targetSessionId: session1.id }, prisma);
    expect(ingest1.sessions[0].conflicts.map((c) => [c.kind, c.recordId])).toEqual(expect.arrayContaining([
      ["unverified_encounter", "e-s1-after-replace"],
      ["encounter_after_card_return", "e-s2-after-ret"],
      ["unverified_encounter", "e-s2-carduid-after-ret"],
      ["unverified_encounter", "e-unknown-card"],
    ]));

    const bundle1 = await getStepSessionBundle(session1.id, prisma);
    const byEnc = new Map(bundle1.stepElementEncounters.map((e) => [e.encounterId, e]));
    expect(byEnc.get("e-s1-before")?.studentId).toBe(s1.id);
    expect(byEnc.get("e-s1-after-replace")?.studentId).toBeNull();
    expect(byEnc.get("e-s1-redraw")?.studentId).toBe(s1.id);
    expect(byEnc.get("e-s2-before-ret")?.studentId).toBe(s2.id);
    expect(byEnc.get("e-s2-after-ret")?.studentId).toBeNull();
    expect(byEnc.get("e-s2-carduid-after-ret")?.studentId).toBeNull();
    expect(byEnc.get("e-s2-rebind")?.studentId).toBe(s2.id);
    expect(byEnc.get("e-s3-supp")?.studentId).toBe(s3.id);
    expect(byEnc.get("e-unknown-card")?.studentId).toBeNull();
    expect(byEnc.get("e-unknown-card")?.cardUid).toBe("card-999");

    const history = (await runAgentOperation({ operation: "get_card_history", sessionId: session1.id })).resource as { unreturned: string[] };
    expect(history.unreturned).toEqual(expect.arrayContaining(["a-s1-redraw", "a-s3-supp"]));
    expect(history.unreturned).not.toContain("a-s2-init");

    // Next session reuses card-79 for s3; session1 stays immutable
    const b2 = mkTempDir("beta1-r1-s2-");
    writeUsbBundle({
      bundleDir: b2,
      date: "2099-03-08",
      stepSessionId: `step-r1-s2-${suffix}`,
      title: "元素卡课次二",
      classCode: klass.code,
      completedAt: "2099-03-08T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        session: {
          id: `step-r1-s2-${suffix}`,
          students: [{ id: "loc-3", name: s3.name, studentNumber: s3.studentId }],
          elements: {
            enabled: true,
            assignments: [
              { assignmentId: "a-s3-reuse79", studentID: "loc-3", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-08T09:00:00Z", assignedAt: "2099-03-08T09:00:00Z" },
            ],
            encounters: [
              { id: "e-s3-reuse", studentID: "loc-3", assignmentId: "a-s3-reuse79", recordedAt: "2099-03-08T09:10:00Z" },
            ],
          },
        },
      },
    });
    const ingest2 = await ingestStepUsbBundleDir({ bundleDir: b2, targetSessionId: session2.id }, prisma);
    expect(ingest2.sessions[0].conflicts).toEqual([]);
    const bundle2 = await getStepSessionBundle(session2.id, prisma);
    expect(bundle2.stepElementEncounters[0]?.studentId).toBe(s3.id);
    const bundle1After = await getStepSessionBundle(session1.id, prisma);
    expect(bundle1After.stepElementEncounters.find((e) => e.encounterId === "e-s1-before")?.studentId).toBe(s1.id);
    expect(bundle1After.stepElementEncounters.find((e) => e.encounterId === "e-s2-rebind")?.studentId).toBe(s2.id);

    // Overlapping active assignment windows in one session emit structured conflict instead of silently picking one
    const session3 = await prisma.classSession.create({
      data: { code: `20990315${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 3, lessonNumber: 3, type: "REGULAR", date: "2099-03-15", classId: klass.id },
    });
    const bOverlap = mkTempDir("beta1-r1-overlap-");
    writeUsbBundle({
      bundleDir: bOverlap,
      date: "2099-03-15",
      stepSessionId: `step-r1-ov-${suffix}`,
      title: "重叠窗口检测",
      classCode: klass.code,
      completedAt: "2099-03-15T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        session: {
          id: `step-r1-ov-${suffix}`,
          students: [
            { id: "loc-1", name: s1.name, studentNumber: s1.studentId },
            { id: "loc-2", name: s2.name, studentNumber: s2.studentId },
          ],
          elements: {
            enabled: true,
            assignments: [
              { assignmentId: "ov-1", studentID: "loc-1", cardId: "card-79", atomicNumber: 79, symbol: "Au", assignedAt: "2099-03-15T09:00:00Z" },
              { assignmentId: "ov-2", studentID: "loc-2", cardId: "card-79", atomicNumber: 79, symbol: "Au", assignedAt: "2099-03-15T09:05:00Z" },
            ],
            encounters: [
              { id: "e-ov", cardUid: "card-79", recordedAt: "2099-03-15T09:10:00Z" },
            ],
          },
        },
      },
    });
    const ingestOv = await ingestStepUsbBundleDir({ bundleDir: bOverlap, targetSessionId: session3.id }, prisma);
    expect(ingestOv.sessions[0].conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "overlapping_card_assignment", recordId: "ov-2" }),
      expect.objectContaining({ kind: "overlapping_card_assignment", recordId: "e-ov" }),
    ]));
    const bundleOv = await getStepSessionBundle(session3.id, prisma);
    expect(bundleOv.stepElementEncounters[0]?.studentId).toBeNull();
  });

  it("Row 2: recovers Semantic Field observations/attendance on cardless failure, isolates needs_attention classroom-result, and validates audio anchor bounds", async () => {
  // Exercise the Full integration explicitly even when CI defaults to Core.
  vi.stubEnv("NEXT_PUBLIC_STUDENT_TRACK_EDITION", "full");
  vi.stubEnv("STUDENT_TRACK_EDITION", "full");
    const { suffix, semester, klass, students: [s1, s2] } = await createSyntheticRoster("row2");
    const session = await prisma.classSession.create({
      data: { code: `20990310${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, type: "REGULAR", date: "2099-03-10", classId: klass.id },
    });
    const mediaRoot = mkTempDir("beta1-r2-media-");
    vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", mediaRoot);

    const stepSessionId = `step-r2-${suffix}`;
    const transferId1 = `tr-r2-1-${suffix}`;
    const b1 = mkTempDir("beta1-r2-b1-");
    writeUsbBundle({
      bundleDir: b1,
      date: "2099-03-10",
      stepSessionId,
      title: "无卡语义场降级课",
      classCode: klass.code,
      completedAt: "2099-03-10T10:00:00Z",
      classroomResult: {
        format: STEP_CLASSROOM_RESULT_V1,
        transferId: transferId1,
        revision: 2,
        semester: { id: semester.id, name: semester.name },
        session: { id: session.id, code: session.code, number: session.lessonNumber! },
        class: { id: klass.id, code: klass.code, name: klass.name ?? "" },
        stepSessionId,
        classroomExport: makeSemanticExport({
          classCode: klass.code,
          className: klass.name ?? "",
          stepSessionId,
          students: [
            { studentId: s1.studentId, name: s1.name, present: true, note: "语义场观察记录" },
            { studentId: s2.studentId, name: s2.name, present: false },
          ],
        }),
      },
      audioSegments: [
        { segmentIndex: 1, fileName: "seg-001.m4a", durationSec: 60, monotonicOffsetSec: 0 },
        { segmentIndex: 2, fileName: "seg-002.m4a", durationSec: 60, monotonicOffsetSec: 60 },
      ],
      snapshot: {
        schemaVersion: 8,
        session: {
          id: stepSessionId,
          students: [
            { id: "loc-1", name: s1.name, studentNumber: s1.studentId },
            { id: "loc-2", name: s2.name, studentNumber: s2.studentId },
          ],
          elements: {
            enabled: false,
            assignments: [],
            encounters: [
              {
                id: "enc-cardless-ok",
                studentID: "loc-1",
                knowledgePointNameSnapshot: "离子反应",
                recordedAt: "2099-03-10T09:15:00Z",
                audioAnchor: { segmentIndex: 2, offsetSec: 15.25, monotonicTimeSec: 75.25 },
                endedAudioAnchor: { segmentIndex: 2, offsetSec: 25.25, monotonicTimeSec: 85.25 },
              },
              {
                id: "enc-bad-seg",
                studentID: "loc-1",
                recordedAt: "2099-03-10T09:16:00Z",
                audioAnchor: { segmentIndex: 99, offsetSec: 5 },
              },
              {
                id: "enc-bad-offset",
                studentID: "loc-1",
                recordedAt: "2099-03-10T09:17:00Z",
                audioAnchor: { segmentIndex: 1, offsetSec: 90, monotonicTimeSec: 90 },
                endedAudioAnchor: { segmentIndex: 1, offsetSec: 95, monotonicTimeSec: 95 },
              },
            ],
          },
        },
      },
    });

    const res1 = await ingestStepUsbBundleDir({ bundleDir: b1, targetSessionId: session.id }, prisma);
    expect(res1.sessions[0].transferStatus).toBe("received_pending_action");
    expect(res1.sessions[0].audioSegmentsIngested).toBe(2);
    expect(res1.sessions[0].encountersIngested).toBe(3);
    expect(res1.sessions[0].conflicts.map((c) => [c.kind, c.recordId])).toEqual(expect.arrayContaining([
      ["audio_anchor_out_of_bounds", "enc-bad-seg"],
      ["audio_anchor_out_of_bounds", "enc-bad-offset"],
    ]));

    // Confirm semantic field draft -> attendance & observations recover, SessionMetric & StudentQuestionResponse untouched
    const transfer = await prisma.stepBridgeTransfer.findUniqueOrThrow({
      where: { direction_transferId_revision: { direction: "from_step", transferId: transferId1, revision: 2 } },
    });
    await processDraftReview({ draftId: transfer.draftId!, action: "confirm", semesterId: semester.id });

    const attendances = await prisma.attendance.findMany({ where: { sessionId: session.id } });
    expect(attendances.find((a) => a.studentId === s1.id)?.present).toBe(true);
    expect(attendances.find((a) => a.studentId === s2.id)?.present).toBe(false);
    const events = await prisma.event.findMany({ where: { sessionId: session.id } });
    expect(events.some((e) => e.studentId === s1.id && e.description.includes("掌握充分"))).toBe(true);
    expect(await prisma.sessionMetric.count({ where: { sessionId: session.id } })).toBe(0);
    expect(await prisma.studentQuestionResponse.count({ where: { studentId: { in: [s1.id, s2.id] } } })).toBe(0);
    expect(await prisma.rewardEntry.count({ where: { studentId: { in: [s1.id, s2.id] } } })).toBe(0);

    const bundle = await getStepSessionBundle(session.id, prisma);
    const byId = new Map(bundle.stepElementEncounters.map((e) => [e.encounterId, e]));
    expect(byId.get("enc-cardless-ok")).toMatchObject({
      studentId: s1.id, segmentIndex: 2, segmentOffsetMs: 15250, audioOffsetMs: 75250, endedAudioOffsetMs: 85250,
    });
    expect(byId.get("enc-bad-seg")).toMatchObject({
      studentId: s1.id, segmentIndex: null, segmentOffsetMs: null, audioOffsetMs: null,
    });
    expect(byId.get("enc-bad-offset")).toMatchObject({
      studentId: s1.id, segmentIndex: 1, segmentOffsetMs: null, audioOffsetMs: null, endedAudioOffsetMs: null,
    });

    // classroom-result.json returning needs_attention (stale_revision) must NOT skip audio & elements + null-duration check
    const sessionNullDur = await prisma.classSession.create({
      data: { code: `20990311${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 2, lessonNumber: 2, type: "REGULAR", date: "2099-03-11", classId: klass.id },
    });
    const stepSessionNullDur = `step-r2-nd-${suffix}`;
    const bRev2 = mkTempDir("beta1-r2-rev2-");
    writeUsbBundle({
      bundleDir: bRev2,
      date: "2099-03-11",
      stepSessionId: stepSessionNullDur,
      title: "降级隔离课",
      classCode: klass.code,
      completedAt: "2099-03-11T10:00:00Z",
      classroomResult: {
        format: STEP_CLASSROOM_RESULT_V1,
        transferId: `tr-nd-2-${suffix}`,
        revision: 2,
        semester: { id: semester.id, name: semester.name },
        session: { id: sessionNullDur.id, code: sessionNullDur.code, number: sessionNullDur.lessonNumber! },
        class: { id: klass.id, code: klass.code, name: klass.name ?? "" },
        stepSessionId: stepSessionNullDur,
        classroomExport: makeSemanticExport({ classCode: klass.code, className: klass.name ?? "", stepSessionId: stepSessionNullDur, students: [{ studentId: s1.studentId, name: s1.name, present: true }] }),
      },
      snapshot: { schemaVersion: 8, session: { id: stepSessionNullDur, students: [], elements: { enabled: true, assignments: [], encounters: [] } } },
    });
    await ingestStepUsbBundleDir({ bundleDir: bRev2, targetSessionId: sessionNullDur.id }, prisma);

    const bStaleWithAudio = mkTempDir("beta1-r2-stale-");
    writeUsbBundle({
      bundleDir: bStaleWithAudio,
      date: "2099-03-11",
      stepSessionId: stepSessionNullDur,
      title: "降级隔离课",
      classCode: klass.code,
      completedAt: "2099-03-11T10:00:00Z",
      classroomResult: {
        format: STEP_CLASSROOM_RESULT_V1,
        transferId: `tr-nd-1-${suffix}`,
        revision: 1,
        semester: { id: semester.id, name: semester.name },
        session: { id: sessionNullDur.id, code: sessionNullDur.code, number: sessionNullDur.lessonNumber! },
        class: { id: klass.id, code: klass.code, name: klass.name ?? "" },
        stepSessionId: stepSessionNullDur,
        classroomExport: makeSemanticExport({ classCode: klass.code, className: klass.name ?? "", stepSessionId: stepSessionNullDur, students: [{ studentId: s1.studentId, name: s1.name, present: true }] }),
      },
      audioSegments: [{ segmentIndex: 1, fileName: "seg-001.m4a", durationSec: null, monotonicOffsetSec: 0 }],
      snapshot: {
        schemaVersion: 8,
        session: {
          id: stepSessionNullDur,
          students: [{ id: "loc-1", name: s1.name, studentNumber: s1.studentId }],
          elements: {
            enabled: true,
            assignments: [],
            encounters: [
              { id: "enc-null-dur-ok", studentID: "loc-1", recordedAt: "2099-03-11T09:10:00Z", audioAnchor: { segmentIndex: 1, offsetSec: 45 } },
              { id: "enc-neg-off", studentID: "loc-1", recordedAt: "2099-03-11T09:11:00Z", audioAnchor: { segmentIndex: 1, offsetSec: -1 } },
            ],
          },
        },
      },
    });
    const staleRes = await ingestStepUsbBundleDir({ bundleDir: bStaleWithAudio, targetSessionId: sessionNullDur.id }, prisma);
    expect(staleRes.sessions[0].transferStatus).toBe("needs_attention");
    expect(staleRes.sessions[0].audioSegmentsIngested).toBe(1);
    expect(staleRes.sessions[0].encountersIngested).toBe(2);
    expect(staleRes.sessions[0].conflicts.map((c) => c.kind)).toEqual(expect.arrayContaining([
      "classroom_result_needs_attention",
      "audio_anchor_out_of_bounds",
    ]));
    const ndBundle = await getStepSessionBundle(sessionNullDur.id, prisma);
    expect(ndBundle.stepElementEncounters.find((e) => e.encounterId === "enc-null-dur-ok")?.segmentOffsetMs).toBe(45000);
    expect(ndBundle.stepElementEncounters.find((e) => e.encounterId === "enc-neg-off")?.segmentOffsetMs).toBeNull();
  });

  it("Row 2b (RC-2): persists targetRecordingId for snapshot-only bundles and updates recordingId when a newer session recording exists", async () => {
    const { suffix, semester, klass, students: [s1] } = await createSyntheticRoster("row2b-rc2");
    const session = await prisma.classSession.create({
      data: { code: `20990312${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, type: "REGULAR", date: "2099-03-12", classId: klass.id },
    });
    const stepSessionId = `step-r2b-${suffix}`;

    const rec1 = await prisma.sessionRecording.create({
      data: {
        sessionId: session.id,
        sourceType: "step",
        sourceSessionId: stepSessionId,
        transferId: `tr-rec1-${suffix}`,
        revision: 1,
        totalSegments: 1,
        receivedSegments: 1,
        status: "transcribed",
        segments: {
          create: {
            segmentIndex: 1,
            startedOffsetMs: 0,
            durationMs: 60000,
            mimeType: "audio/mp4",
            sha256: "1".repeat(64),
            relativeLocator: "synthetic/seg-1.m4a",
            sizeBytes: 128,
          },
        },
      },
    });

    const bSnap1 = mkTempDir("beta1-r2b-s1-");
    writeUsbBundle({
      bundleDir: bSnap1,
      date: "2099-03-12",
      stepSessionId,
      title: "仅快照补录课",
      classCode: klass.code,
      completedAt: "2099-03-12T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        sourceRevision: 1,
        session: {
          id: stepSessionId,
          students: [{ id: "loc-1", name: s1.name, studentNumber: s1.studentId }],
          elements: {
            enabled: true,
            assignments: [],
            encounters: [
              {
                id: "enc-snap-only",
                studentID: "loc-1",
                knowledgePointNameSnapshot: "离子反应",
                recordedAt: "2099-03-12T09:10:00Z",
                audioAnchor: { segmentIndex: 1, offsetSec: 12.5, monotonicTimeSec: 12.5 },
              },
            ],
          },
        },
      },
    });

    const ingest1 = await ingestStepUsbBundleDir({ bundleDir: bSnap1, targetSessionId: session.id }, prisma);
    expect(ingest1.sessions[0].recordingId).toBeNull();
    expect(ingest1.sessions[0].audioSegmentsIngested).toBe(0);
    expect(ingest1.sessions[0].conflicts).toEqual([]);
    const encAfter1 = await prisma.stepElementEncounter.findUniqueOrThrow({
      where: { sessionId_encounterId: { sessionId: session.id, encounterId: "enc-snap-only" } },
    });
    expect(encAfter1.recordingId).toBe(rec1.id);
    expect(encAfter1.segmentIndex).toBe(1);
    expect(encAfter1.segmentOffsetMs).toBe(12500);

    // Newer recording arrives in session; re-ingesting snapshot-only delta with higher sourceRevision updates recordingId to targetRecordingId
    const rec2 = await prisma.sessionRecording.create({
      data: {
        sessionId: session.id,
        sourceType: "step",
        sourceSessionId: stepSessionId,
        transferId: `tr-rec2-${suffix}`,
        revision: 2,
        totalSegments: 1,
        receivedSegments: 1,
        status: "transcribed",
        segments: {
          create: {
            segmentIndex: 1,
            startedOffsetMs: 0,
            durationMs: 90000,
            mimeType: "audio/mp4",
            sha256: "2".repeat(64),
            relativeLocator: "synthetic/seg-2.m4a",
            sizeBytes: 256,
          },
        },
      },
    });

    const bSnap2 = mkTempDir("beta1-r2b-s2-");
    writeUsbBundle({
      bundleDir: bSnap2,
      date: "2099-03-12",
      stepSessionId,
      title: "仅快照补录课",
      classCode: klass.code,
      completedAt: "2099-03-12T10:05:00Z",
      snapshot: {
        schemaVersion: 8,
        sourceRevision: 2,
        session: {
          id: stepSessionId,
          students: [{ id: "loc-1", name: s1.name, studentNumber: s1.studentId }],
          elements: {
            enabled: true,
            assignments: [],
            encounters: [
              {
                id: "enc-snap-only",
                studentID: "loc-1",
                knowledgePointNameSnapshot: "离子反应",
                recordedAt: "2099-03-12T09:10:00Z",
                audioAnchor: { segmentIndex: 1, offsetSec: 70, monotonicTimeSec: 70 },
              },
            ],
          },
        },
      },
    });

    const ingest2 = await ingestStepUsbBundleDir({ bundleDir: bSnap2, targetSessionId: session.id }, prisma);
    expect(ingest2.sessions[0].recordingId).toBeNull();
    expect(ingest2.sessions[0].conflicts).toEqual([]);
    const encAfter2 = await prisma.stepElementEncounter.findUniqueOrThrow({
      where: { sessionId_encounterId: { sessionId: session.id, encounterId: "enc-snap-only" } },
    });
    expect(encAfter2.recordingId).toBe(rec2.id);
    expect(encAfter2.segmentOffsetMs).toBe(70000);
  });

  it("Row 3: enforces idempotent re-import, blocks stale out-of-order sourceRevision, and preserves teacher manual edits with structured conflicts", async () => {
    const { suffix, semester, klass, students: [s1, s2] } = await createSyntheticRoster("row3");
    const session = await prisma.classSession.create({
      data: { code: `20990320${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, type: "REGULAR", date: "2099-03-20", classId: klass.id },
    });
    const stepSessionId = `step-r3-${suffix}`;

    // Packet revision 2 arrives first
    const bRev2 = mkTempDir("beta1-r3-rev2-");
    writeUsbBundle({
      bundleDir: bRev2,
      date: "2099-03-20",
      stepSessionId,
      title: "乱序与教师更正课",
      classCode: klass.code,
      completedAt: "2099-03-20T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        sourceRevision: 2,
        session: {
          id: stepSessionId,
          students: [
            { id: "loc-1", name: s1.name, studentNumber: s1.studentId },
            { id: "loc-2", name: s2.name, studentNumber: s2.studentId },
          ],
          elements: {
            enabled: true,
            assignments: [
              { assignmentId: "a-r3-1", studentID: "loc-1", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-20T09:00:00Z", assignedAt: "2099-03-20T09:00:00Z", returnedAt: "2099-03-20T09:30:00Z" },
            ],
            encounters: [
              { id: "e-r3-1", studentID: "loc-1", assignmentId: "a-r3-1", knowledgePointNameSnapshot: "新版知识点", recordedAt: "2099-03-20T09:10:00Z" },
              { id: "e-r3-2", studentID: "loc-1", assignmentId: "a-r3-1", knowledgePointNameSnapshot: "待更正知识点", recordedAt: "2099-03-20T09:35:00Z" },
            ],
          },
        },
      },
    });
    const first = await ingestStepUsbBundleDir({ bundleDir: bRev2, targetSessionId: session.id }, prisma);
    expect(first.sessions[0].conflicts.map((c) => [c.kind, c.recordId])).toEqual([["encounter_after_card_return", "e-r3-2"]]);

    // Duplicate re-import of revision 2 is idempotent
    const dup = await ingestStepUsbBundleDir({ bundleDir: bRev2, targetSessionId: session.id }, prisma);
    expect(dup.sessions[0].encountersIngested).toBe(0);
    expect(await prisma.stepElementEncounter.count({ where: { sessionId: session.id } })).toBe(2);

    // Out-of-order stale packet (revision 1) cannot overwrite returnedAt or newer encounter
    const bRev1 = mkTempDir("beta1-r3-rev1-");
    writeUsbBundle({
      bundleDir: bRev1,
      date: "2099-03-20",
      stepSessionId,
      title: "乱序与教师更正课",
      classCode: klass.code,
      completedAt: "2099-03-20T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        sourceRevision: 1,
        session: {
          id: stepSessionId,
          students: [{ id: "loc-1", name: s1.name, studentNumber: s1.studentId }],
          elements: {
            enabled: true,
            assignments: [
              { assignmentId: "a-r3-1", studentID: "loc-1", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-20T09:00:00Z", assignedAt: "2099-03-20T09:00:00Z", returnedAt: null },
            ],
            encounters: [
              { id: "e-r3-1", studentID: "loc-1", assignmentId: "a-r3-1", knowledgePointNameSnapshot: "旧版知识点", recordedAt: "2099-03-20T09:10:00Z" },
            ],
          },
        },
      },
    });
    const staleIngest = await ingestStepUsbBundleDir({ bundleDir: bRev1, targetSessionId: session.id }, prisma);
    expect(staleIngest.sessions[0].conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "stale_source_revision", recordId: "a-r3-1" }),
      expect.objectContaining({ kind: "stale_source_revision", recordId: "e-r3-1" }),
    ]));
    const afterStale = await getStepSessionBundle(session.id, prisma);
    expect(afterStale.cardAssignments[0]?.returnedAt).toBe("2099-03-20T09:30:00Z");
    expect(afterStale.stepElementEncounters.find((e) => e.encounterId === "e-r3-1")?.knowledgePointName).toBe("新版知识点");

    // Teacher manually corrects e-r3-2; subsequent revision 3 preserves teacher edit and emits structured conflicts for multiple records
    await runAgentOperation({
      operation: "correct_step_encounter",
      sessionId: session.id,
      encounterId: "e-r3-2",
      expectedSourceRevision: 2,
      expectedTeacherRevision: 0,
      teacherConfirmed: true,
      studentId: s2.id,
      knowledgePointName: "教师手动更正",
    });

    const bRev3 = mkTempDir("beta1-r3-rev3-");
    writeUsbBundle({
      bundleDir: bRev3,
      date: "2099-03-20",
      stepSessionId,
      title: "乱序与教师更正课",
      classCode: klass.code,
      completedAt: "2099-03-20T10:00:00Z",
      snapshot: {
        schemaVersion: 8,
        sourceRevision: 3,
        session: {
          id: stepSessionId,
          students: [{ id: "loc-1", name: s1.name, studentNumber: s1.studentId }],
          elements: {
            enabled: true,
            assignments: [
              { assignmentId: "a-r3-1", studentID: "loc-1", cardId: "card-79", atomicNumber: 79, symbol: "Au", issuedAt: "2099-03-20T09:00:00Z", assignedAt: "2099-03-20T09:00:00Z", returnedAt: "2099-03-20T09:30:00Z" },
            ],
            encounters: [
              { id: "e-r3-2", studentID: "loc-1", assignmentId: "a-r3-1", knowledgePointNameSnapshot: "STEP新覆盖", recordedAt: "2099-03-20T09:35:00Z" },
              { id: "e-r3-3", cardUid: "card-unknown", recordedAt: "2099-03-20T09:40:00Z" },
            ],
          },
        },
      },
    });
    const rev3Res = await ingestStepUsbBundleDir({ bundleDir: bRev3, targetSessionId: session.id }, prisma);
    expect(rev3Res.sessions[0].conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "teacher_edit_conflict", recordId: "e-r3-2" }),
      expect.objectContaining({ kind: "unverified_encounter", recordId: "e-r3-3" }),
    ]));
    expect(rev3Res.sessions[0].warning).toContain("巡堂记录已有教师更正");
    expect(rev3Res.sessions[0].warning).toContain("待核验");
    const afterRev3 = await getStepSessionBundle(session.id, prisma);
    expect(afterRev3.stepElementEncounters.find((e) => e.encounterId === "e-r3-2")).toMatchObject({
      studentId: s2.id,
      knowledgePointName: "教师手动更正",
      teacherRevision: 1,
    });
  });

  it("Row 4: enforces independent reward ledger, rounding, TTY-only confirm boundary, single reversal, rule v1->v2 switch, and leaves metrics/responses untouched", async () => {
    const { suffix, semester, klass, students: [s1, s2] } = await createSyntheticRoster("row4");
    const ruleDir = mkTempDir("beta1-r4-rules-");
    const ruleFile = path.join(ruleDir, "reward-rules.json");
    vi.stubEnv("STUDENT_TRACK_REWARD_RULES", ruleFile);
    fs.writeFileSync(ruleFile, JSON.stringify([
      { version: "v1", basePoints: 3, eventBps: 15000, periodBps: 15000 }, // 3 * 1.5 * 1.5 = 6.75 -> 7
      { version: "v2", basePoints: 1, eventBps: 12500, periodBps: 12000 }, // 1 * 1.25 * 1.2 = 1.5 -> 2
    ]));

    const sessMar = await prisma.classSession.create({
      data: { code: `20990325${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 1, lessonNumber: 1, type: "REGULAR", date: "2099-03-25", classId: klass.id },
    });
    const sessApr = await prisma.classSession.create({
      data: { code: `20990405${suffix.slice(-2)}`, semesterId: semester.id, semesterNumber: 2, lessonNumber: 2, type: "REGULAR", date: "2099-04-05", classId: klass.id },
    });

    // Seed SessionMetric + StepElementEncounter to verify isolation
    const metric = await prisma.sessionMetric.create({
      data: { sessionId: sessMar.id, studentId: s1.id, date: "2099-03-25", scoreA: 4.5, scoreB: 4, scoreC: 5, scoreD: 5, operator: "teacher" },
    });
    await prisma.stepElementEncounter.create({
      data: { sessionId: sessMar.id, studentId: s1.id, encounterId: "e-r4-tap", elementNumber: 79, elementSymbol: "Au", elementName: "金", action: "marked", occurredAt: "2099-03-25T09:10:00Z" },
    });
    // Only official Event(type="课堂表现") enters reward calculation; card tap alone produces 0 entries
    const emptyPreview = (await runAgentOperation({
      operation: "preview_reward", classId: klass.id, period: "2099-03", ruleVersion: "v1",
    })).resource as { entries: unknown[] };
    expect(emptyPreview.entries).toHaveLength(0);

    const marEvent = await prisma.event.create({
      data: { sessionId: sessMar.id, studentId: s1.id, type: "课堂表现", description: "课堂主动推理", rawText: "课堂主动推理" },
    });
    const aprEvent = await prisma.event.create({
      data: { sessionId: sessApr.id, studentId: s2.id, type: "课堂表现", description: "实验规范", rawText: "实验规范" },
    });

    // Agent confirm_reward is rejected at schema level (TTY-only confirm boundary)
    expect(AgentOperationSchema.safeParse({
      operation: "confirm_reward", classId: klass.id, period: "2099-03", ruleVersion: "v1", teacherConfirmed: true,
    }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({
      operation: "reverse_reward", entryId: "any", settlementId: "any",
    }).success).toBe(false);

    // Preview v1: 3 * 1.5 * 1.5 = 6.75 -> 7
    const previewMar = (await runAgentOperation({
      operation: "preview_reward", classId: klass.id, period: "2099-03", ruleVersion: "v1",
    })).resource as { frozen: boolean; previewHash: string; entries: Array<{ sourceEventId: string; points: number }> };
    expect(previewMar).toMatchObject({ frozen: false, entries: [{ sourceEventId: marEvent.id, points: 7 }] });

    const settlementMar = await settleReviewedPeriod({ classId: klass.id, period: "2099-03", ruleVersion: "v1" }, previewMar.previewHash);
    const marEntry = await prisma.rewardEntry.findUniqueOrThrow({ where: { sourceEventId: marEvent.id } });
    expect(marEntry.points).toBe(7);

    // Rule-version switch v1 -> v2 preserves frozen confirmed settlement for 2099-03
    const previewFrozenV2 = (await runAgentOperation({
      operation: "preview_reward", classId: klass.id, period: "2099-03", ruleVersion: "v2",
    })).resource as { frozen: boolean; ruleVersion: string; entries: Array<{ points: number }> };
    expect(previewFrozenV2).toMatchObject({ frozen: true, ruleVersion: "v1", entries: [{ points: 7 }] });
    await expect(settleReviewedPeriod({ classId: klass.id, period: "2099-03", ruleVersion: "v2" }, previewMar.previewHash))
      .rejects.toThrow(/已经冻结/);

    // Reversal (冲正) allowed at most once per entry, and reversal entry itself cannot be reversed
    const rev1 = await reverseReviewedEntry(marEntry.id, settlementMar.id);
    const rev2 = await reverseReviewedEntry(marEntry.id, settlementMar.id);
    expect(rev1.id).toBe(rev2.id);
    expect(rev1.points).toBe(-7);
    await expect(reverseReviewedEntry(rev1.id, settlementMar.id)).rejects.toThrow(/找不到/);

    const marBalance = (await runAgentOperation({
      operation: "list_rewards", studentId: s1.id, period: "2099-03",
    })).resource as { balance: number; entries: unknown[] };
    expect(marBalance).toMatchObject({ balance: 0 });
    expect(marBalance.entries).toHaveLength(2);

    // Modifying historic v1 rule in-place is rejected; switching to v2 settles 2099-04 with 1 * 1.25 * 1.2 = 1.5 -> 2
    fs.writeFileSync(ruleFile, JSON.stringify([
      { version: "v1", basePoints: 99, eventBps: 10000, periodBps: 10000 },
      { version: "v2", basePoints: 1, eventBps: 12500, periodBps: 12000 },
    ]));
    const previewAprBadV1 = (await runAgentOperation({
      operation: "preview_reward", classId: klass.id, period: "2099-04", ruleVersion: "v1",
    })).resource as { previewHash: string };
    await expect(settleReviewedPeriod({ classId: klass.id, period: "2099-04", ruleVersion: "v1" }, previewAprBadV1.previewHash))
      .rejects.toThrow(/新版本号/);

    const previewAprV2 = (await runAgentOperation({
      operation: "preview_reward", classId: klass.id, period: "2099-04", ruleVersion: "v2",
    })).resource as { previewHash: string; entries: Array<{ sourceEventId: string; points: number }> };
    expect(previewAprV2.entries).toMatchObject([{ sourceEventId: aprEvent.id, points: 2 }]);
    await settleReviewedPeriod({ classId: klass.id, period: "2099-04", ruleVersion: "v2" }, previewAprV2.previewHash);

    const classRewardsApr = (await runAgentOperation({
      operation: "get_class_rewards", classId: klass.id, period: "2099-04",
    })).resource as Array<{ studentId: string; balance: number; awards: number; reversals: number }>;
    expect(classRewardsApr.find((r) => r.studentId === s2.id)).toMatchObject({ balance: 2, awards: 1, reversals: 0 });

    // SessionMetric & StudentQuestionResponse stay untouched
    const metricAfter = await prisma.sessionMetric.findUniqueOrThrow({ where: { id: metric.id } });
    expect(metricAfter).toMatchObject({ scoreA: 4.5, scoreB: 4, scoreC: 5, scoreD: 5 });
    expect(await prisma.sessionMetric.count({ where: { sessionId: { in: [sessMar.id, sessApr.id] } } })).toBe(1);
    expect(await prisma.studentQuestionResponse.count({ where: { studentId: { in: [s1.id, s2.id] } } })).toBe(0);
  });
});
