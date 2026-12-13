import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { randomInt } from "node:crypto";
import { previewSettlement, reverseReviewedEntry, settleReviewedPeriod } from "../src/services/reward-settlement-service";
import { ApiError } from "../src/lib/api-errors";
import { prisma } from "../src/lib/prisma";

async function main() {
  const [classId, period, ruleVersion, reverseId] = process.argv.slice(2);
  if (!process.stdin.isTTY || !process.stdout.isTTY || !classId || !period || !ruleVersion) {
    throw new Error("请在本机终端运行 npm run rewards:review -- 班级ID YYYY-MM 规则版本 [冲正条目ID]");
  }
  const scope = { classId, period, ruleVersion };
  const preview = await previewSettlement(scope);
  console.log("班级", classId, "月份", period, "规则", preview.rule);
  console.table(preview.entries.map(row => "description" in row
    ? { 学生: row.studentName, 日期: row.date, 课堂事件: row.description, 分值: row.points }
    : { 条目: row.id, 学生编号: row.studentId, 来源: row.sourceEventId, 分值: row.points, 冲正对象: row.reversalOf }));
  if (!preview.entries.length || (preview.frozen && !reverseId)) return;
  if (reverseId && (!preview.frozen || !preview.entries.some(e => e.id === reverseId && !e.reversalOf))) {
    throw new Error("冲正条目不属于已冻结周期");
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const challenge = String(randomInt(100000, 1000000));
    const action = reverseId ? "冲正 " + reverseId : "冻结本月全部积分";
    if (await prompt.question(`确认${action}请输入 ${challenge}，直接回车取消  `) !== challenge) return;
    if (preview.frozen && reverseId) await reverseReviewedEntry(reverseId, preview.id);
    else await settleReviewedPeriod(scope, preview.previewHash);
    console.log("已入账");
  } finally { prompt.close(); }
}

main().catch(error => {
  console.error(error instanceof ApiError || error?.constructor === Error ? error.message : "请检查参数、规则和当前结算状态");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
