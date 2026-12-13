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
    let warning: string | undefined;

    if (fs.existsSync(resultPath)) {
      const parsedResult = JSON.parse(fs.readFileSync(resultPath, "utf8"));
      transferId = String(parsedResult.transferId ?? transferId);
      revision = Number(parsedResult.revision ?? 1);
      stSessionId = String(parsedResult.session?.id ?? stSessionId ?? "");
      const receipt = await receiveStepClassroomResult(parsedResult, db);
      transferStatus = receipt.status;
      await db.stepBridgeTransfer.updateMany({
        where: { direction: "from_step", transferId, revision },
        data: { channel: "android_usb", bundleSha256 },
      });
    } else if (!stSessionId && entry.classCode) {
      const matched = await db.classSession.findFirst({
        where: { date: manifest.date, class: { code: entry.classCode }, type: "REGULAR" },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (matched) stSessionId = matched.id;
      else warning = "课堂未绑定 ST 预置且当日同班号无课次，已跳过自动归属";
    }

    // 2. Ingest segmented audio into SessionRecording + SessionRecordingSegment
    let recordingId: string | null = null;
    let audioSegmentsIngested = 0;
    const audioManifestPath = path.join(sessionDir, "audio", "audio-manifest.json");
    if (stSessionId && fs.existsSync(audioManifestPath)) {
      const audioManifest = JSON.parse(fs.readFileSync(audioManifestPath, "utf8"));
      const segments: Array<{
        segmentIndex: number;
        fileName: string;
        startedAtUTC?: string;
        durationSec?: number;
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
          const bytes = fs.readFileSync(segFile);
          const actualSha = createHash("sha256").update(bytes).digest("hex");
          await receiveSessionRecordingSegment(
            {
              recordingId: rec.id,
              segment: {
                segmentIndex: Math.max(1, Number(seg.segmentIndex)),
                startedOffsetMs: Math.max(0, Math.round(Number(seg.monotonicOffsetSec ?? 0) * 1000)),
                durationMs: Math.max(1000, Math.round(Number(seg.durationSec ?? 1) * 1000)),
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
      const studentsArr: Array<{ id: string; name?: string; studentNumber?: string }> = Array.isArray(sessionObj.students)
        ? sessionObj.students
        : [];
      const localStudentById = new Map(studentsArr.map((s) => [s.id, s]));
      const assignmentsArr: Array<{
        assignmentId: string;
        cardId?: string;
        atomicNumber?: number;
        symbol?: string;
      }> = Array.isArray(sessionObj.elements?.assignments) ? sessionObj.elements.assignments : [];
      const assignmentById = new Map(assignmentsArr.map((a) => [a.assignmentId, a]));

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
        audioAnchor?: { monotonicTimeSec?: number; offsetSec?: number } | null;
        endedAudioAnchor?: { monotonicTimeSec?: number; offsetSec?: number } | null;
        audioOffsetSec?: number;
        deletedAt?: string | null;
      }> = Array.isArray(sessionObj.elements?.encounters) ? sessionObj.elements.encounters : [];

      const activeEncounters = encounters.filter((e) => !e.deletedAt);
      const studentNumbers = Array.from(
        new Set(
          activeEncounters
            .map((e) => {
              const sid = e.studentID ?? e.studentId;
              return sid ? localStudentById.get(sid)?.studentNumber : undefined;
            })
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const stStudents = studentNumbers.length
        ? await db.student.findMany({ where: { studentId: { in: studentNumbers } }, select: { id: true, studentId: true } })
        : [];
      const stStudentByNumber = new Map(stStudents.map((s) => [s.studentId, s.id]));

      const toAnchorMs = (anchor?: { monotonicTimeSec?: number; offsetSec?: number } | null, fallbackSec?: number) => {
        if (typeof anchor?.monotonicTimeSec === "number") return Math.round(anchor.monotonicTimeSec * 1000);
        if (typeof anchor?.offsetSec === "number") return Math.round(anchor.offsetSec * 1000);
        if (typeof fallbackSec === "number") return Math.round(fallbackSec * 1000);
        return null;
      };

      for (const enc of activeEncounters) {
        const sid = enc.studentID ?? enc.studentId;
        const localStu = sid ? localStudentById.get(sid) : undefined;
        const stStudentId = localStu?.studentNumber ? stStudentByNumber.get(localStu.studentNumber) ?? null : null;
        const assign = enc.assignmentId ? assignmentById.get(enc.assignmentId) : undefined;
        const startMs = toAnchorMs(enc.audioAnchor, enc.audioOffsetSec);
        const endMs = toAnchorMs(enc.endedAudioAnchor);
        const endedAt = typeof enc.endedAt === "string" && enc.endedAt.trim() ? enc.endedAt : null;
        const kpName = typeof enc.knowledgePointNameSnapshot === "string" && enc.knowledgePointNameSnapshot.trim()
          ? enc.knowledgePointNameSnapshot.trim()
          : null;

        await db.stepElementEncounter.upsert({
          where: { sessionId_encounterId: { sessionId: stSessionId, encounterId: enc.id } },
          update: {
            studentId: stStudentId,
            recordingId,
            endedAt,
            knowledgePointName: kpName,
            audioOffsetMs: startMs,
            endedAudioOffsetMs: endMs,
          },
          create: {
            sessionId: stSessionId,
            studentId: stStudentId,
            studentNumber: localStu?.studentNumber ?? null,
            studentName: localStu?.name ?? null,
            stepSessionId: entry.sessionId,
            transferId,
            encounterId: enc.id,
            elementNumber: Number(assign?.atomicNumber ?? enc.elementNumber ?? 0),
            elementSymbol: String(assign?.symbol ?? enc.elementSymbol ?? "?"),
            elementName: String(enc.elementName ?? ""),
            action: String(enc.action ?? "marked"),
            cardUid: enc.cardUid ?? assign?.cardId ?? null,
            occurredAt: String(enc.recordedAt ?? enc.occurredAt ?? entry.completedAt),
            endedAt,
            knowledgePointName: kpName,
            recordingId,
            audioOffsetMs: startMs,
            endedAudioOffsetMs: endMs,
          },
        });
        encountersIngested += 1;
      }
    }

    results.push({
      stepSessionId: entry.sessionId,
      stSessionId,
      title: entry.title,
      transferStatus,
      recordingId,
      audioSegmentsIngested,
      encountersIngested,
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
