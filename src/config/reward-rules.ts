import { readFile } from "node:fs/promises";
import { z } from "zod";
import { resolveStudentTrackDataPath } from "@/lib/runtime-paths";
import { ApiError } from "@/lib/api-errors";

const factor = z.int().min(0).max(100000);
const rules = z.array(z.object({
  version: z.string().trim().min(1).max(80),
  basePoints: z.int().positive().max(100000),
  eventBps: factor,
  periodBps: factor,
}).strict()).min(1);

export async function loadRewardRule(version: string) {
  const path = resolveStudentTrackDataPath("reward-rules.json", "STUDENT_TRACK_REWARD_RULES");
  try {
    const all = rules.parse(JSON.parse(await readFile(path, "utf8")));
    const selected = all.filter(rule => rule.version === version);
    if (selected.length === 1) return selected[0]!;
  } catch {
    throw new ApiError("请先配置有效的本机奖励规则文件", 409, "conflict", false);
  }
  throw new ApiError("奖励规则版本不存在或重复", 409, "conflict", false);
}
