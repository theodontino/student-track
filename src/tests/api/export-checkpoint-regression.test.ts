import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { POST } from "@/app/api/export/route";
import { prisma } from "@/lib/prisma";
import { TEST_FIXTURE } from "../../../scripts/test-fixture-data";

const marker = "test-export-checkpoint-regression";
const regularSession = {
  id: `${marker}-regular-session`,
  code: `${marker}-regular-code`,
  date: "2026-07-19",
};
const checkpointSession = {
  id: `${marker}-checkpoint-session`,
  code: `${marker}-checkpoint-code`,
  date: "2026-07-20",
};
const metricIds = [`${marker}-regular-metric`, `${marker}-checkpoint-metric`];

beforeAll(async () => {
  await prisma.classSession.create({
    data: {
      ...regularSession,
      semesterId: TEST_FIXTURE.semester.id,
      classId: TEST_FIXTURE.class.id,
      semesterNumber: 90,
      lessonNumber: 90,
      disabledMetrics: '["C"]',
      metricDescriptors: JSON.stringify({ A: "合成课堂目标" }),
    },
  });
  await prisma.classSession.create({
    data: {
      ...checkpointSession,
      semesterId: TEST_FIXTURE.semester.id,
      classId: TEST_FIXTURE.class.id,
      semesterNumber: 91,
      type: "CHECKPOINT",
      disabledMetrics: '["B","C","D"]',
      metricDescriptors: JSON.stringify({ A: "合成检查点" }),
    },
  });
  await prisma.sessionMetric.createMany({
    data: [
      {
        id: metricIds[0],
        studentId: TEST_FIXTURE.students[0].id,
        sessionId: regularSession.id,
        date: regularSession.date,
        scoreA: 4.5,
        scoreB: null,
        scoreC: 3,
        scoreD: 2,
        operator: "teacher",
      },
      {
        id: metricIds[1],
        studentId: TEST_FIXTURE.students[0].id,
        sessionId: checkpointSession.id,
        date: checkpointSession.date,
        scoreA: 1,
        scoreB: null,
        scoreC: null,
        scoreD: null,
        rawScore: 20,
        maxScore: 100,
        assessmentStatus: "RECORDED",
        conversionRuleVersion: "raw-ratio-5.v1",
        operator: "teacher",
      },
    ],
  });
});

afterAll(async () => {
  await prisma.sessionMetric.deleteMany({ where: { id: { in: metricIds } } });
  await prisma.classSession.deleteMany({ where: { id: { in: [regularSession.id, checkpointSession.id] } } });
});

async function exportWorkbook(startDate = "2026-01-01") {
  const response = await POST(new NextRequest("http://localhost:3000/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ semesterId: TEST_FIXTURE.semester.id, startDate, endDate: "2026-12-31" }),
  }));
  expect(response.status).toBe(200);
  return XLSX.read(await response.arrayBuffer(), { type: "array" });
}

describe("/api/export checkpoint regression", () => {
  it("uses the latest regular metric for the classroom snapshot but keeps checkpoint history", async () => {
    const workbook = await exportWorkbook();
    const currentRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets["学生档案"]);
    const current = currentRows.find((row) => row["学号"] === TEST_FIXTURE.students[0].studentId);
    expect(current?.["当前状态"]).toBe("A:4.5 B:未录入 C:N/A D:2");

    const historyRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets["每日指标历史"]);
    expect(historyRows.find((row) => row["课次编码"] === checkpointSession.code)).toMatchObject({
      "课次类型": "CHECKPOINT（检查点证据）",
      "维度A (学习&测验)": 1,
      "维度B (精神&纪律)": "N/A",
      "维度C (课后任务)": "N/A",
      "维度D (考勤)": "N/A",
      "原始得分": 20,
      "满分": 100,
    });
    expect(historyRows.find((row) => row["课次编码"] === regularSession.code)).toMatchObject({
      "课次类型": "REGULAR",
      "维度A (学习&测验)": 4.5,
      "维度B (精神&纪律)": "未录入",
      "维度C (课后任务)": "N/A",
      "维度D (考勤)": 2,
    });
  });

  it("does not manufacture a classroom snapshot when the selected range contains only a checkpoint", async () => {
    const workbook = await exportWorkbook(checkpointSession.date);
    const currentRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets["学生档案"]);
    expect(currentRows.find((row) => row["学号"] === TEST_FIXTURE.students[0].studentId)?.["当前状态"]).toBe("无记录");
    const historyRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets["每日指标历史"]);
    expect(historyRows.find((row) => row["课次编码"] === checkpointSession.code)?.["原始得分"]).toBe(20);
  });
});
