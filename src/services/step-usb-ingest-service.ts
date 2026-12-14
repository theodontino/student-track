import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";
import {
  queueStepClassroomPreset,
  receiveStepClassroomResult,
} from "@/services/step-direct-bridge-service";
import {
  createOrGetSessionRecording,
  receiveSessionRecordingSegment,
} from "@/services/student-media-service";

const ANDROID_BRIDGE_ROOT = "/sdcard/Android/data/com.theodontino.step/files/st-usb-bridge";

interface UsbFileDigest {
  relativePath: string;
  byteCount: number;
  sha256: string;
}

interface UsbSessionBundleEntry {
  sessionId: string;
  title: string;
  classCode?: string | null;
  completedAt: string;
  hasClassroomResult: boolean;
  hasExportV2: boolean;
  hasElements: boolean;
  encounterCount: number;
  audioSegmentCount: number;
  files: UsbFileDigest[];
}

interface UsbDailyBundleManifest {
  format: string;
  date: string;
  exportedAt: string;
  devicePlatform?: string;
  sessions: UsbSessionBundleEntry[];
}

function findAdbBinary(): string | null {
  const candidates = [
    process.env.ADB_PATH,
    path.join(process.env.HOME ?? "", "Library/Android/sdk/platform-tools/adb"),
    "/opt/homebrew/bin/adb",
    "/usr/local/bin/adb",
    "adb",
  ].filter((v): v is string => Boolean(v));
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["version"], { stdio: "ignore", timeout: 3000 });
      return bin;
    } catch {
      // try next
    }
  }
  return null;
}

function runAdb(adb: string, args: string[], timeout = 30_000): string {
  return execFileSync(adb, args, { encoding: "utf8", timeout }).trim();
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function getAndroidUsbStatus() {
  const adb = findAdbBinary();
  if (!adb) {
    return { adbAvailable: false, connected: false, devices: [] as Array<{ serial: string; model: string }>, outboxDates: [] as string[] };
  }
  try {
    const out = runAdb(adb, ["devices", "-l"], 5000);
    const devices = out
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && line.includes("device") && !line.includes("offline") && !line.includes("unauthorized"))
      .map((line) => {
        const serial = line.split(/\s+/)[0];
        const modelMatch = line.match(/model:([^\s]+)/);
        return { serial, model: modelMatch ? modelMatch[1] : serial };
      });
    if (devices.length === 0) {
      return { adbAvailable: true, connected: false, devices: [], outboxDates: [] as string[] };
    }
    let outboxDates: string[] = [];
    try {
      const listing = runAdb(adb, ["shell", "ls", "-1", `${ANDROID_BRIDGE_ROOT}/outbox`], 5000);
      outboxDates = listing
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s))
        .sort()
        .reverse();
    } catch {
      outboxDates = [];
    }
    return { adbAvailable: true, connected: true, devices, outboxDates };
  } catch {
    return { adbAvailable: true, connected: false, devices: [], outboxDates: [] };
  }
}

export interface StepUsbIngestConflict {
  kind: string;
  recordId: string;
  message: string;
}

interface AssignmentWindowLike {
  assignmentId: string;
  studentId: string | null;
  studentID?: string;
  cardId: string;
  atomicNumber: number;
  symbol?: string;
  assignedAt: string;
  replacedAt: string | null;
  returnedAt: string | null;
  issuedAt: string | null;
  sourceRevision: number;
}

function parseAssignmentWindow(a: { assignedAt: string; replacedAt: string | null; returnedAt: string | null }) {
  const start = Date.parse(a.assignedAt);
  if (Number.isNaN(start)) return null;
  const ends: number[] = [];
  if (a.replacedAt) {
    const r = Date.parse(a.replacedAt);
    if (Number.isNaN(r)) return null;
    ends.push(r);
  }
  if (a.returnedAt) {
    const r = Date.parse(a.returnedAt);
    if (Number.isNaN(r)) return null;
    ends.push(r);
  }
  const end = ends.length > 0 ? Math.min(...ends) : Number.POSITIVE_INFINITY;
  return end >= start ? { start, end } : null;
}

function isWindowActiveAt(a: { assignedAt: string; replacedAt: string | null; returnedAt: string | null }, timeMs: number): boolean {
  if (Number.isNaN(timeMs)) return false;
  const win = parseAssignmentWindow(a);
  if (!win) return false;
  return win.start <= timeMs && timeMs < win.end;
}

export async function ingestStepUsbBundleDir(
  options: { bundleDir: string; targetSessionId?: string },
  db: PrismaClient = defaultPrisma,
) {
  const bundleDir = path.resolve(options.bundleDir);
  const manifestPath = path.join(bundleDir, "bundle-manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new ServiceError("USB 导出目录缺少 bundle-manifest.json", 400);
  }
  const manifestRaw = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(manifestRaw) as UsbDailyBundleManifest;
  if (manifest.format !== "step.android-usb-daily-bundle.v1" || !Array.isArray(manifest.sessions)) {
    throw new ServiceError("不支持的 STEP Android USB 日包格式", 400);
  }
  const bundleSha256 = createHash("sha256").update(manifestRaw).digest("hex");

  const results: Array<{
    stepSessionId: string;
    stSessionId: string | null;
    title: string;
    transferStatus: string;
    recordingId: string | null;
    audioSegmentsIngested: number;
    encountersIngested: number;
    conflicts: StepUsbIngestConflict[];
    warning?: string;
  }> = [];

  for (const entry of manifest.sessions) {
    // 1. Verify every file digest in this session
    for (const digest of entry.files) {
      const full = path.resolve(bundleDir, digest.relativePath);
      if (!full.startsWith(bundleDir + path.sep) || !fs.existsSync(full)) {
        throw new ServiceError(`USB 日包缺少文件：${digest.relativePath}`, 400);
      }
      const actual = sha256File(full);
      if (actual !== digest.sha256) {
        throw new ServiceError(`USB 文件校验失败（SHA-256 不匹配）：${digest.relativePath}`, 400);
      }
    }

    const sessionDir = path.join(bundleDir, entry.sessionId);
    const resultPath = path.join(sessionDir, "classroom-result.json");
    let stSessionId: string | null = options.targetSessionId ?? null;
    let transferId = `usb-${entry.sessionId}`;
    let revision = 1;
    let transferStatus = "skipped_unlinked";
    const conflicts: StepUsbIngestConflict[] = [];
    const addConflict = (kind: string, recordId: string, message: string) => {
      if (!conflicts.some((c) => c.kind === kind && c.recordId === recordId && c.message === message)) {
        conflicts.push({ kind, recordId, message });
      }
    };

    if (fs.existsSync(resultPath)) {
      const parsedResult = JSON.parse(fs.readFileSync(resultPath, "utf8"));
      transferId = String(parsedResult.transferId ?? transferId);
      revision = Number(parsedResult.revision ?? 1);
      stSessionId = String(parsedResult.session?.id ?? stSessionId ?? "") || null;
      const receipt = await receiveStepClassroomResult(parsedResult, db);
      transferStatus = receipt.status;
      if (receipt.status === "needs_attention") {
        addConflict("classroom_result_needs_attention", transferId, receipt.resultCode ?? "课堂结果待核验");
      }
      await db.stepBridgeTransfer.updateMany({
        where: { direction: "from_step", transferId, revision },
        data: { channel: "android_usb", bundleSha256 },
      });
    } else if (!stSessionId && entry.classCode) {
      const matches = await db.classSession.findMany({
        take: 2,
        where: { date: manifest.date, class: { code: entry.classCode }, type: "REGULAR" },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (matches.length === 1) stSessionId = matches[0]!.id;
      else addConflict("unlinked_session", entry.sessionId, "课堂未绑定 ST 预置且当日同班号无唯一课次，已跳过自动归属");
    }

    // 2. Ingest segmented audio into SessionRecording + SessionRecordingSegment
    let recordingId: string | null = null;
    let audioSegmentsIngested = 0;
    const manifestDurationMsByIndex = new Map<number, number | null>();
    const audioManifestPath = path.join(sessionDir, "audio", "audio-manifest.json");
    if (stSessionId && fs.existsSync(audioManifestPath)) {
      const audioManifest = JSON.parse(fs.readFileSync(audioManifestPath, "utf8"));
      const segments: Array<{
        segmentIndex: number;
        fileName: string;
        startedAtUTC?: string;
        durationSec?: number | null;
        monotonicOffsetSec?: number;
        sha256: string;
      }> = Array.isArray(audioManifest.segments) ? audioManifest.segments : [];
      if (segments.length > 0) {
        const rec = await createOrGetSessionRecording(
          {
            sessionId: stSessionId,
            sourceType: "step",
            sourceSessionId: entry.sessionId,
            transferId,
            revision,
            totalSegments: segments.length,
          },
          db,
        );
        recordingId = rec.id;
        for (const seg of segments) {
          const segFile = path.join(sessionDir, "audio", seg.fileName);
          if (!fs.existsSync(segFile)) continue;
          const segmentIndex = Math.max(1, Number(seg.segmentIndex));
          const hasDuration = typeof seg.durationSec === "number" && Number.isFinite(seg.durationSec) && seg.durationSec >= 0;
          manifestDurationMsByIndex.set(segmentIndex, hasDuration ? Math.round(seg.durationSec! * 1000) : null);
          const bytes = fs.readFileSync(segFile);
          const actualSha = createHash("sha256").update(bytes).digest("hex");
          await receiveSessionRecordingSegment(
            {
              recordingId: rec.id,
              segment: {
                segmentIndex,
                startedOffsetMs: Math.max(0, Math.round(Number(seg.monotonicOffsetSec ?? 0) * 1000)),
                durationMs: hasDuration ? Math.max(1000, Math.round(seg.durationSec! * 1000)) : 1000,
                mimeType: "audio/mp4",
                sha256: actualSha,
                bytes: new Uint8Array(bytes),
              },
            },
            db,
          );
          audioSegmentsIngested += 1;
        }
      }
    }

    // 3. Ingest STEP Elements encounters from snapshot.json
    let encountersIngested = 0;
    const snapshotPath = path.join(sessionDir, "snapshot.json");
    if (stSessionId && fs.existsSync(snapshotPath)) {
      const snap = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
      const sessionObj = snap.session ?? snap;
      if (!fs.existsSync(resultPath)) {
        const snapRev = Number(sessionObj.elements?.sourceRevision ?? snap.sourceRevision ?? snap.transferRevision ?? 0);
        if (Number.isInteger(snapRev) && snapRev > 0) revision = snapRev;
      }
      const studentsArr: Array<{ id: string; name?: string; studentNumber?: string }> = Array.isArray(sessionObj.students)
        ? sessionObj.students
        : [];
      const localStudentById = new Map(studentsArr.map((s) => [s.id, s]));
      const assignmentsArr: Array<{
        assignmentId: string;
        studentID: string;
        assignedAt?: string;
        issuedAt?: string | null;
        replacedAt?: string | null;
        returnedAt?: string | null;
        cardId?: string;
        atomicNumber?: number;
        symbol?: string;
      }> = Array.isArray(sessionObj.elements?.assignments) ? sessionObj.elements.assignments : [];

      const encounters: Array<{
        id: string;
        studentID?: string;
        studentId?: string;
        assignmentId?: string;
        knowledgePointNameSnapshot?: string;
        elementNumber?: number;
        elementSymbol?: string;
        elementName?: string;
        action?: string;
        cardUid?: string;
        recordedAt?: string;
        occurredAt?: string;
        endedAt?: string | null;
        audioAnchor?: { segmentIndex?: number; monotonicTimeSec?: number; offsetSec?: number } | null;
        endedAudioAnchor?: { segmentIndex?: number; monotonicTimeSec?: number; offsetSec?: number } | null;
        audioOffsetSec?: number;
        deletedAt?: string | null;
      }> = Array.isArray(sessionObj.elements?.encounters) ? sessionObj.elements.encounters : [];

      const sessionId = stSessionId;
      const session = await db.classSession.findUniqueOrThrow({ where: { id: sessionId } });
      const roster = session.classId ? await db.studentClassEnrollment.findMany({
        where: { classId: session.classId, semesterId: session.semesterId, rosterStatus: "ACTIVE" },
        select: { student: { select: { studentId: true, id: true } } },
      }) : [];
      const byNumber = new Map(roster.map(({ student }) => [student.studentId, student.id]));
      const resolve = (sid?: string) => {
        const number = sid && localStudentById.get(sid)?.studentNumber;
        return number ? byNumber.get(number) ?? null : null;
      };
      const toAnchorMs = (anchor?: { monotonicTimeSec?: number; offsetSec?: number } | null, fallbackSec?: number) => {
        if (typeof anchor?.monotonicTimeSec === "number" && Number.isFinite(anchor.monotonicTimeSec)) {
          return Math.round(anchor.monotonicTimeSec * 1000);
        }
        if (typeof anchor?.offsetSec === "number" && Number.isFinite(anchor.offsetSec)) {
          return Math.round(anchor.offsetSec * 1000);
        }
        if (typeof fallbackSec === "number" && Number.isFinite(fallbackSec)) {
          return Math.round(fallbackSec * 1000);
        }
        return null;
      };

      const targetRecordingId = recordingId ?? (await db.sessionRecording.findFirst({
        where: { sessionId, sourceType: "step" },
        orderBy: [{ revision: "desc" }, { createdAt: "desc" }],
        select: { id: true },
      }))?.id ?? null;
      const dbSegments = targetRecordingId
        ? await db.sessionRecordingSegment.findMany({
            where: { recordingId: targetRecordingId },
            orderBy: { segmentIndex: "asc" },
          })
        : [];
      const segmentByIndex = new Map(dbSegments.map((s) => [s.segmentIndex, s]));
      const maxDurationForSegment = (seg: { segmentIndex: number; durationMs: number }) =>
        manifestDurationMsByIndex.has(seg.segmentIndex)
          ? manifestDurationMsByIndex.get(seg.segmentIndex)!
          : seg.durationMs;

      await db.$transaction(async tx => {
        const existingAssignments = await tx.stepCardAssignment.findMany({ where: { sessionId } });
        const effectiveAssignments = new Map<string, AssignmentWindowLike>(
          existingAssignments.map((a) => [a.assignmentId, {
            assignmentId: a.assignmentId,
            studentId: a.studentId,
            cardId: a.cardId,
            atomicNumber: a.atomicNumber,
            assignedAt: a.assignedAt,
            replacedAt: a.replacedAt,
            returnedAt: a.returnedAt,
            issuedAt: a.issuedAt,
            sourceRevision: a.sourceRevision,
          }]),
        );

        for (const card of assignmentsArr) {
          if (!card.assignmentId || !card.cardId || !card.atomicNumber || !card.assignedAt) {
            if (card.assignmentId) addConflict("invalid_card_assignment", card.assignmentId, "发卡记录缺少必要字段");
            continue;
          }
          const key = { sessionId, assignmentId: card.assignmentId };
          const where = { sessionId_assignmentId: key };
          const old = effectiveAssignments.get(card.assignmentId) ?? null;
          const studentId = resolve(card.studentID);
          if (old && (old.studentId !== studentId || old.cardId !== card.cardId || old.assignedAt !== card.assignedAt)) {
            addConflict("assignment_history_conflict", card.assignmentId, "分配历史冲突，保留原归属");
            continue;
          }
          if (old && old.sourceRevision >= revision) {
            if (old.sourceRevision > revision) {
              addConflict("stale_source_revision", card.assignmentId, `发卡记录 ${card.assignmentId} 版本过期，保留新版本`);
            }
            effectiveAssignments.set(card.assignmentId, {
              ...old,
              studentID: card.studentID,
              symbol: card.symbol ?? old.symbol,
            });
            continue;
          }
          const dates = {
            returnedAt: card.returnedAt ?? null,
            replacedAt: card.replacedAt ?? null,
            issuedAt: card.issuedAt ?? null,
            sourceRevision: revision,
          };
          await tx.stepCardAssignment.upsert({ where, update: dates, create: {
            ...key, ...dates, studentId, cardId: card.cardId, atomicNumber: card.atomicNumber, assignedAt: card.assignedAt,
          } });
          effectiveAssignments.set(card.assignmentId, {
            assignmentId: card.assignmentId,
            studentId,
            studentID: card.studentID,
            cardId: card.cardId,
            atomicNumber: card.atomicNumber,
            symbol: card.symbol,
            assignedAt: card.assignedAt,
            ...dates,
          });
        }

        // Detect overlapping active assignment windows for the same cardId in this session
        const assignmentsByCardId = new Map<string, AssignmentWindowLike[]>();
        for (const a of effectiveAssignments.values()) {
          const list = assignmentsByCardId.get(a.cardId) ?? [];
          list.push(a);
          assignmentsByCardId.set(a.cardId, list);
        }
        for (const [cardId, list] of assignmentsByCardId) {
          list.sort((a, b) => a.assignedAt.localeCompare(b.assignedAt) || a.assignmentId.localeCompare(b.assignmentId));
          for (let i = 0; i < list.length; i++) {
            const winA = parseAssignmentWindow(list[i]!);
            if (!winA) {
              addConflict("invalid_card_assignment", list[i]!.assignmentId, `元素卡 ${cardId} 分配时间窗口无效`);
              continue;
            }
            for (let j = i + 1; j < list.length; j++) {
              const winB = parseAssignmentWindow(list[j]!);
              if (winB && winA.start < winB.end && winB.start < winA.end) {
                addConflict(
                  "overlapping_card_assignment",
                  list[j]!.assignmentId,
                  `元素卡 ${cardId} 在同一课次存在重叠有效分配窗口（${list[i]!.assignmentId} 与 ${list[j]!.assignmentId}）`,
                );
              }
            }
          }
        }

        for (const enc of encounters) {
          const sid = enc.studentID ?? enc.studentId;
          const occurredAt = enc.recordedAt ?? enc.occurredAt ?? entry.completedAt;
          const time = Date.parse(occurredAt);
          let resolvedAssignment: AssignmentWindowLike | undefined;
          let studentId: string | null = null;

          if (enc.assignmentId) {
            const card = effectiveAssignments.get(enc.assignmentId);
            const activeForCardAtTime = card
              ? (assignmentsByCardId.get(card.cardId) ?? []).filter((a) => isWindowActiveAt(a, time))
              : [];
            const studentMatches = Boolean(
              card && (!sid || (card.studentID ? card.studentID === sid : card.studentId === resolve(sid))),
            );
            const cardUidMatches = Boolean(card && (!enc.cardUid || enc.cardUid === card.cardId));
            const windowValid = Boolean(card && isWindowActiveAt(card, time) && activeForCardAtTime.length === 1);
            if (card && studentMatches && cardUidMatches && windowValid) {
              resolvedAssignment = card;
              studentId = sid ? resolve(sid) : card.studentId;
            } else if (card && activeForCardAtTime.length > 1) {
              addConflict("overlapping_card_assignment", enc.id, `巡堂记录 ${enc.id} 命中重叠卡分配窗口，已保持待核验`);
            } else if (card?.returnedAt && !Number.isNaN(Date.parse(card.returnedAt)) && !Number.isNaN(time) && time >= Date.parse(card.returnedAt)) {
              addConflict("encounter_after_card_return", enc.id, `巡堂记录 ${enc.id} 发生于元素卡归还之后，已保持待核验`);
            } else {
              addConflict("unverified_encounter", enc.id, "部分巡堂记录的学生或分配待核验");
            }
          } else if (enc.cardUid) {
            const activeMatches = (assignmentsByCardId.get(enc.cardUid) ?? []).filter((a) => isWindowActiveAt(a, time));
            if (activeMatches.length === 1) {
              const matched = activeMatches[0]!;
              const studentMatches = !sid || (matched.studentID ? matched.studentID === sid : matched.studentId === resolve(sid));
              if (studentMatches) {
                resolvedAssignment = matched;
                studentId = sid ? resolve(sid) : matched.studentId;
              } else {
                addConflict("unverified_encounter", enc.id, "部分巡堂记录的学生或分配待核验");
              }
            } else if (activeMatches.length > 1) {
              addConflict("overlapping_card_assignment", enc.id, `巡堂记录 ${enc.id} 命中重叠卡分配窗口，已保持待核验`);
            } else {
              addConflict("unverified_encounter", enc.id, "部分巡堂记录的学生或分配待核验");
            }
          } else {
            studentId = resolve(sid);
            if (!studentId) {
              addConflict("unverified_encounter", enc.id, "部分巡堂记录的学生或分配待核验");
            }
          }

          const key = { sessionId, encounterId: enc.id };
          const where = { sessionId_encounterId: key };
          const old = await tx.stepElementEncounter.findUnique({ where });
          if (old?.teacherRevision) {
            if (old.sourceRevision < revision) {
              addConflict("teacher_edit_conflict", enc.id, "巡堂记录已有教师更正，保留更正并等待核对");
            } else if (old.sourceRevision > revision) {
              addConflict("stale_source_revision", enc.id, `巡堂记录 ${enc.id} 版本过期，保留教师更正`);
            }
            continue;
          }
          if (old && old.sourceRevision > revision) {
            addConflict("stale_source_revision", enc.id, `巡堂记录 ${enc.id} 版本过期，保留新版本`);
            continue;
          }
          if (old && (old.studentId !== studentId || old.stepSessionId !== entry.sessionId || old.occurredAt !== occurredAt)) {
            addConflict("encounter_history_conflict", enc.id, "巡堂历史冲突，保留原记录");
            continue;
          }
          if (old && old.sourceRevision >= revision) continue;

          // Validate audio anchor bounds
          let segmentIndex: number | null = enc.audioAnchor?.segmentIndex ?? null;
          let segmentOffsetMs: number | null = toAnchorMs(null, enc.audioAnchor?.offsetSec);
          let audioOffsetMs: number | null = toAnchorMs(enc.audioAnchor, enc.audioOffsetSec);
          let endedAudioOffsetMs: number | null = toAnchorMs(enc.endedAudioAnchor);

          if (enc.audioAnchor) {
            if (segmentIndex !== null) {
              const seg = Number.isInteger(segmentIndex) ? segmentByIndex.get(segmentIndex) : undefined;
              if (!seg) {
                addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的音频分片索引 ${String(segmentIndex)} 不存在`);
                segmentIndex = null;
                segmentOffsetMs = null;
                audioOffsetMs = null;
                if (enc.endedAudioAnchor?.segmentIndex == null) endedAudioOffsetMs = null;
              } else {
                const maxDur = maxDurationForSegment(seg);
                if (segmentOffsetMs !== null && (segmentOffsetMs < 0 || (maxDur !== null && segmentOffsetMs > maxDur))) {
                  addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的分片内偏移 ${segmentOffsetMs}ms 超出范围`);
                  segmentOffsetMs = null;
                  audioOffsetMs = null;
                }
                if (audioOffsetMs !== null && typeof enc.audioAnchor.monotonicTimeSec === "number") {
                  if (audioOffsetMs < seg.startedOffsetMs || (maxDur !== null && audioOffsetMs > seg.startedOffsetMs + maxDur)) {
                    addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的音频时间偏移 ${audioOffsetMs}ms 超出范围`);
                    audioOffsetMs = null;
                  }
                }
              }
            } else if (audioOffsetMs !== null && audioOffsetMs < 0) {
              addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的音频偏移不能为负`);
              segmentOffsetMs = null;
              audioOffsetMs = null;
            }
          } else if (audioOffsetMs !== null && audioOffsetMs < 0) {
            addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的音频偏移不能为负`);
            audioOffsetMs = null;
          }

          if (endedAudioOffsetMs !== null && enc.endedAudioAnchor) {
            if (enc.endedAudioAnchor.segmentIndex != null) {
              const endSeg = Number.isInteger(enc.endedAudioAnchor.segmentIndex)
                ? segmentByIndex.get(enc.endedAudioAnchor.segmentIndex)
                : undefined;
              if (!endSeg) {
                addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束音频分片索引 ${String(enc.endedAudioAnchor.segmentIndex)} 不存在`);
                endedAudioOffsetMs = null;
              } else {
                const endMaxDur = maxDurationForSegment(endSeg);
                if (typeof enc.endedAudioAnchor.offsetSec === "number") {
                  const endSegOff = Math.round(enc.endedAudioAnchor.offsetSec * 1000);
                  if (endSegOff < 0 || (endMaxDur !== null && endSegOff > endMaxDur)) {
                    addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束分片偏移 ${endSegOff}ms 超出范围`);
                    endedAudioOffsetMs = null;
                  }
                }
                if (endedAudioOffsetMs !== null && typeof enc.endedAudioAnchor.monotonicTimeSec === "number") {
                  if (endedAudioOffsetMs < endSeg.startedOffsetMs || (endMaxDur !== null && endedAudioOffsetMs > endSeg.startedOffsetMs + endMaxDur)) {
                    addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束音频偏移 ${endedAudioOffsetMs}ms 超出范围`);
                    endedAudioOffsetMs = null;
                  }
                }
              }
            } else if (typeof enc.endedAudioAnchor.monotonicTimeSec === "number") {
              if (dbSegments.length === 0) {
                addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 缺少对应录音分片`);
                endedAudioOffsetMs = null;
              } else {
                const matchingSeg = dbSegments.find((s) => {
                  const maxDur = maxDurationForSegment(s);
                  return endedAudioOffsetMs! >= s.startedOffsetMs && (maxDur === null || endedAudioOffsetMs! <= s.startedOffsetMs + maxDur);
                });
                if (!matchingSeg) {
                  addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束音频偏移 ${endedAudioOffsetMs}ms 超出范围`);
                  endedAudioOffsetMs = null;
                } else if (typeof enc.endedAudioAnchor.offsetSec === "number") {
                  const endSegOff = Math.round(enc.endedAudioAnchor.offsetSec * 1000);
                  const maxDur = maxDurationForSegment(matchingSeg);
                  if (endSegOff < 0 || (maxDur !== null && endSegOff > maxDur)) {
                    addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束分片偏移 ${endSegOff}ms 超出范围`);
                    endedAudioOffsetMs = null;
                  }
                }
              }
            } else if (typeof enc.endedAudioAnchor.offsetSec === "number") {
              const startSeg = segmentIndex !== null ? segmentByIndex.get(segmentIndex) : undefined;
              const startMax = startSeg ? maxDurationForSegment(startSeg) : null;
              if (!startSeg || endedAudioOffsetMs < 0 || (startMax !== null && endedAudioOffsetMs > startMax)) {
                addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束音频偏移 ${endedAudioOffsetMs}ms 超出范围`);
                endedAudioOffsetMs = null;
              }
            }
            if (endedAudioOffsetMs !== null && audioOffsetMs !== null && endedAudioOffsetMs < audioOffsetMs) {
              addConflict("audio_anchor_out_of_bounds", enc.id, `巡堂记录 ${enc.id} 的结束音频偏移早于开始偏移`);
              endedAudioOffsetMs = null;
            }
          }

          const local = sid ? localStudentById.get(sid) : undefined;
          const data = {
            sourceRevision: revision, deletedAt: enc.deletedAt ?? null, endedAt: enc.endedAt ?? null,
            recordingId: targetRecordingId ?? old?.recordingId ?? null,
            audioOffsetMs,
            endedAudioOffsetMs,
            segmentIndex,
            segmentOffsetMs,
            knowledgePointName: enc.knowledgePointNameSnapshot?.trim() || null,
          };
          await tx.stepElementEncounter.upsert({ where, update: data, create: {
            ...key, ...data, studentId, occurredAt, assignmentId: enc.assignmentId ?? resolvedAssignment?.assignmentId ?? null,
            studentNumber: local?.studentNumber, studentName: local?.name, stepSessionId: entry.sessionId, transferId,
            elementNumber: resolvedAssignment?.atomicNumber ?? enc.elementNumber ?? 0,
            elementSymbol: resolvedAssignment?.symbol ?? enc.elementSymbol ?? "?", elementName: enc.elementName ?? "",
            action: enc.action ?? "marked", cardUid: enc.cardUid ?? resolvedAssignment?.cardId,
          } });
          if (!enc.deletedAt) encountersIngested++;
        }
      });
    }

    const warning = conflicts.length > 0
      ? Array.from(new Set(conflicts.map((c) => c.message))).join("；")
      : undefined;
    results.push({
      stepSessionId: entry.sessionId,
      stSessionId,
      title: entry.title,
      transferStatus,
      recordingId,
      audioSegmentsIngested,
      encountersIngested,
      conflicts,
      ...(warning ? { warning } : {}),
    });
  }

  return { date: manifest.date, bundleSha256, sessionCount: results.length, sessions: results };
}

export async function pullAndIngestAndroidUsb(
  options: { date?: string; targetSessionId?: string } = {},
  db: PrismaClient = defaultPrisma,
) {
  const status = getAndroidUsbStatus();
  if (!status.adbAvailable) throw new ServiceError("本机未找到 adb 工具，请先安装 Android SDK Platform-Tools", 503);
  if (!status.connected) throw new ServiceError("未检测到已连接的 Android STEP 设备，请连接 USB 并开启调试", 409);
  const targetDate = options.date || status.outboxDates[0];
  if (!targetDate) throw new ServiceError("手机 USB 导出口暂无可拉取的课次包，请先在 STEP 点「打包本日数据」", 404);

  const adb = findAdbBinary()!;
  const localRoot = path.resolve(process.cwd(), "data", "step-usb-inbox");
  fs.mkdirSync(localRoot, { recursive: true });
  const localDayDir = path.join(localRoot, targetDate);
  if (fs.existsSync(localDayDir)) fs.rmSync(localDayDir, { recursive: true, force: true });

  runAdb(adb, ["pull", `${ANDROID_BRIDGE_ROOT}/outbox/${targetDate}`, localRoot], 120_000);
  const ingested = await ingestStepUsbBundleDir({ bundleDir: localDayDir, targetSessionId: options.targetSessionId }, db);
  return { device: status.devices[0], pulledDir: localDayDir, ...ingested };
}

export async function pushPresetToAndroidUsb(
  sessionId: string,
  db: PrismaClient = defaultPrisma,
) {
  const status = getAndroidUsbStatus();
  if (!status.adbAvailable) throw new ServiceError("本机未找到 adb 工具", 503);
  if (!status.connected) throw new ServiceError("未检测到已连接的 Android STEP 设备", 409);
  const queued = await queueStepClassroomPreset(sessionId, db);
  const transferRow = await db.stepBridgeTransfer.findUnique({
    where: { id: queued.transfer.id },
    select: { id: true, presetSnapshot: true, transferId: true, revision: true },
  });
  if (!transferRow?.presetSnapshot) throw new ServiceError("无法读取已生成的课次预设快照", 500);

  const tmpDir = path.resolve(process.cwd(), "data", "step-usb-outbox");
  fs.mkdirSync(tmpDir, { recursive: true });
  const fileName = `preset-${transferRow.transferId.slice(0, 8)}-r${transferRow.revision}.json`;
  const localFile = path.join(tmpDir, fileName);
  fs.writeFileSync(localFile, transferRow.presetSnapshot, "utf8");

  const adb = findAdbBinary()!;
  runAdb(adb, ["shell", "mkdir", "-p", `${ANDROID_BRIDGE_ROOT}/inbox`], 10_000);
  runAdb(adb, ["push", localFile, `${ANDROID_BRIDGE_ROOT}/inbox/${fileName}`], 30_000);

  await db.stepBridgeTransfer.update({
    where: { id: transferRow.id },
    data: { channel: "android_usb", status: "sent", resultCode: "pushed_via_usb" },
  });
  return { device: status.devices[0], transferId: transferRow.transferId, revision: transferRow.revision, fileName };
}
