import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  parseAssessmentPdf: vi.fn(),
  assertSessionAvailable: vi.fn(),
  sessionFindUnique: vi.fn(),
  studentFindMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    classSession: { findUnique: mocks.sessionFindUnique },
    student: { findMany: mocks.studentFindMany },
  },
}));
vi.mock("@/services/assessment-pdf-service", () => ({
  parseAssessmentPdf: mocks.parseAssessmentPdf,
}));
vi.mock("@/services/academic-scope-recycle-service", () => ({
  assertSessionAvailable: mocks.assertSessionAvailable,
}));

import { POST } from "@/app/api/feedback/assessment-pdf/route";
import { ApiError } from "@/lib/api-errors";

function request(fileName = "04示例报告（张三）.pdf") {
  const formData = new FormData();
  formData.set("sessionCode", "TEST-SESSION");
  formData.set("file", new File(["%PDF synthetic"], fileName, { type: "application/pdf" }));
  return new NextRequest("http://127.0.0.1:3000/api/feedback/assessment-pdf", {
    method: "POST",
    body: formData,
  });
}

const evidence = {
  reportTitle: "04示例基础",
  reportDate: "2099-07-13",
  totalQuestions: 5,
  correctRate: 80,
  cohortAverageRate: 72.2,
  knowledgePoints: [],
  wrongItems: [],
  similarPracticeCount: 1,
};

describe("/api/feedback/assessment-pdf", () => {
  beforeEach(() => {
    mocks.sessionFindUnique.mockReset().mockResolvedValue({ id: "session-1", classId: "class-1", semesterId: "semester-1" });
    mocks.assertSessionAvailable.mockReset().mockResolvedValue({ id: "session-1" });
    mocks.studentFindMany.mockReset().mockResolvedValue([
      { id: "student-1", name: "张三", studentId: "TEST-STUDENT-1" },
      { id: "student-2", name: "李四", studentId: "TEST-STUDENT-2" },
    ]);
    mocks.parseAssessmentPdf.mockReset().mockResolvedValue({
      reportStudentName: "张三",
      reportStudentId: "TEST-STUDENT-1",
      evidence,
    });
  });

  it("matches a parsed report to the selected session roster", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      matchStatus: "matched",
      matchedStudentId: "student-1",
      evidence: {
        correctRate: 80,
        sessionCode: "TEST-SESSION",
        studentId: "student-1",
      },
    });
    expect(mocks.parseAssessmentPdf).toHaveBeenCalledOnce();
    expect(mocks.assertSessionAvailable).toHaveBeenCalledWith("session-1");
  });

  it("blocks PDF parsing for a session in the recycle bin", async () => {
    mocks.assertSessionAvailable.mockRejectedValue(
      new ApiError("课次所属范围位于回收站，当前不可用", 409, "scope_in_recycle_bin", false),
    );
    const response = await POST(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "scope_in_recycle_bin", retryable: false });
    expect(mocks.parseAssessmentPdf).not.toHaveBeenCalled();
  });

  it("rejects checkpoint sessions before parsing the PDF", async () => {
    mocks.sessionFindUnique.mockResolvedValue({ id: "session-1", classId: "class-1", semesterId: "semester-1", type: "CHECKPOINT" });

    const response = await POST(request());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "invalid_request", retryable: false });
    expect(mocks.parseAssessmentPdf).not.toHaveBeenCalled();
    expect(mocks.studentFindMany).not.toHaveBeenCalled();
  });

  it("returns a reviewable result when no student can be matched", async () => {
    mocks.parseAssessmentPdf.mockResolvedValue({
      reportStudentName: "王五",
      reportStudentId: "TEST-UNKNOWN",
      evidence,
    });
    const response = await POST(request("unknown.pdf"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      matchStatus: "needs_match",
      matchedStudentId: "",
      warning: expect.stringContaining("手动选择"),
    });
  });

  it("blocks conflicting name and student number matches", async () => {
    mocks.parseAssessmentPdf.mockResolvedValue({
      reportStudentName: "张三",
      reportStudentId: "TEST-STUDENT-2",
      evidence,
    });
    const response = await POST(request());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("对应不同学生"),
    });
  });

  it("returns built-in PDF parser errors as invalid input", async () => {
    mocks.parseAssessmentPdf.mockRejectedValue(
      new Error("PDF 已加密，当前不支持密码保护的文件"),
    );

    const response = await POST(request("encrypted.pdf"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "PDF 已加密，当前不支持密码保护的文件",
    });
  });
});
