import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { getStepSessionBundle, listStepInboxSessions } from "@/services/step-inbox-service";
import { ingestStepUsbBundleDir } from "@/services/step-usb-ingest-service";

const tempDirs: string[] = [];

let semesterId = "";
let studentId = "";
afterEach(async () => {
  vi.unstubAllEnvs();
  if (semesterId) {
    await prisma.classSession.deleteMany({ where: { semesterId } });
    await prisma.student.deleteMany({ where: { id: studentId } });
    await prisma.class.deleteMany({ where: { semesterId } });
    await prisma.semester.deleteMany({ where: { id: semesterId } });
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("step-usb-ingest-service & step-inbox-service", () => {
  it("verifies SHA-256, ingests audio + element encounters idempotently, and exposes them to inbox & Agent API", async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const semester = await prisma.semester.create({
      data: { name: `USB测试学期-${suffix}`, startDate: "2026-09-01", endDate: "2027-01-31" },
    });
    semesterId = semester.id;
    const cls = await prisma.class.create({
      data: { semesterId: semester.id, code: `U-${suffix.slice(-4)}`, name: "USB联调班" },
    });
    const student = await prisma.student.create({
      data: { name: "张三", studentId: `test-stu-${suffix}`, gender: "男" },
    });
    studentId = student.id;
    await prisma.studentClassEnrollment.create({
      data: { studentId: student.id, semesterId: semester.id, classId: cls.id, rosterStatus: "ACTIVE" },
    });
    const session = await prisma.classSession.create({
      data: {
        code: `20261207${suffix.slice(-2)}`,
        semesterId: semester.id,
        semesterNumber: 1,
        type: "REGULAR",
        lessonNumber: 1,
        date: "2026-12-07",
        classId: cls.id,
        displayLabel: "函数单调性",
      },
    });

    const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "step-usb-bundle-"));
    tempDirs.push(bundleDir);
    vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", path.join(bundleDir, "media"));
    const stepSessionId = `step-sess-${suffix}`;
    const sessDir = path.join(bundleDir, stepSessionId);
    const audioDir = path.join(sessDir, "audio");
    fs.mkdirSync(audioDir, { recursive: true });

    const audioBytes = Buffer.from("FAKE-M4A-AUDIO-SEGMENT-CONTENT");
    const audioSha = createHash("sha256").update(audioBytes).digest("hex");
    fs.writeFileSync(path.join(audioDir, "seg-001.m4a"), audioBytes);

    const audioManifest = JSON.stringify({
      sessionId: stepSessionId,
      segments: [{ segmentIndex: 1, fileName: "seg-001.m4a", durationSec: 120, monotonicOffsetSec: 0, sha256: audioSha }],
    });
    fs.writeFileSync(path.join(audioDir, "audio-manifest.json"), audioManifest);

    const snapshot = JSON.stringify({
      schemaVersion: 8,
      session: {
        id: stepSessionId,
        students: [{ id: "local-stu-1", name: "张三", studentNumber: student.studentId }],
        elements: {
          enabled: true,
          assignments: [
            {
              assignmentId: "assign-1",
              studentID: "local-stu-1",
              cardId: "card-79",
              atomicNumber: 79,
              symbol: "Au",
              assignedAt: "2026-12-07T02:10:00Z",
              replacedAt: "2026-12-07T02:16:00Z",
              drawType: "initial",
            },
          ],
          encounters: [
            {
              id: "enc-1",
              studentID: "local-stu-1",
              assignmentId: "assign-1",
              knowledgePointNameSnapshot: "函数单调性",
              recordedAt: "2026-12-07T02:15:00Z",
              endedAt: "2026-12-07T02:15:42Z",
              audioAnchor: { segmentIndex: 1, fileName: "seg-001.m4a", offsetSec: 42.5, monotonicTimeSec: 42.5 },
              endedAudioAnchor: { segmentIndex: 1, fileName: "seg-001.m4a", offsetSec: 84.5, monotonicTimeSec: 84.5 },
            },
          ],
        },
      },
    });
    fs.writeFileSync(path.join(sessDir, "snapshot.json"), snapshot);

    const files = ["snapshot.json", "audio/audio-manifest.json", "audio/seg-001.m4a"].map((rel) => {
      const full = path.join(sessDir, rel);
      const buf = fs.readFileSync(full);
      return { relativePath: `${stepSessionId}/${rel}`, byteCount: buf.byteLength, sha256: createHash("sha256").update(buf).digest("hex") };
    });

    fs.writeFileSync(
      path.join(bundleDir, "bundle-manifest.json"),
      JSON.stringify({
        format: "step.android-usb-daily-bundle.v1",
        date: "2026-12-07",
        exportedAt: "2026-12-07T02:30:00Z",
        devicePlatform: "android",
        sessions: [
          {
            sessionId: stepSessionId,
            title: "函数单调性",
            classCode: cls.code,
            completedAt: "2026-12-07T02:25:00Z",
            hasClassroomResult: false,
            hasExportV2: false,
            hasElements: true,
            encounterCount: 1,
            audioSegmentCount: 1,
            files,
          },
        ],
      }),
    );

    // 1st ingest
    const res1 = await ingestStepUsbBundleDir({ bundleDir, targetSessionId: session.id }, prisma);
    expect(res1.sessionCount).toBe(1);
    expect(res1.sessions[0].audioSegmentsIngested).toBe(1);
    expect(res1.sessions[0].encountersIngested).toBe(1);

    // 2nd ingest is idempotent
    const res2 = await ingestStepUsbBundleDir({ bundleDir, targetSessionId: session.id }, prisma);
    expect(res2.sessions[0].recordingId).toBe(res1.sessions[0].recordingId);

    // Verify inbox & session bundle
    const inbox = await listStepInboxSessions({ semesterId: semester.id }, prisma);
    expect(inbox).toHaveLength(1);
    expect(inbox[0].recording?.receivedSegments).toBe(1);
    expect(inbox[0].elementEncounterCount).toBe(1);

    const bundle = await getStepSessionBundle(session.id, prisma);
    expect(bundle.cardAssignments).toMatchObject([{ studentId: student.id, assignmentId: "assign-1" }]);
    expect(bundle.stepElementEncounters[0]).toMatchObject({ segmentIndex: 1, segmentOffsetMs: 42500 });
    expect(bundle.stepElementEncounters).toHaveLength(1);
    expect(bundle.stepElementEncounters[0].elementSymbol).toBe("Au");
    expect(bundle.stepElementEncounters[0].audioOffsetMs).toBe(42500);
    expect(bundle.stepElementEncounters[0].endedAudioOffsetMs).toBe(84500);
    expect(bundle.stepElementEncounters[0].knowledgePointName).toBe("函数单调性");
    expect(bundle.stepElementEncounters[0].studentId).toBe(student.id);

    // Verify Agent API operations
    const agentList = await runAgentOperation({ operation: "list_step_inbox_sessions", semesterId: semester.id, limit: 10 });
    expect(agentList.state).toBe("completed");
    const agentBundle = await runAgentOperation({ operation: "get_step_session_bundle", sessionId: session.id });
    expect(agentBundle.state).toBe("completed");

    // An expired assignment cannot claim a later contact. Cardless observations remain valid.
    const revised = JSON.parse(snapshot);
    const contacts = revised.session.elements.encounters;
    contacts.push({ ...contacts[0], id: "test-expired", recordedAt: "2026-12-07T02:17:00Z" });
    contacts.push({ id: "test-no-card", studentID: "local-stu-1", recordedAt: "2026-12-07T02:18:00Z" });
    const updatedBytes = Buffer.from(JSON.stringify(revised));
    fs.writeFileSync(path.join(sessDir, "snapshot.json"), updatedBytes);
    const manifestPath = path.join(bundleDir, "bundle-manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    Object.assign(manifest.sessions[0].files[0], {
      byteCount: updatedBytes.length, sha256: createHash("sha256").update(updatedBytes).digest("hex"),
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    await prisma.stepElementEncounter.update({
      where: { sessionId_encounterId: { sessionId: session.id, encounterId: "enc-1" } },
      data: { sourceRevision: 2, knowledgePointName: "合成修订" },
    });
    await ingestStepUsbBundleDir({ bundleDir, targetSessionId: session.id }, prisma);
    const checked = await getStepSessionBundle(session.id, prisma);
    expect(checked.stepElementEncounters).toMatchObject([
      { studentId: student.id, sourceRevision: 2, knowledgePointName: "合成修订" },
      { studentId: null, encounterId: "test-expired" },
      { studentId: student.id, assignmentId: null },
    ]);
    const correction = { operation: "correct_step_encounter", sessionId: session.id, encounterId: "test-expired",
      expectedSourceRevision: 1, expectedTeacherRevision: 0, teacherConfirmed: true, studentId, knowledgePointName: "合成更正" } as const;
    await runAgentOperation(correction);
    expect((await runAgentOperation(correction)).resource).toMatchObject({ duplicate: true });
    await ingestStepUsbBundleDir({ bundleDir, targetSessionId: session.id }, prisma);
    expect((await runAgentOperation({ operation: "get_card_history", sessionId: session.id })).resource)
      .toMatchObject({ unresolved: [] });
    expect(await prisma.rewardEntry.count({ where: { studentId } })).toBe(0);
  });
});
