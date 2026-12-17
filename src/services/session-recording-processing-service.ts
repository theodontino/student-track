import { promises as fs } from "node:fs";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import {
  createDiarizeTask,
  readDiarizeTask,
  taskToView,
} from "@/lib/diarize-tasks";
import { runDiarizeTask } from "@/lib/diarize-runner";
import { analyzeClassroomTranscript } from "@/services/classroom-transcript-service";
import { ServiceError } from "@/services/service-error";
import { getSessionRecording } from "@/services/student-media-service";
import { readStudentMedia } from "@/services/student-media-storage";

type TaskLink = { segmentIndex: number; taskId: string };
type Segment = Awaited<ReturnType<typeof getSessionRecording>>["segments"][number];

function readTaskLinks(raw: string): TaskLink[] {
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is TaskLink => (
      Number.isInteger(item?.segmentIndex)
      && item.segmentIndex > 0
      && typeof item?.taskId === "string"
      && item.taskId.length > 0
    ));
  } catch {
    return [];
  }
}

async function existingTranscript(link: TaskLink | undefined) {
  if (!link) return null;
  try {
    const task = await readDiarizeTask(link.taskId);
    if (task.status !== "succeeded") return null;
    const view = await taskToView(task, true);
    return view.resultText?.trim() ? { taskId: task.id, text: view.resultText.trim() } : null;
  } catch {
    return null;
  }
}

async function transcribeWithConfiguredTool(segment: Segment) {
  const task = await createDiarizeTask({
    title: `课堂录音分片 ${segment.segmentIndex}`,
    engine: "local",
    inputFileName: `segment-${String(segment.segmentIndex).padStart(3, "0")}.m4a`,
  });
  await fs.writeFile(task.inputPath, await readStudentMedia(segment.relativeLocator), { mode: 0o600 });
  const finished = await runDiarizeTask(task, () => undefined);
  const view = await taskToView(finished, true);
  if (finished.status !== "succeeded" || !view.resultText?.trim()) {
    throw new ServiceError("录音转写未完成，原始录音已保留", 503);
  }
  return { taskId: task.id, text: view.resultText.trim() };
}

export async function processSessionRecording(
  recordingId: string,
  options: {
    transcribeOnly?: boolean;
    transcribe?: (segment: Segment, previousTaskId?: string) => Promise<{ taskId: string; text: string }>;
    analyze?: (sessionId: string, transcript: string, db: PrismaClient) => Promise<{ id: string; analysis: { state: string } }>;
  } = {},
  db: PrismaClient = prisma,
) {
  const recording = await getSessionRecording(recordingId, db);
  if (recording.status === "review_pending" || recording.status === "completed") return recording;
  if (options.transcribeOnly && recording.status === "transcribed") return recording;
  if (recording.receivedSegments !== recording.totalSegments || recording.status === "receiving") {
    throw new ServiceError("录音分片尚未收齐，不能开始处理", 409);
  }
  if (recording.status === "processing") {
    const staleBefore = Date.now() - 30 * 60 * 1000;
    if (recording.updatedAt.getTime() >= staleBefore) throw new ServiceError("录音正在处理中", 409);
  }
  const claimed = await db.sessionRecording.updateMany({
    where: { id: recording.id, updatedAt: recording.updatedAt, status: { in: ["ready", "failed", "processing", "transcribed"] } },
    data: { status: "processing", processingErrorCode: null },
  });
  if (!claimed.count) throw new ServiceError("录音处理状态已变化，请重新载入", 409);

  const taskLinks = new Map(readTaskLinks(recording.diarizeTaskIds).map((link) => [link.segmentIndex, link]));
  const transcriptParts: string[] = [];
  try {
    const cached = await db.recordingTranscript.findUnique({ where: { recordingId } });
    if (!cached) {
      for (const segment of recording.segments) {
        const previous = taskLinks.get(segment.segmentIndex);
        const reused = await existingTranscript(previous);
        const result = reused ?? await (options.transcribe ?? transcribeWithConfiguredTool)(segment, previous?.taskId);
        taskLinks.set(segment.segmentIndex, { segmentIndex: segment.segmentIndex, taskId: result.taskId });
        transcriptParts.push(`[录音分片 ${segment.segmentIndex}，课堂偏移 ${(segment.startedOffsetMs / 1000).toFixed(1)} 秒]\n${result.text}`);
        await db.sessionRecording.update({
          where: { id: recording.id },
          data: { diarizeTaskIds: JSON.stringify([...taskLinks.values()].sort((a, b) => a.segmentIndex - b.segmentIndex)) },
        });
      }
    }
    const transcript = cached?.transcript ?? transcriptParts.join("\n\n");
    if (!cached) await db.recordingTranscript.create({ data: { recordingId, transcript } });
    if (options.transcribeOnly) {
      await db.sessionRecording.update({ where: { id: recordingId }, data: { status: "transcribed" } });
      return getSessionRecording(recordingId, db);
    }
    const draft = await (options.analyze ?? ((sessionId, raw, client) => analyzeClassroomTranscript(sessionId, raw, client)))(
      recording.sessionId,
      transcript,
      db,
    );
    if (draft.analysis.state !== "ready") {
      await db.sessionRecording.update({
        where: { id: recording.id },
        data: { status: "transcribed", transcriptDraftId: draft.id, processingErrorCode: "transcript_analysis_failed" },
      });
      throw new ServiceError("逐字稿分析未完成，原始录音和转写文本已保留", 503);
    }
    await db.sessionRecording.update({
      where: { id: recording.id },
      data: { status: "review_pending", transcriptDraftId: draft.id, processingErrorCode: null },
    });
    return getSessionRecording(recording.id, db);
  } catch (error) {
    const current = await db.sessionRecording.findUnique({ where: { id: recording.id }, select: { status: true, transcription: { select: { recordingId: true } } } });
    if (current?.status === "processing") {
      await db.sessionRecording.update({
        where: { id: recording.id }, data: current.transcription ? { status: "transcribed", processingErrorCode: "transcript_analysis_failed" } : { status: "failed", processingErrorCode: "processing_failed" },
      });
    }
    throw error;
  }
}
