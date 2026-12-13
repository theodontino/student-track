import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getAssetContent } from "@/app/api/question-assets/[id]/content/route";
import { GET as getQuestionById } from "@/app/api/questions/[id]/route";
import { POST as postCapture } from "@/app/api/questions/capture/route";
import { GET as getMaterials, POST as postMaterials } from "@/app/api/questions/materials/route";
import { GET as getMatrix } from "@/app/api/questions/matrix/route";
import { GET as getQuestions } from "@/app/api/questions/route";
import { GET as getSelectionById } from "@/app/api/questions/selections/[id]/route";
import { POST as postSelections } from "@/app/api/questions/selections/route";
import {
  DELETE as deleteShortlist,
  GET as getShortlist,
  POST as postShortlist,
} from "@/app/api/questions/shortlist/route";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

let runtimeRoot = "";

async function makePng(r: number): Promise<Buffer> {
  return sharp({
    create: { width: 40, height: 40, channels: 3, background: { r, g: 140, b: 190 } },
  }).png().toBuffer();
}

beforeEach(async () => {
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-qapi-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true });
});

describe("question bank agent ops & HTTP routes smoke", () => {
  it("runs agent 13 ops and HTTP routes without FeedbackPlan or leaking relativeLocator", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `test-C-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: `TEST-C-${suffix}`, name: "测试C班" },
    });
    const session1 = await prisma.classSession.create({
      data: { code: `20990201${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-02-01", classId: klass.id },
    });
    const session2 = await prisma.classSession.create({
      data: { code: `20990208${suffix.slice(0, 4)}02`, semesterId: sem.id, semesterNumber: 2, lessonNumber: 2, date: "2099-02-08", classId: klass.id },
    });
    const s1 = await prisma.student.create({ data: { name: "张三", studentId: `test-s1-${suffix}`, gender: "男" } });
    const s2 = await prisma.student.create({ data: { name: "李四", studentId: `test-s2-${suffix}`, gender: "女" } });
    await prisma.studentClassEnrollment.createMany({
      data: [
        { studentId: s1.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
        { studentId: s2.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
      ],
    });

    const png = await makePng(88);
    const base64 = png.toString("base64");

    await expect(runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `test-img-${suffix}`,
      mimeType: "image/png",
      contentBase64: "placeholder",
    }))).rejects.toMatchObject({ status: 400 });

    const ingestRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `test-paper-${suffix}`,
      mimeType: "image/png",
      contentBase64: base64,
    }));
    const materialId = (ingestRes.resource as { material: { id: string } }).material.id;

    const draftCapture = await runAgentOperation(AgentOperationSchema.parse({
      operation: "capture_question",
      materialId,
      questionNo: "3",
      forceManualRegion: true,
    }));
    expect(draftCapture.state).toBe("needs_attention");
    const draftId = (draftCapture.resource as { draftId: string }).draftId;

    const confirmed = await runAgentOperation(AgentOperationSchema.parse({
      operation: "confirm_capture_region",
      draftId,
      regions: [{ page: 1, x: 0, y: 0, w: 30, h: 30 }],
      overrides: { stemText: "氯气通入品红溶液为何褪色？", answerText: "HClO强氧化漂白" },
    }));
    const questionId = (confirmed.resource as { question: { id: string } }).question.id;

    const recordRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "record_question_responses",
      items: [
        {
          idempotencyKey: `k1-${suffix}`,
          questionId,
          studentId: s1.id,
          classId: klass.id,
          sessionId: session1.id,
          occurredAt: "2099-02-01",
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "correct",
          initialAnswerText: "次氯酸氧化漂白",
        },
        {
          idempotencyKey: `k2-${suffix}`,
          questionId,
          studentId: s2.id,
          classId: klass.id,
          sessionId: session1.id,
          occurredAt: "2099-02-01",
          submissionStatus: "submitted",
          assistLevel: "prompted",
          outcome: "correct",
          initialAnswerText: "漂白性",
          prompts: [{ step: 1, promptText: "区分物理吸附和氧化漂白" }],
          revisedAnswerText: "HClO强氧化漂白",
        },
      ],
    }));
    expect(recordRes.state).toBe("completed");

    await runAgentOperation(AgentOperationSchema.parse({
      operation: "revise_question_version",
      expectedVersionId: (confirmed.resource as { version: { id: string } }).version.id,
      questionId,
      changeKind: "ocr_correction",
      stemText: "将 Cl2 通入品红溶液后褪色，加热后是否恢复？",
      analysisText: "HClO 不可逆氧化漂白",
    }));

    const detailRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_detail",
      questionId,
    }));
    const detailJson = JSON.stringify(detailRes);
    expect(detailJson).not.toContain("relativeLocator");
    expect(detailJson).toContain('"isOutdated":true');

    const assetId = (detailRes.resource as { assetIds: string[] }).assetIds[0]!;
    const assetResp = await getAssetContent(
      new NextRequest(`http://127.0.0.1:3000/api/question-assets/${assetId}/content`),
      { params: Promise.resolve({ id: assetId }) },
    );
    expect(assetResp.status).toBe(200);
    expect(assetResp.headers.get("content-type")).toBe("image/png");
    expect(assetResp.headers.get("cache-control")).toBe("private, max-age=3600");

    const missingAssetResp = await getAssetContent(
      new NextRequest("http://127.0.0.1:3000/api/question-assets/missing-id/content"),
      { params: Promise.resolve({ id: "missing-id" }) },
    );
    expect(missingAssetResp.status).toBe(404);

    const matrixResp = await getMatrix(
      new NextRequest(`http://127.0.0.1:3000/api/questions/matrix?classIds=${klass.id}&questionIds=${questionId}`),
    );
    expect(matrixResp.status).toBe(200);
    const matrixBody = await matrixResp.json();
    expect(matrixBody.summary.independentCorrectRateBySubmitted.display).toBe("1/2");
    expect(matrixBody.summary.classificationCounts.prompted_correct).toBe(1);

    const selResp = await postSelections(new NextRequest("http://127.0.0.1:3000/api/questions/selections", {
      method: "POST",
      body: JSON.stringify({ filters: { classIds: [klass.id], questionIds: [questionId] }, denominatorMode: "submitted" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(selResp.status).toBe(201);
    const selBody = await selResp.json();
    expect(selBody.selectionId).toMatch(/^sel_/);

    const resolvedSel = await getSelectionById(
      new NextRequest(`http://127.0.0.1:3000/api/questions/selections/${selBody.selectionId}`),
      { params: Promise.resolve({ id: selBody.selectionId }) },
    );
    expect(resolvedSel.status).toBe(200);

    const postSl = await postShortlist(new NextRequest("http://127.0.0.1:3000/api/questions/shortlist", {
      method: "POST",
      body: JSON.stringify({ targetSessionId: session2.id, questionId, selectionSourceRef: selBody.selectionId }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(postSl.status).toBe(201);

    const getSl = await getShortlist(new NextRequest(`http://127.0.0.1:3000/api/questions/shortlist?targetSessionId=${session2.id}`));
    expect((await getSl.json()).items).toHaveLength(1);

    const delSl = await deleteShortlist(new NextRequest(`http://127.0.0.1:3000/api/questions/shortlist?targetSessionId=${session2.id}&questionId=${questionId}`, { method: "DELETE" }));
    expect(delSl.status).toBe(200);

    const matList = await getMaterials(new NextRequest("http://127.0.0.1:3000/api/questions/materials"));
    expect((await matList.json()).items.length).toBeGreaterThanOrEqual(1);
    const qList = await getQuestions(new NextRequest(`http://127.0.0.1:3000/api/questions?questionId=${questionId}`));
    expect((await qList.json()).total).toBe(1);
    const qDetail = await getQuestionById(new NextRequest(`http://127.0.0.1:3000/api/questions/${questionId}`), { params: Promise.resolve({ id: questionId }) });
    expect(qDetail.status).toBe(200);

    // Verify POST /api/questions/materials and POST /api/questions/capture JSON endpoints
    const png2 = await makePng(99);
    const postMat = await postMaterials(new NextRequest("http://127.0.0.1:3000/api/questions/materials", {
      method: "POST",
      body: JSON.stringify({ title: `test-http-${suffix}`, mimeType: "image/png", contentBase64: png2.toString("base64") }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(postMat.status).toBe(201);
    const mat2Id = (await postMat.json()).material.id;
    const cap2 = await postCapture(new NextRequest("http://127.0.0.1:3000/api/questions/capture", {
      method: "POST",
      body: JSON.stringify({ materialId: mat2Id, questionNo: "1", region: { page: 1, x: 0, y: 0, w: 20, h: 20 }, stemOverride: "合成实验题干" }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(cap2.status).toBe(201);
  });
});
