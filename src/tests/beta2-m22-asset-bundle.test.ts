import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { sqliteFileUrl } from "@/lib/sqlite-file-url";
import {
  exportQuestionBankBundle,
  QuestionBankBundleVerificationError,
  restoreQuestionBankBundle,
  SHAREABLE_MANUAL_REVIEW_NOTICE,
  ShareableExportBlockedError,
  verifyQuestionBankBundle,
} from "@/services/question-asset-bundle-service";
import { ServiceError } from "@/services/service-error";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import { queryQuestions, recordQuestionResponses, shortlistQuestionForSession } from "@/services/question-response-service";
import { parseBundleArgs, runBundleCli } from "../../scripts/bank-bundle";

let tempRoots: string[] = [];
const cleanup = {
  questionIds: [] as string[],
  materialIds: [] as string[],
  studentIds: [] as string[],
  semesterIds: [] as string[],
  assetIds: [] as string[],
};

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function makePng(r: number, g: number, b: number, width = 24, height = 24): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r, g, b, alpha: 1 },
    },
  }).png().toBuffer();
}

async function createEmptyMigratedDb(prefix: string): Promise<{
  dbPath: string;
  prismaClient: PrismaClient;
  mediaRoot: string;
}> {
  const root = await makeTempDir(prefix);
  const dbPath = path.join(root, "empty.db");
  const mediaRoot = path.join(root, "student-media");
  await fs.writeFile(dbPath, Buffer.alloc(0), { mode: 0o600 });
  const prismaCli = path.join(process.cwd(), "node_modules", "prisma", "build", "index.js");
  const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: sqliteFileUrl(dbPath),
    },
    encoding: "utf8",
  });
  if (migrate.status !== 0) {
    throw new Error(`prisma migrate deploy failed: ${migrate.stderr || migrate.stdout}`);
  }
  const adapter = new PrismaLibSql({ url: sqliteFileUrl(dbPath) });
  const prismaClient = new PrismaClient({ adapter });
  return { dbPath, prismaClient, mediaRoot };
}

beforeEach(async () => {
  tempRoots = [];
  cleanup.questionIds = [];
  cleanup.materialIds = [];
  cleanup.studentIds = [];
  cleanup.semesterIds = [];
  cleanup.assetIds = [];
  const runtimeRoot = await makeTempDir("student-track-m22-rt-");
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
  vi.stubEnv("STUDENT_TRACK_MEDIA_ROOT", path.join(runtimeRoot, "student-media"));
});

afterEach(async () => {
  try {
    if (cleanup.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionAnnotation.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.questionSourceAppearance.deleteMany({ where: { questionId: { in: cleanup.questionIds } } });
      await prisma.question.deleteMany({ where: { id: { in: cleanup.questionIds } } });
    }
    if (cleanup.materialIds.length > 0) {
      await prisma.sourceMaterial.deleteMany({ where: { id: { in: cleanup.materialIds } } });
    }
    if (cleanup.assetIds.length > 0) {
      await prisma.questionAsset.deleteMany({ where: { id: { in: cleanup.assetIds } } });
    }
    if (cleanup.studentIds.length > 0) {
      await prisma.student.deleteMany({ where: { id: { in: cleanup.studentIds } } });
    }
    if (cleanup.semesterIds.length > 0) {
      await prisma.classSession.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.class.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.semester.deleteMany({ where: { id: { in: cleanup.semesterIds } } });
    }
  } finally {
    vi.doUnmock("@/lib/prisma");
    vi.resetModules();
    vi.unstubAllEnvs();
    for (const dir of tempRoots) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function seedM22RichWorkspace() {
  const suffix = randomUUID().slice(0, 8);
  const sem = await prisma.semester.create({
    data: { name: `test-m22-sem-${suffix}`, startDate: "2099-01-01", endDate: "2099-06-30" },
  });
  cleanup.semesterIds.push(sem.id);

  const klass = await prisma.class.create({
    data: { semesterId: sem.id, code: `TEST-M22-${suffix}`, name: "M22测试班", nextLessonNumber: 3 },
  });
  const pastSession = await prisma.classSession.create({
    data: { code: `20990601${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-06-01", classId: klass.id },
  });
  const futureSession = await prisma.classSession.create({
    data: { code: `20990608${suffix.slice(0, 4)}02`, semesterId: sem.id, semesterNumber: 2, lessonNumber: 2, date: "2099-06-08", classId: klass.id },
  });

  const stu1 = await prisma.student.create({ data: { name: "张三", studentId: `test-m22-zs-${suffix}`, gender: "男" } });
  const stu2 = await prisma.student.create({ data: { name: "李四", studentId: `test-m22-ls-${suffix}`, gender: "女" } });
  cleanup.studentIds.push(stu1.id, stu2.id);

  await prisma.studentClassEnrollment.createMany({
    data: [stu1, stu2].map((s) => ({ semesterId: sem.id, classId: klass.id, studentId: s.id, rosterStatus: "ACTIVE" as const })),
  });

  const pdfBytes = Buffer.from(`%PDF-1.4 m22-synthetic-${suffix}`);
  const pageBytes = await makePng(240, 240, 240, 40, 40);
  const diagramBytes = await makePng(20, 120, 220, 32, 32);
  const cropBytes = await makePng(120, 220, 20, 30, 20);

  const pdfAsset = await storeQuestionAsset(pdfBytes, "source_material", "application/pdf");
  const pageAsset = await storeQuestionAsset(pageBytes, "page_raster", "image/png");
  const diagramAsset = await storeQuestionAsset(diagramBytes, "diagram_crop", "image/png");
  const cropAsset = await storeQuestionAsset(cropBytes, "question_crop", "image/png");
  cleanup.assetIds.push(pdfAsset.id, pageAsset.id, diagramAsset.id, cropAsset.id);

  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(pdfBytes).digest("hex"),
      title: `合成测试卷-${suffix}`,
      sourceKind: "pdf",
      fileAssetId: pdfAsset.id,
      mimeType: "application/pdf",
      pageCount: 1,
      usageScope: "private_teaching",
      originNote: "私教备注-李老师私有档案",
      pagesJson: JSON.stringify({
        version: 1,
        needsManualRegion: false,
        manualRegionReason: null,
        pageRasterAssetIds: [pageAsset.id],
        embeddedImageAssetMap: { "fig-1": diagramAsset.id },
        pages: [],
        questions: [],
      }),
    },
  });
  cleanup.materialIds.push(material.id);

  const parentQ = await prisma.question.create({
    data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
  });
  const parentV1 = await prisma.questionVersion.create({
    data: {
      questionId: parentQ.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "根据未知硫化物晶体实验，结合陌生情境与信息提取进行价态推导。",
      optionsJson: JSON.stringify(["A. +2", "B. +4"]),
      answerText: "B",
      analysisText: "通过化合价代数和为零进行价态推导。",
      originalImageAssetId: cropAsset.id,
      diagramAssetIdsJson: JSON.stringify([diagramAsset.id]),
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: parentQ.id }, data: { currentVersionId: parentV1.id } });
  const parentApp = await prisma.questionSourceAppearance.create({
    data: {
      materialId: material.id,
      questionId: parentQ.id,
      locatorFingerprint: `m22-parent-${suffix}`,
      questionNo: "1",
      pageStart: 1,
      pageEnd: 1,
      regionsJson: JSON.stringify([{ page: 1, x: 5, y: 5, w: 30, h: 20 }]),
    },
  });

  const adaptedQ = await prisma.question.create({
    data: { subject: "chemistry", level: "L3", parentQuestionId: parentQ.id, analysisStatus: "complete" },
  });
  const adaptedV1 = await prisma.questionVersion.create({
    data: {
      questionId: adaptedQ.id,
      versionNumber: 1,
      changeKind: "adaptation",
      stemText: "改编题：在给定陌生情境中利用信息提取完成硫元素价态推导。",
      optionsJson: "[]",
      answerText: "+4",
      analysisText: "改编解析",
      diagramAssetIdsJson: JSON.stringify([diagramAsset.id]),
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: adaptedQ.id }, data: { currentVersionId: adaptedV1.id } });

  const excludedQ = await prisma.question.create({
    data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
  });
  const excludedV1 = await prisma.questionVersion.create({
    data: {
      questionId: excludedQ.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: "干扰题：硝酸根在酸性条件下的氧化性。",
      optionsJson: "[]",
      answerText: "略",
      analysisText: "涉及硝酸根",
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: excludedQ.id }, data: { currentVersionId: excludedV1.id } });
  cleanup.questionIds.push(adaptedQ.id, excludedQ.id, parentQ.id);

  // AI -> Teacher supersession chain on parentQ
  const aiAnn = await prisma.questionAnnotation.create({
    data: {
      questionId: parentQ.id,
      questionVersionId: parentV1.id,
      dimension: "prerequisite_knowledge",
      tag: "化合价初判",
      source: "ai",
      isActive: false,
    },
  });
  const teacherAnn = await prisma.questionAnnotation.create({
    data: {
      questionId: parentQ.id,
      questionVersionId: parentV1.id,
      dimension: "prerequisite_knowledge",
      tag: "价态推导",
      evidence: "价态推导",
      source: "teacher",
      supersedesId: aiAnn.id,
      isActive: true,
    },
  });
  await prisma.questionAnnotation.createMany({
    data: [
      { questionId: parentQ.id, dimension: "context", tag: "陌生情境", source: "teacher", isActive: true },
      { questionId: parentQ.id, dimension: "ability", tag: "信息提取", source: "teacher", isActive: true },
      {
        questionId: parentQ.id,
        questionVersionId: parentV1.id,
        dimension: "prerequisite_check",
        tag: "checked_with_prerequisites",
        source: "teacher",
        isActive: true,
      },
      {
        questionId: parentQ.id,
        questionVersionId: parentV1.id,
        dimension: "image_semantics",
        tag: "verified_diagram",
        targetPart: diagramAsset.id,
        description: "硫化物晶体示意图",
        source: "teacher",
        isActive: true,
      },
      { questionId: excludedQ.id, dimension: "prerequisite_knowledge", tag: "硝酸根", source: "teacher", isActive: true },
      { questionId: excludedQ.id, dimension: "context", tag: "陌生情境", source: "teacher", isActive: true },
      { questionId: excludedQ.id, dimension: "ability", tag: "信息提取", source: "teacher", isActive: true },
      { questionId: excludedQ.id, dimension: "ability", tag: "价态推导", source: "teacher", isActive: true },
    ],
  });

  await prisma.questionUsageRecord.create({
    data: {
      questionId: parentQ.id,
      questionVersionId: parentV1.id,
      sessionId: pastSession.id,
      usageKind: "taught",
      occurredAt: "2099-06-01",
    },
  });

  const stu1Img = await makePng(200, 30, 30, 20, 20);
  const stu2Img = await makePng(30, 200, 200, 20, 20);
  await recordQuestionResponses([
    {
      idempotencyKey: `m22-r1-${suffix}`,
      questionId: parentQ.id,
      questionVersionId: parentV1.id,
      sourceAppearanceId: parentApp.id,
      studentId: stu1.id,
      classId: klass.id,
      sessionId: pastSession.id,
      occurredAt: "2099-06-01",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      initialAnswerText: "张三作答",
      initialImageBuffer: stu1Img,
      initialImageMimeType: "image/png",
    },
    {
      idempotencyKey: `m22-r2-${suffix}`,
      questionId: parentQ.id,
      questionVersionId: parentV1.id,
      sourceAppearanceId: parentApp.id,
      studentId: stu2.id,
      classId: klass.id,
      sessionId: pastSession.id,
      occurredAt: "2099-06-01",
      submissionStatus: "submitted",
      assistLevel: "prompted",
      outcome: "wrong",
      initialAnswerText: "李四作答",
      initialImageBuffer: stu2Img,
      initialImageMimeType: "image/png",
    },
  ]);

  const responses = await prisma.studentQuestionResponse.findMany({
    where: { questionId: parentQ.id },
    select: { id: true, studentId: true, initialImageAssetId: true },
  });
  for (const r of responses) {
    if (r.initialImageAssetId) cleanup.assetIds.push(r.initialImageAssetId);
  }

  await shortlistQuestionForSession({
    targetSessionId: futureSession.id,
    questionId: adaptedQ.id,
    pinnedVersionId: adaptedV1.id,
    selectionReason: "课堂巩固",
  });

  return {
    suffix,
    sem,
    klass,
    pastSession,
    futureSession,
    stu1,
    stu2,
    material,
    parentQ,
    parentV1,
    adaptedQ,
    excludedQ,
    aiAnn,
    teacherAnn,
    diagramAsset,
    diagramBytes,
    cropAsset,
    cropBytes,
    pdfAsset,
    pdfBytes,
    pageAsset,
    pageBytes,
    stu1AssetId: responses.find((r) => r.studentId === stu1.id)?.initialImageAssetId ?? "",
    stu2AssetId: responses.find((r) => r.studentId === stu2.id)?.initialImageAssetId ?? "",
  };
}

describe("M2.2 asset bundle export, verification, privacy guard, and empty-DB restore", () => {
  it("enforces shareable_approved policy (holds private_teaching, strips originNote/pagesJson/page_raster, fails closed on tamper)", async () => {
    const ws = await seedM22RichWorkspace();

    // When only private_teaching materials exist, default shareable_approved export fails closed with heldForManualReview
    const blockedDir = path.join(await makeTempDir("m22-bundle-blocked-"), "bundle");
    let blockedErr: unknown;
    try {
      await exportQuestionBankBundle({
        targetDir: blockedDir,
        questionIds: [ws.parentQ.id, ws.adaptedQ.id, ws.excludedQ.id],
      });
    } catch (error) {
      blockedErr = error;
    }
    expect(blockedErr).toBeInstanceOf(ShareableExportBlockedError);
    const blocked = blockedErr as ShareableExportBlockedError;
    expect(blocked.heldForManualReview.materials.map((m) => m.id)).toContain(ws.material.id);
    expect(blocked.heldForManualReview.questions.map((q) => q.id)).toEqual(
      expect.arrayContaining([ws.parentQ.id, ws.adaptedQ.id, ws.excludedQ.id]),
    );
    await expect(fs.stat(path.join(blockedDir, "manifest.json"))).rejects.toThrow();

    // Add one explicitly approved shareable material + share-only question + mixed-appearance question
    const sharePdfBytes = Buffer.from(`%PDF-1.4 shareable-${ws.suffix}`);
    const sharePdfAsset = await storeQuestionAsset(sharePdfBytes, "source_material", "application/pdf");
    const sharePageBytes = await makePng(230, 230, 230, 36, 36);
    const sharePageAsset = await storeQuestionAsset(sharePageBytes, "page_raster", "image/png");
    const shareCropBytes = await makePng(80, 180, 140, 28, 22);
    const shareCropAsset = await storeQuestionAsset(shareCropBytes, "question_crop", "image/png");
    cleanup.assetIds.push(sharePdfAsset.id, sharePageAsset.id, shareCropAsset.id);

    const shareMaterial = await prisma.sourceMaterial.create({
      data: {
        sha256: createHash("sha256").update(sharePdfBytes).digest("hex"),
        title: `公开教研卷-${ws.suffix}`,
        sourceKind: "pdf",
        fileAssetId: sharePdfAsset.id,
        mimeType: "application/pdf",
        pageCount: 1,
        usageScope: "shareable",
        originNote: "个人整理备注-王老师",
        pagesJson: JSON.stringify({
          version: 1,
          pageRasterAssetIds: [sharePageAsset.id],
          embeddedImageAssetMap: { "fig-s": ws.diagramAsset.id },
        }),
      },
    });
    cleanup.materialIds.push(shareMaterial.id);

    const shareQ = await prisma.question.create({
      data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
    });
    const shareV1 = await prisma.questionVersion.create({
      data: {
        questionId: shareQ.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "公开核准题：氯化铁溶液水解平衡移动分析。",
        optionsJson: "[]",
        answerText: "升温促进水解",
        analysisText: "盐类水解吸热",
        originalImageAssetId: shareCropAsset.id,
        diagramAssetIdsJson: JSON.stringify([ws.diagramAsset.id]),
        createdBy: "teacher",
        changeNote: "内部修订备注-仅本地可见",
      },
    });
    await prisma.question.update({ where: { id: shareQ.id }, data: { currentVersionId: shareV1.id } });
    await prisma.questionSourceAppearance.create({
      data: {
        materialId: shareMaterial.id,
        questionId: shareQ.id,
        locatorFingerprint: `m22-share-${ws.suffix}`,
        questionNo: "1",
        pageStart: 1,
        pageEnd: 1,
        regionsJson: JSON.stringify([{ page: 1, x: 5, y: 5, w: 20, h: 20 }]),
      },
    });
    await prisma.questionUsageRecord.create({
      data: {
        questionId: shareQ.id,
        questionVersionId: shareV1.id,
        sessionId: ws.pastSession.id,
        usageKind: "taught",
        occurredAt: "2099-06-01",
      },
    });

    const mixedQ = await prisma.question.create({
      data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
    });
    const mixedV1 = await prisma.questionVersion.create({
      data: {
        questionId: mixedQ.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "跨私教与公开卷的混合出处题",
        optionsJson: "[]",
        createdBy: "teacher",
      },
    });
    await prisma.question.update({ where: { id: mixedQ.id }, data: { currentVersionId: mixedV1.id } });
    await prisma.questionSourceAppearance.createMany({
      data: [
        {
          materialId: shareMaterial.id,
          questionId: mixedQ.id,
          locatorFingerprint: `m22-mixed-share-${ws.suffix}`,
          questionNo: "2",
          pageStart: 1,
          pageEnd: 1,
          regionsJson: "[]",
        },
        {
          materialId: ws.material.id,
          questionId: mixedQ.id,
          locatorFingerprint: `m22-mixed-priv-${ws.suffix}`,
          questionNo: "9",
          pageStart: 1,
          pageEnd: 1,
          regionsJson: "[]",
        },
      ],
    });
    cleanup.questionIds.push(shareQ.id, mixedQ.id);

    const bundleDir = path.join(await makeTempDir("m22-bundle-priv-"), "bundle");
    const exported = await exportQuestionBankBundle({
      targetDir: bundleDir,
      questionIds: [ws.parentQ.id, ws.adaptedQ.id, ws.excludedQ.id, shareQ.id, mixedQ.id],
    });

    expect(exported.manifest.format).toBe("st.question-bank-bundle.v1");
    expect(exported.manifest.privacyMode).toBe("shareable_approved");
    expect(exported.manifest.manualReviewNotice).toBe(SHAREABLE_MANUAL_REVIEW_NOTICE);
    expect(exported.manualReviewNotice).toBe(SHAREABLE_MANUAL_REVIEW_NOTICE);
    expect(exported.manifest.counts.sourceMaterials).toBe(1);
    expect(exported.manifest.counts.questions).toBe(1);
    expect(exported.manifest.counts.students).toBe(0);
    expect(exported.manifest.counts.studentQuestionResponses).toBe(0);
    expect(exported.manifest.counts.lessonQuestionShortlistItems).toBe(0);
    expect(exported.manifest.counts.classes).toBe(0);
    expect(exported.manifest.counts.classSessions).toBe(0);
    expect(exported.heldForManualReview.materials.map((m) => m.id)).toEqual([ws.material.id]);
    expect(exported.heldForManualReview.questions.map((q) => q.id).sort()).toEqual(
      [ws.parentQ.id, ws.adaptedQ.id, ws.excludedQ.id, mixedQ.id].sort(),
    );

    const manifestRaw = await fs.readFile(path.join(bundleDir, "manifest.json"), "utf8");
    const recordsRaw = await fs.readFile(path.join(bundleDir, "records.json"), "utf8");
    for (const forbidden of [
      ws.material.id,
      ws.material.title,
      "私教备注-李老师私有档案",
      "个人整理备注-王老师",
      "内部修订备注-仅本地可见",
      ws.pdfAsset.id,
      ws.pageAsset.id,
      sharePageAsset.id,
      "page_raster",
      ws.stu1.name,
      ws.stu2.name,
      ws.stu1.id,
      ws.stu2.id,
      ws.stu1.studentId,
      ws.stu2.studentId,
      "张三作答",
      "李四作答",
      "response_crop",
      ws.stu1AssetId,
      ws.stu2AssetId,
      ws.pastSession.id,
      ws.futureSession.id,
      mixedQ.id,
    ]) {
      expect(manifestRaw).not.toContain(forbidden);
      expect(recordsRaw).not.toContain(forbidden);
    }

    const records = JSON.parse(recordsRaw) as {
      sourceMaterials: Array<{ id: string; usageScope: string; originNote: string | null; pagesJson: string }>;
      questions: Array<{ id: string }>;
      questionVersions: Array<{ id: string; changeNote: string | null }>;
      questionUsageRecords: Array<{ sessionId: string | null }>;
      students: unknown[];
      studentQuestionResponses: unknown[];
      lessonQuestionShortlistItems: unknown[];
      assets: Array<{ id: string; assetKind: string }>;
    };
    expect(records.sourceMaterials).toHaveLength(1);
    expect(records.sourceMaterials[0]).toMatchObject({
      id: shareMaterial.id,
      usageScope: "shareable",
      originNote: null,
      pagesJson: "[]",
    });
    expect(records.questions.map((q) => q.id)).toEqual([shareQ.id]);
    expect(records.questionVersions).toHaveLength(1);
    expect(records.questionVersions[0]?.changeNote).toBeNull();
    expect(records.students).toEqual([]);
    expect(records.studentQuestionResponses).toEqual([]);
    expect(records.lessonQuestionShortlistItems).toEqual([]);
    expect(records.questionUsageRecords.length).toBe(1);
    expect(records.questionUsageRecords.every((u) => u.sessionId === null)).toBe(true);
    expect(records.assets.map((a) => a.assetKind).sort()).toEqual([
      "diagram_crop",
      "question_crop",
      "source_material",
    ]);

    const cleanVerify = await verifyQuestionBankBundle(bundleDir);
    expect(cleanVerify.ok).toBe(true);
    expect(cleanVerify.policyViolations).toEqual([]);

    // Backward compatibility: older shareable_approved manifest without manualReviewNotice still verifies cleanly
    const legacyNoticeFreeDir = path.join(await makeTempDir("m22-legacy-notice-"), "bundle");
    await fs.cp(bundleDir, legacyNoticeFreeDir, { recursive: true });
    const legacyNoticeFreeManifest = { ...exported.manifest };
    delete legacyNoticeFreeManifest.manualReviewNotice;
    await fs.writeFile(path.join(legacyNoticeFreeDir, "manifest.json"), JSON.stringify(legacyNoticeFreeManifest, null, 2));
    expect((await verifyQuestionBankBundle(legacyNoticeFreeDir)).ok).toBe(true);

    // Tampering a shareable_approved bundle to inject private_teaching, response_crop, or StudentQuestionResponse fails closed
    const tamperDir = path.join(await makeTempDir("m22-tamper-"), "bundle");
    await fs.cp(bundleDir, tamperDir, { recursive: true });
    const tamperedRecords = JSON.parse(await fs.readFile(path.join(tamperDir, "records.json"), "utf8")) as Record<string, unknown>;
    (tamperedRecords.sourceMaterials as Array<Record<string, unknown>>)[0]!.usageScope = "private_teaching";
    (tamperedRecords.sourceMaterials as Array<Record<string, unknown>>)[0]!.originNote = "注入私有备注";
    (tamperedRecords.sourceMaterials as Array<Record<string, unknown>>)[0]!.pagesJson = '{"pages":[1]}';
    (tamperedRecords.questionVersions as Array<Record<string, unknown>>)[0]!.changeNote = "注入版本备注";
    (tamperedRecords.questionUsageRecords as Array<Record<string, unknown>>)[0]!.sessionId = ws.pastSession.id;
    (tamperedRecords.assets as Array<Record<string, unknown>>).push({
      id: "tamper-resp-asset",
      assetKind: "response_crop",
      mimeType: "image/png",
      sizeBytes: 10,
      width: 10,
      height: 10,
      sha256: "a".repeat(64),
      relativeLocator: "question-assets/tamper.png",
      createdAt: new Date().toISOString(),
    });
    (tamperedRecords.studentQuestionResponses as Array<Record<string, unknown>>).push({
      id: "tamper-resp",
      requestHash: null,
      idempotencyKey: "tamper-key",
      questionId: shareQ.id,
      questionVersionId: shareV1.id,
      sourceAppearanceId: null,
      studentId: ws.stu1.id,
      classId: null,
      sessionId: null,
      occurredAt: "2099-06-01",
      submissionStatus: "submitted",
      assistLevel: "independent",
      outcome: "correct",
      classification: "independent_correct",
      initialAnswerText: "注入作答",
      initialImageAssetId: null,
      initialLocatorJson: null,
      promptsJson: "[]",
      revisedAnswerText: null,
      revisedImageAssetId: null,
      score: null,
      maxScore: null,
      aiDiagnosisJson: null,
      teacherComment: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await fs.writeFile(path.join(tamperDir, "records.json"), JSON.stringify(tamperedRecords, null, 2));

    const tamperVerify = await verifyQuestionBankBundle(tamperDir);
    expect(tamperVerify.ok).toBe(false);
    expect(tamperVerify.policyViolations.map((v) => v.reason)).toEqual(
      expect.arrayContaining([
        "unapproved_material_usage_scope",
        "non_null_origin_note",
        "non_empty_pages_json",
        "non_null_change_note",
        "student_response_asset",
        "student_response_records_present",
        "usage_session_id_present",
      ]),
    );

    const emptyTamper = await createEmptyMigratedDb("m22-tamper-db-");
    try {
      await expect(
        restoreQuestionBankBundle({
          bundleDir: tamperDir,
          mediaRoot: emptyTamper.mediaRoot,
          prismaClient: emptyTamper.prismaClient,
        }),
      ).rejects.toBeInstanceOf(QuestionBankBundleVerificationError);
      expect(await emptyTamper.prismaClient.question.count()).toBe(0);
      expect(await emptyTamper.prismaClient.sourceMaterial.count()).toBe(0);
    } finally {
      await emptyTamper.prismaClient.$disconnect();
    }

    // Legacy privacyMode is rejected
    const legacyManifest = { ...exported.manifest, privacyMode: "shareable_no_student_data" };
    await fs.writeFile(path.join(tamperDir, "manifest.json"), JSON.stringify(legacyManifest, null, 2));
    await expect(verifyQuestionBankBundle(tamperDir)).rejects.toThrow();

    // Reject shortlist without authorized_student_subset export
    await expect(
      exportQuestionBankBundle({
        targetDir: path.join(await makeTempDir("m22-sl-reject-"), "bundle"),
        includeShortlistSessionIds: [ws.futureSession.id],
      }),
    ).rejects.toThrow(/authorizedStudentIds/);

    // Reject if a question version on a shareable material references a response_crop asset
    const badQ = await prisma.question.create({ data: { subject: "chemistry", level: "L1" } });
    cleanup.questionIds.push(badQ.id);
    await prisma.questionVersion.create({
      data: {
        questionId: badQ.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "非法引用作答图",
        diagramAssetIdsJson: JSON.stringify([ws.stu1AssetId]),
        createdBy: "teacher",
      },
    });
    await prisma.questionSourceAppearance.create({
      data: {
        materialId: shareMaterial.id,
        questionId: badQ.id,
        locatorFingerprint: `m22-bad-${ws.suffix}`,
        questionNo: "99",
        pageStart: 1,
        pageEnd: 1,
        regionsJson: "[]",
      },
    });
    await expect(
      exportQuestionBankBundle({
        targetDir: path.join(await makeTempDir("m22-bad-asset-"), "bundle"),
        questionIds: [badQ.id],
      }),
    ).rejects.toThrow(/response_crop|non-question/);
  });

  it("enforces authorized_student_subset scope on authorized export and restore", async () => {
    const ws = await seedM22RichWorkspace();

    await expect(
      exportQuestionBankBundle({
        targetDir: path.join(await makeTempDir("m22-auth-missing-"), "bundle"),
        mode: "authorized_student_subset",
      }),
    ).rejects.toThrow(/authorizedStudentIds/);

    await expect(
      exportQuestionBankBundle({
        targetDir: path.join(await makeTempDir("m22-auth-empty-"), "bundle"),
        mode: "authorized_student_subset",
        authorizedStudentIds: [],
      }),
    ).rejects.toThrow(/authorizedStudentIds/);

    const authBundleDir = path.join(await makeTempDir("m22-auth-ok-"), "bundle");
    const exported = await exportQuestionBankBundle({
      targetDir: authBundleDir,
      mode: "authorized_student_subset",
      questionIds: [ws.parentQ.id, ws.adaptedQ.id],
      authorizedStudentIds: [ws.stu1.id],
      includeShortlistSessionIds: [ws.futureSession.id],
    });

    expect(exported.manifest.privacyMode).toBe("authorized_student_subset");
    expect(exported.manifest.counts.students).toBe(1);
    expect(exported.manifest.counts.studentQuestionResponses).toBe(1);
    expect(exported.manifest.counts.lessonQuestionShortlistItems).toBe(1);

    const manifestRaw = await fs.readFile(path.join(authBundleDir, "manifest.json"), "utf8");
    const recordsRaw = await fs.readFile(path.join(authBundleDir, "records.json"), "utf8");
    expect(recordsRaw).toContain(ws.stu1.id);
    expect(manifestRaw).toContain(ws.stu1AssetId);
    expect(recordsRaw).not.toContain(ws.stu2.id);
    expect(recordsRaw).not.toContain(ws.stu2.name);
    expect(recordsRaw).not.toContain("李四作答");
    expect(manifestRaw).not.toContain(ws.stu2AssetId);

    const empty = await createEmptyMigratedDb("m22-auth-restore-");
    try {
      await restoreQuestionBankBundle({
        bundleDir: authBundleDir,
        mediaRoot: empty.mediaRoot,
        prismaClient: empty.prismaClient,
      });
      expect(await empty.prismaClient.student.count()).toBe(1);
      expect(await empty.prismaClient.studentQuestionResponse.count()).toBe(1);
      expect(await empty.prismaClient.lessonQuestionShortlistItem.count()).toBe(1);
    } finally {
      await empty.prismaClient.$disconnect();
    }
  });

  it("restores private_local_backup into a brand-new empty DB after deleting sourceMediaRoot and preserves queryQuestions parity", async () => {
    const ws = await seedM22RichWorkspace();
    const sourceMediaRoot = process.env.STUDENT_TRACK_MEDIA_ROOT!;

    const queryFilters = {
      requiredTags: ["陌生情境", "信息提取", "价态推导"],
      excludedKnowledgeTags: ["硝酸根"],
      requireVerifiedPrerequisites: true,
      verificationMode: "teacher_only" as const,
    };
    const beforeQuery = await queryQuestions(queryFilters);
    expect(beforeQuery.total).toBe(1);
    expect(beforeQuery.items[0]?.questionId).toBe(ws.parentQ.id);
    expect(beforeQuery.excludedSummary.byKnowledgeExclusion).toBe(1);

    const bundleDir = path.join(await makeTempDir("m22-empty-restore-bundle-"), "bundle");
    const exported = await exportQuestionBankBundle({
      targetDir: bundleDir,
      mode: "private_local_backup",
      questionIds: [ws.adaptedQ.id, ws.excludedQ.id],
      mediaRoot: sourceMediaRoot,
    });
    expect(exported.manifest.privacyMode).toBe("private_local_backup");

    // Completely delete original sourceMediaRoot before restoring into empty DB
    await fs.rm(sourceMediaRoot, { recursive: true, force: true });
    await expect(fs.stat(sourceMediaRoot)).rejects.toThrow();

    const verified = await verifyQuestionBankBundle(bundleDir);
    expect(verified.ok).toBe(true);
    expect(verified.missingFiles).toEqual([]);
    expect(verified.policyViolations).toEqual([]);

    const empty = await createEmptyMigratedDb("m22-empty-db-");
    try {
      const firstRestore = await restoreQuestionBankBundle({
        bundleDir,
        mediaRoot: empty.mediaRoot,
        prismaClient: empty.prismaClient,
      });
      expect(firstRestore.privacyMode).toBe("private_local_backup");

      // Idempotent second restore should succeed without duplicate errors
      await restoreQuestionBankBundle({
        bundleDir,
        mediaRoot: empty.mediaRoot,
        prismaClient: empty.prismaClient,
      });

      // Verify exact byte equality of restored assets in targetMediaRoot
      const restoredDiagram = await empty.prismaClient.questionAsset.findUniqueOrThrow({
        where: { id: ws.diagramAsset.id },
      });
      const restoredDiagramBytes = await fs.readFile(
        path.join(empty.mediaRoot, ...restoredDiagram.relativeLocator.split("/")),
      );
      expect(restoredDiagramBytes.equals(ws.diagramBytes)).toBe(true);

      const restoredPdf = await empty.prismaClient.questionAsset.findUniqueOrThrow({
        where: { id: ws.pdfAsset.id },
      });
      const restoredPdfBytes = await fs.readFile(
        path.join(empty.mediaRoot, ...restoredPdf.relativeLocator.split("/")),
      );
      expect(restoredPdfBytes.equals(ws.pdfBytes)).toBe(true);

      const restoredMaterial = await empty.prismaClient.sourceMaterial.findUniqueOrThrow({
        where: { id: ws.material.id },
      });
      expect(restoredMaterial.usageScope).toBe("private_teaching");
      expect(restoredMaterial.originNote).toBe("私教备注-李老师私有档案");

      // Verify parentQuestionId lineage and AI -> Teacher annotation chain
      const restoredAdapted = await empty.prismaClient.question.findUniqueOrThrow({
        where: { id: ws.adaptedQ.id },
      });
      expect(restoredAdapted.parentQuestionId).toBe(ws.parentQ.id);

      const restoredAiAnn = await empty.prismaClient.questionAnnotation.findUniqueOrThrow({
        where: { id: ws.aiAnn.id },
      });
      const restoredTeacherAnn = await empty.prismaClient.questionAnnotation.findUniqueOrThrow({
        where: { id: ws.teacherAnn.id },
      });
      expect(restoredAiAnn.isActive).toBe(false);
      expect(restoredTeacherAnn.isActive).toBe(true);
      expect(restoredTeacherAnn.supersedesId).toBe(ws.aiAnn.id);

      // Verify zero student rows in private_local_backup restore
      expect(await empty.prismaClient.student.count()).toBe(0);
      expect(await empty.prismaClient.studentQuestionResponse.count()).toBe(0);

      // Execute hard-exclusion queryQuestions against the restored empty DB
      vi.resetModules();
      vi.doMock("@/lib/prisma", () => ({ prisma: empty.prismaClient }));
      const restoredResponseService = await import("@/services/question-response-service");
      const afterQuery = await restoredResponseService.queryQuestions(queryFilters);

      expect(afterQuery.total).toBe(beforeQuery.total);
      expect(afterQuery.excludedSummary).toEqual(beforeQuery.excludedSummary);
      expect(afterQuery.items.map((item) => item.questionId)).toEqual(
        beforeQuery.items.map((item) => item.questionId),
      );
      expect(afterQuery.items[0]?.selectionEvidence).toEqual(beforeQuery.items[0]?.selectionEvidence);
      expect(afterQuery.items[0]?.annotations).toEqual(beforeQuery.items[0]?.annotations);
      expect(afterQuery.items[0]?.currentVersion?.diagramAssetIds).toEqual(
        beforeQuery.items[0]?.currentVersion?.diagramAssetIds,
      );
    } finally {
      vi.doUnmock("@/lib/prisma");
      vi.resetModules();
      await empty.prismaClient.$disconnect();
    }
  });

  it("reports missing/corrupted/invalid asset files explicitly and writes zero partial DB rows on failure", async () => {
    const ws = await seedM22RichWorkspace();
    const bundleDir = path.join(await makeTempDir("m22-missing-bundle-"), "bundle");
    const exported = await exportQuestionBankBundle({
      targetDir: bundleDir,
      mode: "private_local_backup",
      questionIds: [ws.parentQ.id],
    });

    const diagramEntry = exported.manifest.assets.find((a) => a.assetId === ws.diagramAsset.id)!;
    expect(diagramEntry).toBeDefined();
    await fs.rm(path.join(bundleDir, ...diagramEntry.relativePath.split("/")));

    const verifyMissing = await verifyQuestionBankBundle(bundleDir);
    expect(verifyMissing.ok).toBe(false);
    expect(verifyMissing.missingFiles).toEqual([
      {
        assetId: diagramEntry.assetId,
        relativePath: diagramEntry.relativePath,
        expectedSha256: diagramEntry.sha256,
        reason: "missing",
      },
    ]);

    const empty = await createEmptyMigratedDb("m22-missing-db-");
    try {
      let caught: unknown;
      try {
        await restoreQuestionBankBundle({
          bundleDir,
          mediaRoot: empty.mediaRoot,
          prismaClient: empty.prismaClient,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(QuestionBankBundleVerificationError);
      const err = caught as QuestionBankBundleVerificationError;
      expect(err.message).toContain(diagramEntry.assetId);
      expect(err.message).toContain(diagramEntry.relativePath);
      expect(err.missingFiles).toHaveLength(1);

      // Zero partial DB rows written
      expect(await empty.prismaClient.questionAsset.count()).toBe(0);
      expect(await empty.prismaClient.sourceMaterial.count()).toBe(0);
      expect(await empty.prismaClient.question.count()).toBe(0);
      expect(await empty.prismaClient.questionVersion.count()).toBe(0);
    } finally {
      await empty.prismaClient.$disconnect();
    }

    // CLI args parsing: default shareable_approved + explicit private_local_backup + verify exit code
    expect(parseBundleArgs(["export", bundleDir, "--question-ids", "q1,q2"])).toEqual({
      op: "export",
      dir: bundleDir,
      mode: "shareable_approved",
      questionIds: ["q1", "q2"],
    });
    expect(parseBundleArgs(["export", bundleDir, "--mode", "private_local_backup", "--question-ids", "q1"])).toEqual({
      op: "export",
      dir: bundleDir,
      mode: "private_local_backup",
      questionIds: ["q1"],
    });
    const exitCode = await runBundleCli(["verify", bundleDir]);
    expect(exitCode).toBe(1);

    // Check sha256_mismatch and invalid_path detection
    const cropEntry = exported.manifest.assets.find((a) => a.assetId === ws.cropAsset.id)!;
    await fs.writeFile(path.join(bundleDir, ...cropEntry.relativePath.split("/")), Buffer.from("corrupted"));
    const tamperedManifest = {
      ...exported.manifest,
      assets: exported.manifest.assets.map((a) =>
        a.assetId === ws.pageAsset.id ? { ...a, relativePath: "../outside/evil.png" } : a,
      ),
    };
    await fs.writeFile(path.join(bundleDir, "manifest.json"), JSON.stringify(tamperedManifest, null, 2));

    const verifyMulti = await verifyQuestionBankBundle(bundleDir);
    expect(verifyMulti.ok).toBe(false);
    expect(verifyMulti.missingFiles.map((m) => ({ assetId: m.assetId, reason: m.reason }))).toEqual(
      expect.arrayContaining([
        { assetId: ws.diagramAsset.id, reason: "missing" },
        { assetId: ws.cropAsset.id, reason: "sha256_mismatch" },
        { assetId: ws.pageAsset.id, reason: "invalid_path" },
      ]),
    );
  });

  it("rejects non-empty or non-directory bundle export targets and preserves existing private backup files", async () => {
    const ws = await seedM22RichWorkspace();

    const sharePdfBytes = Buffer.from(`%PDF-1.4 shareable-dir-guard-${ws.suffix}`);
    const sharePdfAsset = await storeQuestionAsset(sharePdfBytes, "source_material", "application/pdf");
    cleanup.assetIds.push(sharePdfAsset.id);
    const shareMaterial = await prisma.sourceMaterial.create({
      data: {
        sha256: createHash("sha256").update(sharePdfBytes).digest("hex"),
        title: `公开目录守卫卷-${ws.suffix}`,
        sourceKind: "pdf",
        fileAssetId: sharePdfAsset.id,
        mimeType: "application/pdf",
        pageCount: 1,
        usageScope: "shareable",
        pagesJson: "[]",
      },
    });
    cleanup.materialIds.push(shareMaterial.id);
    const shareQ = await prisma.question.create({
      data: { subject: "chemistry", level: "L2", analysisStatus: "complete" },
    });
    cleanup.questionIds.push(shareQ.id);
    const shareV1 = await prisma.questionVersion.create({
      data: {
        questionId: shareQ.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        stemText: "空目录校验题目",
        optionsJson: "[]",
        createdBy: "teacher",
        changeNote: "不应该出现在 shareable 包内",
      },
    });
    await prisma.question.update({ where: { id: shareQ.id }, data: { currentVersionId: shareV1.id } });
    await prisma.questionSourceAppearance.create({
      data: {
        materialId: shareMaterial.id,
        questionId: shareQ.id,
        locatorFingerprint: `m22-dir-guard-${ws.suffix}`,
        questionNo: "1",
        pageStart: 1,
        pageEnd: 1,
        regionsJson: "[]",
      },
    });

    // Reject file target path (not a directory)
    const fileTarget = path.join(await makeTempDir("m22-file-target-"), "not-a-dir.txt");
    await fs.writeFile(fileTarget, "keep-me");
    await expect(
      exportQuestionBankBundle({
        targetDir: fileTarget,
        mode: "shareable_approved",
        questionIds: [shareQ.id],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await fs.readFile(fileTarget, "utf8")).toBe("keep-me");

    // Export private_local_backup into dir X -> attempt shareable_approved into same dir X
    const sharedDir = await makeTempDir("m22-non-empty-dir-");
    await exportQuestionBankBundle({
      targetDir: sharedDir,
      mode: "private_local_backup",
      questionIds: [ws.parentQ.id],
    });
    const manifestBefore = await fs.readFile(path.join(sharedDir, "manifest.json"), "utf8");
    const recordsBefore = await fs.readFile(path.join(sharedDir, "records.json"), "utf8");

    let conflictErr: unknown;
    try {
      await exportQuestionBankBundle({
        targetDir: sharedDir,
        mode: "shareable_approved",
        questionIds: [shareQ.id],
      });
    } catch (error) {
      conflictErr = error;
    }
    expect(conflictErr).toBeInstanceOf(ServiceError);
    expect((conflictErr as ServiceError).status).toBe(409);
    expect((conflictErr as ServiceError).message).toContain("非空");

    // Existing private backup files in dir X remain completely intact
    expect(await fs.readFile(path.join(sharedDir, "manifest.json"), "utf8")).toBe(manifestBefore);
    expect(await fs.readFile(path.join(sharedDir, "records.json"), "utf8")).toBe(recordsBefore);
    expect((await verifyQuestionBankBundle(sharedDir)).ok).toBe(true);
  });
});
