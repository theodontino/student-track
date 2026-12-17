import { spawn } from "node:child_process";
import path from "node:path";
import {
  appendDiarizeLog,
  DiarizeTask,
  findDiarizeResult,
  taskToView,
  updateDiarizeTask,
} from "./diarize-tasks";
export type DiarizeEvent =
  | { type: "task"; task: Awaited<ReturnType<typeof taskToView>> }
  | { type: "log"; stream: "stdout" | "stderr"; content: string }
  | { type: "done"; task: Awaited<ReturnType<typeof taskToView>> }
  | { type: "error"; message: string; task?: Awaited<ReturnType<typeof taskToView>> };

type Emit = (event: DiarizeEvent) => void;

/** Runs a diarize task and emits NDJSON-friendly progress events. */
export async function runDiarizeTask(task: DiarizeTask, emit: Emit): Promise<DiarizeTask> {
  let currentTask = await updateDiarizeTask(task.id, {
    status: "running",
    startedAt: new Date().toISOString(),
    error: null,
  });
  emit({ type: "task", task: await taskToView(currentTask) });

  const runner = path.join(process.cwd(), "diarize.sh");
  const args = [currentTask.inputPath,currentTask.outputDir];
  const env = {NODE_ENV: process.env.NODE_ENV, HOME:process.env.HOME, PATH:process.env.PATH, TMPDIR:process.env.TMPDIR,LANG:"en_US.UTF-8"};

  return new Promise((resolve) => {
    const child = spawn(runner, args, {
      cwd: process.cwd(),
      env,
      shell: false,
    });

    child.stdout.on("data", (chunk: Buffer) => {
      const content = chunk.toString();
      appendDiarizeLog(currentTask, content);
      emit({ type: "log", stream: "stdout", content });
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const content = chunk.toString();
      appendDiarizeLog(currentTask, content);
      emit({ type: "log", stream: "stderr", content });
    });

    child.on("error", async (error) => {
      currentTask = await updateDiarizeTask(currentTask.id, {
        status: "failed",
        error: error.message,
        finishedAt: new Date().toISOString(),
      });
      emit({ type: "error", message: error.message, task: await taskToView(currentTask, true) });
      resolve(currentTask);
    });

    child.on("close", async (code) => {
      if (code === 0) {
        const result = await findDiarizeResult(currentTask);
        if (result.resultTextPath || result.resultJsonPath) {
          currentTask = await updateDiarizeTask(currentTask.id, {
            status: "succeeded",
            resultTextPath: result.resultTextPath,
            resultJsonPath: result.resultJsonPath,
            finishedAt: new Date().toISOString(),
          });
          emit({ type: "done", task: await taskToView(currentTask, true) });
          resolve(currentTask);
          return;
        }
        currentTask = await updateDiarizeTask(currentTask.id, {
          status: "failed",
          error: "转写脚本已结束，但未找到结果文件",
          finishedAt: new Date().toISOString(),
        });
        emit({ type: "error", message: currentTask.error || "未找到结果文件", task: await taskToView(currentTask, true) });
        resolve(currentTask);
        return;
      }

      currentTask = await updateDiarizeTask(currentTask.id, {
        status: "failed",
        error: code===69?"请检查 Apple 语音识别和简体中文语音资源":code===65?"未检测到语音":"Apple 本机转写失败，请检查系统版本、开发工具及音频格式",
        finishedAt: new Date().toISOString(),
      });
      emit({ type: "error", message: currentTask.error || "转写失败", task: await taskToView(currentTask, true) });
      resolve(currentTask);
    });
  });
}
