import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as XLSX from "xlsx";
import { prisma } from "@/lib/prisma";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import {
  getCheckpointAssessments,
  saveCheckpointAssessments,
} from "@/services/checkpoint-assessment-service";
import { submitQuickScores } from "@/services/quick-score-service";
import { GET } from "@/app/api/sessions/[id]/assessments/route";
import { transferStudentEnrollment } from "@/services/student-enrollment-service";
import { clearSessionFacts } from "@/services/session-facts-service";
import { createDatabaseBackup, verifyDatabaseBackup } from "@/services/database-backup-service";

vi.mock("@/services/database-backup-service", () => ({
  createDatabaseBackup: vi.fn(async () => ({ backupPath: "/tmp/synthetic-checkpoint-backup.db", manifest: { createdAt: "2099-07-01T00:00:00Z" } })),
  verifyDatabaseBackup: vi.fn(async () => ({})),
}));

const marker = "test-checkpoint-assessment";
const semesterId = `${marker}-semester`;
const classId = `${marker}-class`;
const targetClassId = `${marker}-target-class`;
const checkpointId = `${marker}-checkpoint`;
const regularId = `${marker}-regular`;
const studentIds = [`${marker}-student-1`, `${marker}-student-2`, `${marker}-student-3`];

beforeAll(async () => {
  await prisma.semester.create({
    data: { id: semesterId, name: "合成检查点学期", startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  await prisma.class.create({ data: { id: classId, semesterId, code: "TEST-CHECKPOINT", name: "合成检查点班" } });
  await prisma.class.create({ data: { id: targetClassId, semesterId, code: "TEST-CHECKPOINT-TARGET", name: "合成转入班" } });
  await prisma.student.createMany({
    data: [
      { id: studentIds[0], studentId: "TEST-CP-001", name: "张三", gender: "未知" },
      { id: studentIds[1], studentId: "TEST-CP-002", name: "李四", gender: "未知" },
      { id: studentIds[2], studentId: "TEST-CP-003", name: "王五", gender: "未知" },
    ],
  });
  await prisma.studentClassEnrollment.createMany({
    data: studentIds.map((studentId) => ({ studentId, semesterId, classId })),
  });
  await prisma.classSession.create({
    data: {
      id: checkpointId,
      code: "2099070101",
      semesterId,
      semesterNumber: 1,
      type: "CHECKPOINT",
      date: "2099-07-01",
      classId,
      disabledMetrics: '["B","C","D"]',
      metricDescriptors: JSON.stringify({ A: "合成检查点" }),
    },
  });
  await prisma.classSession.create({
    data: {
      id: regularId,
      code: "2099070201",
      semesterId,
      semesterNumber: 2,
      date: "2099-07-02",
      classId,
    },
  });
  // A legacy classroom-only score has no raw assessment facts. It must stay
  // A-only and must not be reverse-engineered into raw/max values.
  await prisma.sessionMetric.create({
    data: {
      id: `${marker}-legacy-metric`,
      studentId: studentIds[2],
      sessionId: checkpointId,
      date: "2099-07-01",
      scoreA: 4,
      operator: "teacher",
    },
  });
});

afterAll(async () => {
  await prisma.sessionMetricHistory.deleteMany({ where: { studentId: { in: studentIds } } });
  await prisma.teachingSummaryCache.deleteMany({ where: { scopeKey: { contains: marker } } });
  await prisma.classSession.deleteMany({ where: { id: { in: [checkpointId, regularId] } } });
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
  await prisma.class.deleteMany({ where: { id: { in: [classId, targetClassId] } } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("checkpoint assessment service", () => {
  it("reads checkpoint roster, preserves A-only rows, and exports current/history sheets", async () => {
    const result = await getCheckpointAssessments(checkpointId);
    expect(result.session).toMatchObject({
      id: checkpointId,
      type: "CHECKPOINT",
      disabledMetrics: ["B", "C", "D"],
      metricDescriptors: { A: "合成检查点" },
    });
    expect(result.roster).toHaveLength(3);
    expect(result.roster.find((row) => row.id === studentIds[2])).toMatchObject({
      rawScore: null,
      maxScore: null,
      assessmentStatus: null,
      scoreA: 4,
      editable: true,
    });

    const response = await GET(
      new NextRequest(`http://127.0.0.1/api/sessions/${checkpointId}/assessments?format=xlsx`),
      { params: Promise.resolve({ id: checkpointId }) },
    );
    expect(response.status).toBe(200);
    const workbook = XLSX.read(await response.arrayBuffer(), { type: "array" });
    expect(workbook.SheetNames).toEqual(["检查点成绩", "成绩历史"]);
    expect(XLSX.utils.sheet_to_json(workbook.Sheets["检查点成绩"])).toHaveLength(3);
  });

  it("saves raw scores atomically, derives A, archives changes, and clears summary cache", async () => {
    const first = await saveCheckpointAssessments(checkpointId, [
      { studentId: studentIds[0], assessmentStatus: "RECORDED", rawScore: 0, maxScore: 100 },
      { studentId: studentIds[1], assessmentStatus: "ABSENT" },
    ]);
    expect(first).toMatchObject({ success: true, updated: 2, unchanged: 0 });
    let current = await getCheckpointAssessments(checkpointId);
    expect(current.roster.find((row) => row.id === studentIds[0])).toMatchObject({
      rawScore: 0,
      maxScore: 100,
      assessmentStatus: "RECORDED",
      scoreA: 0,
    });
    expect(current.roster.find((row) => row.id === studentIds[1])).toMatchObject({
      rawScore: null,
      maxScore: null,
      assessmentStatus: "ABSENT",
      scoreA: null,
    });
    const exportResponse = await GET(
      new NextRequest(`http://127.0.0.1/api/sessions/${checkpointId}/assessments?format=xlsx`),
      { params: Promise.resolve({ id: checkpointId }) },
    );
    expect(exportResponse.headers.get("Cache-Control")).toBe("no-store");
    const exportWorkbook = XLSX.read(await exportResponse.arrayBuffer(), { type: "array" });
    const exportRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(exportWorkbook.Sheets["检查点成绩"]);
    const recordedExport = exportRows.find((row) => row["学生ID"] === "TEST-CP-001");
    const absentExport = exportRows.find((row) => row["学生ID"] === "TEST-CP-002");
    const legacyExport = exportRows.find((row) => row["学生ID"] === "TEST-CP-003");
    expect(recordedExport).toMatchObject({ "原始得分": 0, "满分": 100, "A（换算）": 0, "测评状态（显示）": "已录入" });
    expect(absentExport?.["原始得分"] ?? "").toBe("");
    expect(absentExport?.["A（换算）"] ?? "").toBe("");
    expect(absentExport?.["测评状态（显示）"]).toBe("缺考");
    expect(legacyExport).toMatchObject({ "A（换算）": 4, "保存的A原值": 4, "测评状态（显示）": "仅有A评价" });

    await prisma.teachingSummaryCache.createMany({
      data: [
        { scopeType: "session", scopeKey: `session:2099070101`, includeCommunications: false, sourceFingerprint: marker, resultJson: "{}", promptVersion: "test", modelName: "test" },
        { scopeType: "date", scopeKey: `date:${semesterId}:2099-07-01`, includeCommunications: false, sourceFingerprint: `${marker}-date`, resultJson: "{}", promptVersion: "test", modelName: "test" },
      ],
    });
    const second = await saveCheckpointAssessments(checkpointId, [
      { studentId: studentIds[0], assessmentStatus: "RECORDED", rawScore: 80, maxScore: 100 },
    ]);
    expect(second.updated).toBe(1);
    expect(await prisma.teachingSummaryCache.count({ where: { sourceFingerprint: { startsWith: marker } } })).toBe(0);
    const history = await prisma.sessionMetricHistory.findMany({ where: { studentId: studentIds[0], sessionId: checkpointId } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ rawScore: 0, maxScore: 100, scoreA: 0, assessmentStatus: "RECORDED", changeType: "update" });
    expect(history[0].sessionConfigSnapshot).toContain("CHECKPOINT");

    await saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[0], assessmentStatus: "NOT_COLLECTED" }]);
    current = await getCheckpointAssessments(checkpointId);
    expect(current.roster.find((row) => row.id === studentIds[0])).toMatchObject({ rawScore: null, maxScore: null, scoreA: null, assessmentStatus: "NOT_COLLECTED" });
    expect(current.roster.find((row) => row.id === studentIds[0])?.history).toHaveLength(2);
  });

  it("rejects invalid or non-rostered rows without partial writes and protects derived A", async () => {
    await expect(saveCheckpointAssessments(checkpointId, [
      { studentId: studentIds[1], assessmentStatus: "RECORDED", rawScore: 50, maxScore: 0 },
    ])).rejects.toThrow("满分必须大于 0");
    await expect(saveCheckpointAssessments(checkpointId, [
      { studentId: studentIds[1], assessmentStatus: "RECORDED", rawScore: 50, maxScore: 100 },
      { studentId: `${marker}-not-rostered`, assessmentStatus: "RECORDED", rawScore: 50, maxScore: 100 },
    ])).rejects.toThrow("ACTIVE 花名册");
    expect((await getCheckpointAssessments(checkpointId)).roster.find((row) => row.id === studentIds[1])).toMatchObject({ assessmentStatus: "ABSENT", scoreA: null });

    await expect(saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[1], assessmentStatus: "RECORDED", rawScore: 40, maxScore: 100, scoreA: 2 }])).rejects.toThrow("不能直接修改");
    await expect(submitQuickScores({ sessionCode: "2099070101", scores: [{ studentId: studentIds[0], scoreA: 3 }] })).rejects.toThrow("原始得分");
    await expect(submitQuickScores({ sessionCode: "2099070101", scores: [{ studentId: studentIds[2], scoreA: 3 }] })).resolves.toMatchObject({ success: true });
    expect(await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: studentIds[2], sessionId: checkpointId } } })).toMatchObject({ scoreA: 3, rawScore: null, maxScore: null, assessmentStatus: null });
    const oldMetric = await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: studentIds[2], sessionId: checkpointId } } });
    await archiveMetricBeforeUpdate(oldMetric.id, "clear");
    await prisma.sessionMetric.delete({ where: { id: oldMetric.id } });
    await saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[2], assessmentStatus: "RECORDED", rawScore: 60, maxScore: 100 }]);
    expect((await getCheckpointAssessments(checkpointId)).roster.find((row) => row.id === studentIds[2])?.history).toHaveLength(2);
    await expect(saveCheckpointAssessments(regularId, [{ studentId: studentIds[0], assessmentStatus: "RECORDED", rawScore: 40, maxScore: 100 }])).rejects.toThrow("只有 CHECKPOINT");

    await prisma.classSession.update({ where: { id: checkpointId }, data: { disabledMetrics: '["A"]' } });
    await expect(saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[1], assessmentStatus: "ABSENT" }])).rejects.toThrow("禁用 A");
    expect((await getCheckpointAssessments(checkpointId)).roster).toHaveLength(3);
    const disabledExportResponse = await GET(
      new NextRequest(`http://127.0.0.1/api/sessions/${checkpointId}/assessments?format=xlsx`),
      { params: Promise.resolve({ id: checkpointId }) },
    );
    const disabledWorkbook = XLSX.read(await disabledExportResponse.arrayBuffer(), { type: "array" });
    const disabledCurrent = XLSX.utils.sheet_to_json<Record<string, unknown>>(disabledWorkbook.Sheets["检查点成绩"]);
    const disabledHistory = XLSX.utils.sheet_to_json<Record<string, unknown>>(disabledWorkbook.Sheets["成绩历史"]);
    expect(disabledCurrent.find((row) => row["学生ID"] === "TEST-CP-003")).toMatchObject({ "A（换算）": "N/A", "保存的A原值": 3 });
    expect(disabledHistory.find((row) => row["学生ID"] === "TEST-CP-003" && row["保存的A原值"] === 4)).toMatchObject({ "A（换算）": 4, "保存的A原值": 4 });
    await prisma.classSession.update({ where: { id: checkpointId }, data: { disabledMetrics: "[]" } });
  });

  it("keeps a transferred student's checkpoint and export in the original class as read-only history", async () => {
    await saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[0], assessmentStatus: "RECORDED", rawScore: 83, maxScore: 120 }]);
    await transferStudentEnrollment(prisma, { studentId: studentIds[0], semesterId, classId: targetClassId });
    const historical = (await getCheckpointAssessments(checkpointId)).roster.find((row) => row.id === studentIds[0]);
    expect(historical).toMatchObject({ classId, classCode: "TEST-CHECKPOINT", className: "合成检查点班", editable: false, rawScore: 83, maxScore: 120, scoreA: 3.5 });
    await expect(saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[0], assessmentStatus: "ABSENT" }])).rejects.toThrow("ACTIVE 花名册");
    const response = await GET(new NextRequest(`http://127.0.0.1/api/sessions/${checkpointId}/assessments?format=xlsx`), { params: Promise.resolve({ id: checkpointId }) });
    const workbook = XLSX.read(await response.arrayBuffer(), { type: "array" });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets["检查点成绩"]);
    expect(rows.find((row) => row["学生ID"] === "TEST-CP-001")).toMatchObject({ "班级ID": classId, "班级编码": "TEST-CHECKPOINT", "课次编码": "2099070101", "可编辑": "否", "原始得分": 83, "满分": 120 });
  });

  it("clears real checkpoint facts after the backup boundary and retains raw-score history when entered again", async () => {
    await saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[1], assessmentStatus: "RECORDED", rawScore: 83, maxScore: 120 }]);
    const oldMetric = await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: studentIds[1], sessionId: checkpointId } } });
    const result = await clearSessionFacts(checkpointId);
    expect(result.backup.verified).toBe(true);
    expect(createDatabaseBackup).toHaveBeenCalledWith({ prefix: "pre-session-facts-clear-2099070101" });
    expect(verifyDatabaseBackup).toHaveBeenCalledWith("/tmp/synthetic-checkpoint-backup.db");
    expect(await prisma.sessionMetric.count({ where: { sessionId: checkpointId } })).toBe(0);
    const clearedRoster = (await getCheckpointAssessments(checkpointId)).roster;
    expect(clearedRoster.find((row) => row.id === studentIds[1])).toMatchObject({ rawScore: null, maxScore: null, scoreA: null, assessmentStatus: null });
    // The moved student's history stays discoverable even with no current metric.
    expect(clearedRoster.find((row) => row.id === studentIds[0])).toMatchObject({ editable: false, classId });
    expect(clearedRoster.find((row) => row.id === studentIds[1])?.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ changeType: "clear", rawScore: 83, maxScore: 120, scoreA: 3.5, assessmentStatus: "RECORDED", sessionConfigSnapshot: expect.stringContaining("CHECKPOINT") }),
    ]));
    await saveCheckpointAssessments(checkpointId, [{ studentId: studentIds[1], assessmentStatus: "RECORDED", rawScore: 91, maxScore: 150 }]);
    const newMetric = await prisma.sessionMetric.findUniqueOrThrow({ where: { studentId_sessionId: { studentId: studentIds[1], sessionId: checkpointId } } });
    expect(newMetric.id).not.toBe(oldMetric.id);
    const rerecorded = (await getCheckpointAssessments(checkpointId)).roster.find((row) => row.id === studentIds[1]);
    expect(rerecorded).toMatchObject({ rawScore: 91, maxScore: 150, scoreA: 3 });
    expect(rerecorded?.history).toEqual(expect.arrayContaining([expect.objectContaining({ changeType: "clear", rawScore: 83, maxScore: 120 })]));
  });
});
