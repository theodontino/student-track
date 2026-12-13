import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getMatrixRoute } from "@/app/api/questions/matrix/route";
import { PrismaClient } from "@/generated/prisma/client";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import {
  buildRound1ZhangSanAndLiSiResponses,
  buildSection5ResponseItems,
  buildSyntheticChemistryAssets,
  seedRound1QuestionWorkspace,
  seedSection5RegressionWorkspace,
} from "@/lib/question-bank/synthetic-chemistry-fixture";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { readQuestionAsset, storeQuestionAsset } from "@/services/question-asset-storage";

let runtimeRoot = "";
const cleanupState = {
  questionIds: [] as string[],
  materialIds: [] as string[],
  selectionIds: [] as string[],
  studentIds: [] as string[],
  semesterIds: [] as string[],
};

beforeEach(async () => {
  cleanupState.questionIds = [];
  cleanupState.materialIds = [];
  cleanupState.selectionIds = [];
  cleanupState.studentIds = [];
  cleanupState.semesterIds = [];
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-round1-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
  vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", path.join(runtimeRoot, "student-media"));
});

afterEach(async () => {
  try {
    if (cleanupState.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: cleanupState.questionIds } } });
      await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: cleanupState.questionIds } } });
      await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: cleanupState.questionIds } } });
      await prisma.question.deleteMany({ where: { id: { in: cleanupState.questionIds } } });
    }
    if (cleanupState.materialIds.length > 0) {
      await prisma.sourceMaterial.deleteMany({ where: { id: { in: cleanupState.materialIds } } });
    }
    if (cleanupState.selectionIds.length > 0) {
      await prisma.reportSelectionSnapshot.deleteMany({ where: { id: { in: cleanupState.selectionIds } } });
    }
    if (cleanupState.studentIds.length > 0) {
      await prisma.student.deleteMany({ where: { id: { in: cleanupState.studentIds } } });
    }
    if (cleanupState.semesterIds.length > 0) {
      await prisma.classSession.deleteMany({ where: { semesterId: { in: cleanupState.semesterIds } } });
      await prisma.class.deleteMany({ where: { semesterId: { in: cleanupState.semesterIds } } });
      await prisma.semester.deleteMany({ where: { id: { in: cleanupState.semesterIds } } });
    }
  } finally {
    vi.unstubAllEnvs();
    if (runtimeRoot) {
      await fs.rm(runtimeRoot, { recursive: true, force: true });
      runtimeRoot = "";
    }
  }
});

describe("ST 2.0 round-1 5-step E2E & section-5 regression", () => {
  it("completes all 5 round-1 steps with cross-page PNG stitching, 4-layer separation, restart, and matrix parity", async () => {
    const suffix = randomUUID().slice(0, 8);
    const assets = await buildSyntheticChemistryAssets();
    const workspace = await seedRound1QuestionWorkspace(prisma, suffix);
    cleanupState.semesterIds.push(workspace.semesterId);
    cleanupState.studentIds.push(workspace.zhangSan.id, workspace.liSi.id, workspace.wangWu.id);

    // Step 1a: Ingest 2-page synthetic chemistry PDF + rendered PNG pages & capture Q3
    const diagramAsset = await storeQuestionAsset(assets.apparatusPngBuffer, "diagram_crop", "image/png");
    const ingestRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `合成化学试卷-${suffix}`,
      mimeType: "application/pdf",
      contentBase64: assets.pdfBuffer.toString("base64"),
      pageImagesBase64: [
        assets.page1PngBuffer.toString("base64"),
        assets.page2PngBuffer.toString("base64"),
      ],
      originNote: "SO2制备与性质跨页合成试卷",
    }));
    expect(ingestRes.state).toBe("completed");
    const materialId = (ingestRes.resource as { material: { id: string } }).material.id;
    cleanupState.materialIds.push(materialId);

    const captureRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "capture_question",
      materialId,
      questionNo: "保存第 3 题".replace("保存", "").trim(),
      subject: "chemistry",
      level: "L2",
      diagramAssetIds: [diagramAsset.id],
    }));
    expect(captureRes.state).toBe("completed");
    const capPayload = captureRes.resource as {
      status: string;
      question: { id: string; analysisStatus: string; currentVersionId: string };
      version: { id: string; sharedStemText: string | null; stemText: string; originalImageAssetId: string | null; diagramAssetIds: string[]; analysisStatus: string };
      appearance: { id: string; hasCrossPage: boolean; hasSharedStem: boolean; pageStart: number; pageEnd: number; questionNo: string };
    };
    const questionId = capPayload.question.id;
    cleanupState.questionIds.push(questionId);
    const v1Id = capPayload.version.id;
    expect(capPayload.appearance.hasCrossPage).toBe(true);
    expect(capPayload.appearance.hasSharedStem).toBe(true);
    expect(capPayload.appearance.pageStart).toBe(1);
    expect(capPayload.appearance.pageEnd).toBe(2);
    expect(capPayload.version.sharedStemText).toContain("H₂SO₄");
    expect(capPayload.version.stemText).toContain("SO₂");
    expect(capPayload.version.stemText).toContain("品红溶夜");
    expect(capPayload.version.analysisStatus).toBe("pending_supplement");
    expect(capPayload.version.diagramAssetIds).toContain(diagramAsset.id);

    const stitchedAsset = await readQuestionAsset(capPayload.version.originalImageAssetId!);
    expect(stitchedAsset.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    const stitchedMeta = await sharp(stitchedAsset.buffer).metadata();
    expect((stitchedMeta.height ?? 0)).toBeGreaterThan(220);

    // Step 1b: Pure image fallback -> needs_manual_region -> confirm_capture_region
    const imgIngest = await runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `纯图化学卷-${suffix}`,
      mimeType: "image/png",
      contentBase64: assets.manualFallbackPngBuffer.toString("base64"),
    }));
    const imgMaterialId = (imgIngest.resource as { material: { id: string } }).material.id;
    cleanupState.materialIds.push(imgMaterialId);
    const manualPending = await runAgentOperation(AgentOperationSchema.parse({
      operation: "capture_question",
      materialId: imgMaterialId,
      questionNo: "4",
    }));
    expect(manualPending.state).toBe("needs_attention");
    const manualRes = manualPending.resource as { status: string; draftId: string };
    expect(manualRes.status).toBe("needs_manual_region");
    const confirmedManual = await runAgentOperation(AgentOperationSchema.parse({
      operation: "confirm_capture_region",
      draftId: manualRes.draftId,
      regions: [{ page: 1, x: 20, y: 20, w: 720, h: 300 }],
      overrides: { stemText: "检验 SO₂ 气体应选用哪种试剂？", answerText: "B. 品红溶液" },
    }));
    expect(confirmedManual.state).toBe("completed");
    cleanupState.questionIds.push((confirmedManual.resource as { question: { id: string } }).question.id);

    // Step 2: Link responses (Zhang San independent_correct vs Li Si prompted_correct)
    const respRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "record_question_responses",
      items: buildRound1ZhangSanAndLiSiResponses({
        workspace,
        questionId,
        questionVersionId: v1Id,
        sourceAppearanceId: capPayload.appearance.id,
        assets,
        suffix,
      }),
    }));
    expect(respRes.state).toBe("completed");
    const matrixAfterResp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_matrix",
      classIds: [workspace.classId],
      questionIds: [questionId],
    }));
    const matrixSummary = (matrixAfterResp.resource as { summary: { independentCorrectCount: number; classificationCounts: Record<string, number> } }).summary;
    expect(matrixSummary.independentCorrectCount).toBe(1);
    expect(matrixSummary.classificationCounts.prompted_correct).toBe(1);

    // Step 3: Query evidence in fresh call without any FeedbackPlan
    expect(await prisma.feedbackPlan.count()).toBe(0);
    const queried = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      questionId,
      classification: "prompted_correct",
    }));
    const qItem = (queried.resource as {
      total: number;
      items: Array<{
        comparisonSummary: { summaryText: string };
        evidenceLocators: { appearances: Array<{ pageStart: number; pageEnd: number }>; responses: Array<{ studentId: string; initialImageAssetId: string | null; initialLocator: unknown }> };
      }>;
    }).items[0]!;
    expect(qItem.comparisonSummary.summaryText).toContain("张三(independent_correct)");
    expect(qItem.comparisonSummary.summaryText).toContain("李四(prompted_correct)");
    expect(qItem.evidenceLocators.appearances[0]).toMatchObject({ pageStart: 1, pageEnd: 2 });
    const liSiLoc = qItem.evidenceLocators.responses.find((r) => r.studentId === workspace.liSi.id);
    expect(liSiLoc?.initialImageAssetId).toBeTruthy();
    expect(liSiLoc?.initialLocator).toMatchObject({ page: 1 });
    const detailStep3 = await runAgentOperation(AgentOperationSchema.parse({ operation: "get_question_detail", questionId }));
    const detailJson = detailStep3.resource as {
      responses: Array<{ studentId: string; originalLayer: unknown; gradingLayer: unknown; aiDiagnosisLayer: unknown; teacherLayer: unknown }>;
    };
    expect(detailJson.responses).toHaveLength(2);
    expect(detailJson.responses[0]!.originalLayer).toBeTruthy();
    expect(detailJson.responses[0]!.gradingLayer).toBeTruthy();
    expect(detailJson.responses[0]!.aiDiagnosisLayer).toBeTruthy();
    expect(detailJson.responses[0]!.teacherLayer).toBeTruthy();

    // Step 4: Shortlist for next session, check seen/no_record, +0 usage, and safe removal
    const shortlisted = await runAgentOperation(AgentOperationSchema.parse({
      operation: "shortlist_question",
      targetSessionId: workspace.futureSessionId,
      questionId,
      selectionReason: "针对李四提示后改对，下节课独立迁移复测",
    }));
    const slPayload = shortlisted.resource as {
      actualUsageCount: number;
      seenSummary: Array<{ studentId: string; seenStatus: string; lastClassification: string | null; displayLabel: string }>;
    };
    expect(slPayload.actualUsageCount).toBe(0);
    expect(await prisma.questionUsageRecord.count({ where: { questionId } })).toBe(0);
    expect(slPayload.seenSummary.find((s) => s.studentId === workspace.zhangSan.id)?.lastClassification).toBe("independent_correct");
    expect(slPayload.seenSummary.find((s) => s.studentId === workspace.liSi.id)?.lastClassification).toBe("prompted_correct");
    const wangWuSeen = slPayload.seenSummary.find((s) => s.studentId === workspace.wangWu.id);
    expect(wangWuSeen?.seenStatus).toBe("no_record");
    expect(wangWuSeen?.displayLabel).toBe("未查到记录");
    expect(wangWuSeen?.displayLabel).not.toContain("从未见过");

    // Step 5a: Simulate process restart by disconnecting Prisma and opening a fresh PrismaClient
    await prisma.$disconnect();
    const reopened = new PrismaClient({ adapter: new PrismaLibSql({ url: process.env.DATABASE_URL! }) });
    try {
      const persistedQ = await reopened.question.findUnique({
        where: { id: questionId },
        include: { versions: true, responses: true, shortlistItems: true },
      });
      expect(persistedQ?.versions).toHaveLength(1);
      expect(persistedQ?.responses).toHaveLength(2);
      expect(persistedQ?.shortlistItems.some((item) => item.status === "shortlisted")).toBe(true);
    } finally {
      await reopened.$disconnect();
    }
    const assetAfterRestart = await readQuestionAsset(capPayload.version.originalImageAssetId!);
    expect(assetAfterRestart.buffer.length).toBe(stitchedAsset.buffer.length);

    // Step 4b: Remove shortlist item & confirm original question, version, and responses remain intact
    const removedSl = await runAgentOperation(AgentOperationSchema.parse({
      operation: "remove_shortlist_item",
      targetSessionId: workspace.futureSessionId,
      questionId,
    }));
    expect((removedSl.resource as { item: { status: string } }).item.status).toBe("removed");
    const afterRemoveDetail = await runAgentOperation(AgentOperationSchema.parse({ operation: "get_question_detail", questionId }));
    expect((afterRemoveDetail.resource as { versions: unknown[]; responses: unknown[] }).versions).toHaveLength(1);
    expect((afterRemoveDetail.resource as { responses: unknown[] }).responses).toHaveLength(2);

    // Step 5b: Idempotent re-ingest, re-capture, re-record -> 0 duplicates
    const qCountBefore = await prisma.question.count();
    const rCountBefore = await prisma.studentQuestionResponse.count();
    const dupIngest = await runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `合成化学试卷-重复-${suffix}`,
      mimeType: "application/pdf",
      contentBase64: assets.pdfBuffer.toString("base64"),
    }));
    expect((dupIngest.resource as { deduplicated: boolean; material: { id: string } }).deduplicated).toBe(true);
    expect((dupIngest.resource as { material: { id: string } }).material.id).toBe(materialId);
    const dupCapture = await runAgentOperation(AgentOperationSchema.parse({
      operation: "capture_question",
      materialId,
      questionNo: "3",
    }));
    expect((dupCapture.resource as { deduplicated: boolean; question: { id: string } }).deduplicated).toBe(true);
    const dupResp = await runAgentOperation(AgentOperationSchema.parse({
      operation: "record_question_responses",
      items: buildRound1ZhangSanAndLiSiResponses({
        workspace,
        questionId,
        questionVersionId: v1Id,
        sourceAppearanceId: capPayload.appearance.id,
        assets,
        suffix,
      }),
    }));
    expect((dupResp.resource as { summary: { createdCount: number; deduplicatedCount: number } }).summary).toMatchObject({
      createdCount: 0,
      deduplicatedCount: 2,
    });
    expect(await prisma.question.count()).toBe(qCountBefore);
    expect(await prisma.studentQuestionResponse.count()).toBe(rCountBefore);

    // Step 5c: Revise OCR typo -> v2, historical Li Si response still pinned to v1
    const revised = await runAgentOperation(AgentOperationSchema.parse({
      operation: "revise_question_version",
      expectedVersionId: v1Id,
      questionId,
      changeKind: "ocr_correction",
      stemText: capPayload.version.stemText.replaceAll("品红溶夜", "品红溶液"),
      changeNote: "修正OCR错字：品红溶夜 -> 品红溶液",
    }));
    expect((revised.resource as { version: { versionNumber: number; stemText: string } }).version).toMatchObject({
      versionNumber: 2,
    });
    expect((revised.resource as { version: { stemText: string } }).version.stemText).toContain("品红溶液");
    const detailV2 = await runAgentOperation(AgentOperationSchema.parse({ operation: "get_question_detail", questionId }));
    const liSiV2Resp = (detailV2.resource as {
      responses: Array<{ studentId: string; questionVersionNumber: number; versionComparison: { isOutdated: boolean } }>;
    }).responses.find((r) => r.studentId === workspace.liSi.id);
    expect(liSiV2Resp?.questionVersionNumber).toBe(1);
    expect(liSiV2Resp?.versionComparison.isOutdated).toBe(true);

    // Step 5d: Agent get_question_matrix / query_questions match GET /api/questions/matrix
    const agentMatrix = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_matrix",
      classIds: [workspace.classId],
      questionIds: [questionId],
    }));
    const httpMatrixResp = await getMatrixRoute(
      new NextRequest(`http://127.0.0.1:3000/api/questions/matrix?classIds=${workspace.classId}&questionIds=${questionId}`),
    );
    expect(httpMatrixResp.status).toBe(200);
    const httpMatrixBody = await httpMatrixResp.json();
    expect(agentMatrix.resource).toEqual(httpMatrixBody);

    const agentQuery = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      questionId,
      classIds: [workspace.classId],
    }));
    const queryItem = (agentQuery.resource as { items: Array<{ comparisonSummary: { classificationCounts: Record<string, number> } }> }).items[0]!;
    expect(queryItem.comparisonSummary.classificationCounts.independent_correct).toBe(httpMatrixBody.summary.classificationCounts.independent_correct);
    expect(queryItem.comparisonSummary.classificationCounts.prompted_correct).toBe(httpMatrixBody.summary.classificationCounts.prompted_correct);
  });

  it("verifies section-5 hand-calculable regression (16/24 vs 16/26, 6 prompted_correct 4v2 split, sel_ snapshot drift)", async () => {
    const suffix = randomUUID().slice(0, 8);
    const assets = await buildSyntheticChemistryAssets();
    const s5 = await seedSection5RegressionWorkspace(prisma, suffix);
    cleanupState.semesterIds.push(s5.semesterId);
    cleanupState.studentIds.push(...s5.classAStudents.map((s) => s.id), ...s5.classBStudents.map((s) => s.id));

    const ingestRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "ingest_source_material",
      title: `§5回归合成卷-${suffix}`,
      mimeType: "application/pdf",
      contentBase64: assets.pdfBuffer.toString("base64"),
      pageImagesBase64: [assets.page1PngBuffer.toString("base64"), assets.page2PngBuffer.toString("base64")],
    }));
    const materialId = (ingestRes.resource as { material: { id: string } }).material.id;
    cleanupState.materialIds.push(materialId);
    const capRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "capture_question",
      diagramAssetIds: [(await storeQuestionAsset(assets.apparatusPngBuffer, "diagram_crop", "image/png")).id],
      materialId,
      questionNo: "3",
      subject: "chemistry",
      level: "L2",
    }));
    const cap = capRes.resource as {
      question: { id: string };
      version: { id: string };
      appearance: { id: string };
    };
    cleanupState.questionIds.push(cap.question.id);

    const items = buildSection5ResponseItems({
      workspace: s5,
      questionId: cap.question.id,
      questionVersionId: cap.version.id,
      sourceAppearanceId: cap.appearance.id,
      suffix,
    });
    const recRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "record_question_responses",
      items,
    }));
    expect(recRes.state).toBe("completed");

    const fullMatrix = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_matrix",
      classIds: [s5.classAId, s5.classBId],
      questionIds: [cap.question.id],
    }));
    const summary = (fullMatrix.resource as {
      summary: {
        submittedCount: number;
        assignedCount: number;
        independentCorrectCount: number;
        independentCorrectRateBySubmitted: { display: string };
        independentCorrectRateByAssigned: { display: string };
        classificationCounts: Record<string, number>;
        evidenceCredibilitySummary: {
          promptedCorrectBreakdown: {
            total: number;
            withExplanationCount: number;
            optionOnlyCount: number;
            insufficientEvidenceCount: number;
            explainedStudentIds: string[];
            insufficientStudentIds: string[];
            commonInitialExpressions: Array<{ expression: string; count: number }>;
          };
        };
      };
    }).summary;

    expect(summary.submittedCount).toBe(24);
    expect(summary.assignedCount).toBe(26);
    expect(summary.independentCorrectCount).toBe(16);
    expect(summary.independentCorrectRateBySubmitted.display).toBe("16/24");
    expect(summary.independentCorrectRateByAssigned.display).toBe("16/26");
    expect(summary.classificationCounts.prompted_correct).toBe(6);
    expect(summary.classificationCounts.prompted_wrong).toBe(2);
    expect(summary.classificationCounts.missing).toBe(2);

    const promptedMatrix = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_matrix",
      classIds: [s5.classAId, s5.classBId],
      questionIds: [cap.question.id],
      classifications: ["prompted_correct"],
    }));
    const promptedRows = (promptedMatrix.resource as { rows: unknown[] }).rows;
    expect(promptedRows).toHaveLength(6);

    const breakdown = summary.evidenceCredibilitySummary.promptedCorrectBreakdown;
    expect(breakdown.total).toBe(6);
    expect(breakdown.withExplanationCount).toBe(4);
    expect(breakdown.optionOnlyCount).toBe(2);
    expect(breakdown.insufficientEvidenceCount).toBe(2);
    expect(breakdown.explainedStudentIds).toHaveLength(4);
    expect(breakdown.insufficientStudentIds).toHaveLength(2);
    expect(breakdown.commonInitialExpressions[0]).toMatchObject({
      expression: "褪色直接解释为漂白",
      count: 4,
    });

    const selRes = await runAgentOperation(AgentOperationSchema.parse({
      operation: "create_report_selection",
      filters: { classIds: [s5.classAId, s5.classBId], questionIds: [cap.question.id] },
      denominatorMode: "submitted",
    }));
    const selectionId = (selRes.resource as { selectionId: string }).selectionId;
    cleanupState.selectionIds.push(selectionId);
    expect(selectionId).toMatch(/^sel_/);

    // Add 1 supplementary response for one of the missing students -> drift detected
    await runAgentOperation(AgentOperationSchema.parse({
      operation: "record_question_responses",
      items: [
        {
          idempotencyKey: `s5-b-late-${suffix}`,
          questionId: cap.question.id,
          questionVersionId: cap.version.id,
          sourceAppearanceId: cap.appearance.id,
          studentId: s5.classBStudents[19]!.id,
          classId: s5.classBId,
          sessionId: s5.pastSessionBId,
          occurredAt: "2099-03-12",
          submissionStatus: "submitted",
          assistLevel: "independent",
          outcome: "correct",
          initialAnswerText: "补交：SO₂可逆漂白，加热恢复",
          score: 4,
          maxScore: 4,
        },
      ],
    }));

    const resolved = await runAgentOperation(AgentOperationSchema.parse({
      operation: "resolve_report_selection",
      selectionId,
    }));
    const resPayload = resolved.resource as {
      dataChangedSinceSnapshot: boolean;
      originalSnapshot: { summary: { submittedCount: number; independentCorrectRateBySubmitted: { display: string }; independentCorrectRateByAssigned: { display: string } } };
      currentSnapshot: { summary: { submittedCount: number } };
    };
    expect(resPayload.dataChangedSinceSnapshot).toBe(true);
    expect(resPayload.originalSnapshot.summary.submittedCount).toBe(24);
    expect(resPayload.originalSnapshot.summary.independentCorrectRateBySubmitted.display).toBe("16/24");
    expect(resPayload.originalSnapshot.summary.independentCorrectRateByAssigned.display).toBe("16/26");
    expect(resPayload.currentSnapshot.summary.submittedCount).toBe(25);

    // Record shortlist selection with reason and selectionId reference
    await runAgentOperation(AgentOperationSchema.parse({
      operation: "shortlist_question",
      targetSessionId: s5.futureSessionBId,
      questionId: cap.question.id,
      selectionReason: "针对6名提示后答对学生（其中4人混淆漂白机理）安排3分钟变式巩固",
      selectionSourceRef: selectionId,
    }));
    const shortlist = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_session_shortlist",
      targetSessionId: s5.futureSessionBId,
    }));
    const slItems = (shortlist.resource as { items: Array<{ item: { selectionSourceRef: string | null; selectionReason: string | null } }> }).items;
    expect(slItems[0]?.item.selectionSourceRef).toBe(selectionId);
    expect(slItems[0]?.item.selectionReason).toContain("混淆漂白机理");
  });
});
