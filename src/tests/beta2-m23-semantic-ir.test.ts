import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { sqliteFileUrl } from "@/lib/sqlite-file-url";
import { runAgentOperation } from "@/services/agent-workflow-service";
import { bankWordForTargets, exportSessionShortlistWord } from "@/services/bank-word";
import {
  exportQuestionBankBundle,
  restoreQuestionBankBundle,
  verifyQuestionBankBundle,
} from "@/services/question-asset-bundle-service";
import {
  ensureBmpDisplayDerivative,
  findDisplayDerivativeForAsset,
  readQuestionAsset,
  storeQuestionAsset,
} from "@/services/question-asset-storage";
import {
  addQuestionAnnotation,
  batchAnnotateQuestions,
  confirmQuestionAnnotation,
  reviseQuestionVersion,
} from "@/services/question-capture-service";
import {
  getQuestionDetail,
  getSessionQuestionShortlist,
  queryQuestions,
  recordQuestionResponses,
  shortlistQuestionForSession,
} from "@/services/question-response-service";
import { studentMediaRoot } from "@/services/student-media-storage";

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

function makeValidBmpBuffer(width = 8, height = 8): Buffer {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(pixelBytes, 34);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const off = 54 + y * rowSize + x * 3;
      buf[off] = 40;
      buf[off + 1] = 120;
      buf[off + 2] = 210;
    }
  }
  return buf;
}

function listZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65_557); i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid ZIP buffer");
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();
  let cursor = cdOffset;
  while (cursor < cdOffset + cdSize) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compressed = zipBuf.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 0 ? compressed : zlib.inflateRawSync(compressed));
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function createEmptyMigratedDb(prefix: string) {
  const root = await makeTempDir(prefix);
  const dbPath = path.join(root, "empty.db");
  const mediaRoot = path.join(root, "student-media");
  await fs.writeFile(dbPath, Buffer.alloc(0), { mode: 0o600 });
  const prismaCli = path.join(process.cwd(), "node_modules", "prisma", "build", "index.js");
  const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: sqliteFileUrl(dbPath) },
    encoding: "utf8",
  });
  if (migrate.status !== 0) {
    throw new Error(`migrate deploy failed: ${migrate.stderr || migrate.stdout}`);
  }
  const adapter = new PrismaLibSql({ url: sqliteFileUrl(dbPath) });
  return { dbPath, prismaClient: new PrismaClient({ adapter }), mediaRoot };
}

beforeEach(async () => {
  tempRoots = [];
  cleanup.questionIds = [];
  cleanup.materialIds = [];
  cleanup.studentIds = [];
  cleanup.semesterIds = [];
  cleanup.assetIds = [];
  const runtimeRoot = await makeTempDir("student-track-m23-rt-");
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

async function seedChemistryMaterial(title: string, suffix: string, usageScope = "private_teaching") {
  const bytes = Buffer.from(`%PDF-1.4 ${title}-${suffix}`);
  const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
  cleanup.assetIds.push(asset.id);
  const material = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      title,
      sourceKind: "pdf",
      fileAssetId: asset.id,
      mimeType: "application/pdf",
      pageCount: 2,
      usageScope,
    },
  });
  cleanup.materialIds.push(material.id);
  return material;
}

async function seedChemistryQuestion(opts: {
  materialId: string;
  questionNo: string;
  sharedStemText?: string | null;
  stemText: string;
  options?: string[];
  answerText?: string | null;
  analysisText?: string | null;
  analysisStatus?: "complete" | "pending_supplement";
  originalImageAssetId?: string | null;
  diagramAssetIds?: string[];
  pageStart?: number;
  pageEnd?: number;
  hasCrossPage?: boolean;
}) {
  const analysisStatus = opts.analysisStatus ?? "complete";
  const q = await prisma.question.create({
    data: { subject: "chemistry", level: "L2", analysisStatus },
  });
  const v = await prisma.questionVersion.create({
    data: {
      questionId: q.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      sharedStemText: opts.sharedStemText ?? null,
      stemText: opts.stemText,
      optionsJson: JSON.stringify(opts.options ?? []),
      answerText: opts.answerText ?? "B",
      analysisText: opts.analysisText ?? "合成解析",
      analysisStatus,
      originalImageAssetId: opts.originalImageAssetId ?? null,
      diagramAssetIdsJson: JSON.stringify(opts.diagramAssetIds ?? []),
      createdBy: "teacher",
    },
  });
  await prisma.question.update({ where: { id: q.id }, data: { currentVersionId: v.id } });
  await prisma.questionSourceAppearance.create({
    data: {
      materialId: opts.materialId,
      questionId: q.id,
      locatorFingerprint: `m23-${opts.materialId}-${opts.questionNo}`,
      questionNo: opts.questionNo,
      pageStart: opts.pageStart ?? 1,
      pageEnd: opts.pageEnd ?? (opts.hasCrossPage ? 2 : 1),
      hasCrossPage: Boolean(opts.hasCrossPage),
      hasSharedStem: Boolean(opts.sharedStemText),
      regionsJson: JSON.stringify([{ page: 1, x: 10, y: 10, w: 100, h: 60 }]),
    },
  });
  cleanup.questionIds.push(q.id);
  return { q, v };
}

describe("M2.3 semantic IR, BMP display derivative, 3-tier prerequisite check, and tiered reading", () => {
  it("preserves LaTeX/mhchem, tables, shared stem, and cross-page info in L2 without KaTeX DOM", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("高三化学反应原理", suffix);
    const { q, v } = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "12",
      sharedStemText: "已知 $H_2SO_4$ 与 $\\ce{Fe^{3+}}$、$\\ce{SO_4^{2-}}$ 体系在加热条件下发生转化：$2Fe^{3+} + SO_2 + 2H_2O \\xrightarrow{\\Delta} 2Fe^{2+} + SO_4^{2-} + 4H^+$。",
      stemText: "结合下表实验现象判断：\n| 物质 | 试剂 | 现象 |\n| --- | --- | --- |\n| $Fe^{3+}$ | $KSCN$ | 溶液变红 |\n| $SO_4^{2-}$ | $BaCl_2$ | 白色沉淀 |",
      options: ["A. $Fe^{3+}$ 作还原剂", "B. $SO_2$ 被氧化为 $SO_4^{2-}$"],
      answerText: "B",
      analysisText: "依据 $\\xrightarrow{\\Delta}$ 反应，$Fe^{3+}$ 得电子。SECRET_ANALYSIS_TEXT",
      pageStart: 1,
      pageEnd: 2,
      hasCrossPage: true,
    });

    await addQuestionAnnotation({
      questionId: q.id,
      questionVersionId: v.id,
      dimension: "prerequisite_knowledge",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: q.id,
      dimension: "prerequisite_check",
      tag: "checked_with_prerequisites",
      source: "teacher",
    });

    const detailL2 = await getQuestionDetail(q.id, { detailLevel: "L2" });
    expect(detailL2.detailLevel).toBe("L2");
    const proj = detailL2.projection as {
      compactText: string;
      appearancesSummary: string[];
      semanticBlocks: Array<{ kind: string; headers?: string[]; rows?: string[][] }>;
      tables: Array<{ headers: string[]; rows: string[][] }>;
      answerText?: string;
      analysisText?: string;
    };

    expect(proj.appearancesSummary[0]).toContain("[cross-page]");
    expect(proj.tables).toHaveLength(1);
    expect(proj.tables[0]!.headers).toEqual(["物质", "试剂", "现象"]);
    expect(proj.tables[0]!.rows).toEqual([
      ["$Fe^{3+}$", "$KSCN$", "溶液变红"],
      ["$SO_4^{2-}$", "$BaCl_2$", "白色沉淀"],
    ]);
    expect(proj.compactText).toContain("Fe^{3+}");
    expect(proj.compactText).toContain("SO_4^{2-}");
    expect(proj.compactText).toContain("H_2SO_4");
    expect(proj.compactText).toContain("\\xrightarrow{\\Delta}");
    expect(proj.compactText).toContain("\\ce{Fe^{3+}}");
    expect(proj.compactText).not.toMatch(/class="katex"|<span|<math/i);
    expect(proj.answerText).toBeUndefined();
    expect(proj.analysisText).toBeUndefined();
    expect(proj.compactText).not.toContain("SECRET_ANALYSIS_TEXT");
  });

  it("handles BMP display_derivative, corrupt BMP fallback, Word export, and pinnedVersionId", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `m23-sem-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({ data: { semesterId: sem.id, code: `M23-${suffix}`, name: "M23班" } });
    const session = await prisma.classSession.create({
      data: { code: `20990701${suffix.slice(0, 4)}01`, semesterId: sem.id, semesterNumber: 1, lessonNumber: 1, date: "2099-07-01", classId: klass.id },
    });

    const bmpBytes = makeValidBmpBuffer(12, 10);
    const bmpAsset = await storeQuestionAsset(bmpBytes, "diagram_crop", "image/bmp");
    const corruptBmpAsset = await storeQuestionAsset(Buffer.from("BMcorrupt-bmp-payload"), "diagram_crop", "image/x-ms-bmp");
    cleanup.assetIds.push(bmpAsset.id, corruptBmpAsset.id);

    const first = await ensureBmpDisplayDerivative(bmpAsset.id);
    expect(first.status).toBe("ready");
    if (first.status !== "ready") throw new Error("expected ready");
    expect(first.created).toBe(true);
    expect(first.derivativeAsset.assetKind).toBe("display_derivative");
    expect(first.derivativeAsset.mimeType).toBe("image/png");
    expect(first.derivativeAsset.derivedFromAssetId).toBe(bmpAsset.id);
    expect(first.derivativeAsset.derivationMeta).toMatchObject({
      sourceSha256: bmpAsset.sha256,
      sourceMimeType: "image/bmp",
      deterministic: true,
    });
    cleanup.assetIds.push(first.derivativeAsset.id);

    const second = await ensureBmpDisplayDerivative(bmpAsset.id);
    expect(second.status).toBe("ready");
    if (second.status !== "ready") throw new Error("expected ready");
    expect(second.created).toBe(false);
    expect(second.derivativeAsset.id).toBe(first.derivativeAsset.id);

    const found = await findDisplayDerivativeForAsset(bmpAsset.id);
    expect(found?.asset.id).toBe(first.derivativeAsset.id);

    const corruptRes = await ensureBmpDisplayDerivative(corruptBmpAsset.id);
    expect(corruptRes.status).toBe("missing");
    const origCorrupt = await readQuestionAsset(corruptBmpAsset.id);
    expect(origCorrupt.buffer.toString("ascii")).toContain("BMcorrupt");

    const mat = await seedChemistryMaterial("BMP实验题卷", suffix);
    const { q, v } = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "1",
      stemText: "v1题干：观察实验装置图并写出 $Cu + 2H_2SO_4(\\text{浓}) \\xrightarrow{\\Delta} CuSO_4 + SO_2\\uparrow + 2H_2O$ 现象",
      answerText: "UNIQUE_ANSWER_991",
      analysisText: "UNIQUE_ANALYSIS_992",
      diagramAssetIds: [bmpAsset.id],
    });

    await shortlistQuestionForSession({
      targetSessionId: session.id,
      questionId: q.id,
      pinnedVersionId: v.id,
    });

    await reviseQuestionVersion({
      questionId: q.id,
      expectedVersionId: v.id,
      changeKind: "content_revision",
      stemText: "v2修订题干：不应该出现在已锁定v1的清单导出中",
      createdBy: "teacher",
    });

    const shortlist = await getSessionQuestionShortlist(session.id);
    expect(shortlist.items[0]!.question.stemText).toContain("v1题干");

    const studentDocx = await exportSessionShortlistWord(session.id, "student");
    const studentEntries = listZipEntries(studentDocx);
    const studentDocXml = studentEntries.get("word/document.xml")!.toString("utf8");
    expect(studentDocXml).toContain("v1题干");
    expect(studentDocXml).not.toContain("v2修订题干");
    expect(studentDocXml).not.toContain("UNIQUE_ANSWER_991");
    expect(studentDocXml).not.toContain("UNIQUE_ANALYSIS_992");
    expect(studentDocXml).not.toContain("【答案】");
    expect(studentDocXml).not.toContain("[ANSWER]");
    expect(Array.from(studentEntries.keys()).some((k) => k.startsWith("word/media/") && k.endsWith(".png"))).toBe(true);

    const teacherDocx = await bankWordForTargets({
      mode: "teacher",
      targets: [{ questionId: q.id, versionId: v.id }],
    });
    const teacherDocXml = listZipEntries(teacherDocx).get("word/document.xml")!.toString("utf8");
    expect(teacherDocXml).toContain("UNIQUE_ANSWER_991");
    expect(teacherDocXml).toContain("UNIQUE_ANALYSIS_992");
  });

  it("roundtrips semantic blocks, version-bound annotations, BMP original, and PNG display_derivative via shareable bundle", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("公开教研题卷", suffix, "shareable");
    const bmpAsset = await storeQuestionAsset(makeValidBmpBuffer(10, 10), "diagram_crop", "image/bmp");
    cleanup.assetIds.push(bmpAsset.id);
    const deriv = await ensureBmpDisplayDerivative(bmpAsset.id);
    expect(deriv.status).toBe("ready");
    if (deriv.status !== "ready") throw new Error("expected derivative");
    cleanup.assetIds.push(deriv.derivativeAsset.id);

    const { q, v } = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "5",
      stemText: "根据装置图分析：\n| 步骤 | 试剂 |\n| --- | --- |\n| 1 | $NaOH$ |",
      diagramAssetIds: [bmpAsset.id],
    });
    await addQuestionAnnotation({
      questionId: q.id,
      questionVersionId: v.id,
      dimension: "image_semantics",
      tag: "verified_diagram",
      targetPart: bmpAsset.id,
      description: "烧瓶与冷凝管回流装置",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: q.id,
      questionVersionId: v.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "teacher",
    });

    const bundleDir = path.join(await makeTempDir("m23-shareable-"), "bundle");
    const exported = await exportQuestionBankBundle({
      targetDir: bundleDir,
      mode: "shareable_approved",
      questionIds: [q.id],
      mediaRoot: studentMediaRoot(),
    });
    expect(exported.manifest.counts.assets).toBeGreaterThanOrEqual(3);
    const verified = await verifyQuestionBankBundle(bundleDir);
    expect(verified.ok).toBe(true);

    const empty = await createEmptyMigratedDb("m23-restore-");
    try {
      await restoreQuestionBankBundle({
        bundleDir,
        mediaRoot: empty.mediaRoot,
        prismaClient: empty.prismaClient,
      });

      const restoredDeriv = await empty.prismaClient.questionAsset.findUniqueOrThrow({
        where: { id: deriv.derivativeAsset.id },
      });
      expect(restoredDeriv.assetKind).toBe("display_derivative");
      expect(restoredDeriv.derivedFromAssetId).toBe(bmpAsset.id);

      const restoredAnns = await empty.prismaClient.questionAnnotation.findMany({
        where: { questionId: q.id },
      });
      expect(restoredAnns.every((a) => a.questionVersionId === v.id)).toBe(true);

      vi.resetModules();
      vi.doMock("@/lib/prisma", () => ({ prisma: empty.prismaClient }));
      const restoredSvc = await import("@/services/question-response-service");
      const detailL2 = await restoredSvc.getQuestionDetail(q.id, { detailLevel: "L2" });
      const proj = detailL2.projection as {
        verificationTier: string;
        imageRefs: Array<{
          assetId: string;
          displayDerivativeAssetId: string | null;
          displayDerivativeStatus: string;
          semanticVerificationStatus: string;
          semanticDescription: string | null;
        }>;
        tables: Array<{ headers: string[] }>;
      };
      expect(proj.verificationTier).toBe("teacher_verified");
      expect(proj.tables).toHaveLength(1);
      expect(proj.imageRefs[0]).toMatchObject({
        assetId: bmpAsset.id,
        displayDerivativeAssetId: deriv.derivativeAsset.id,
        displayDerivativeStatus: "ready",
        semanticVerificationStatus: "teacher_verified",
        semanticDescription: "烧瓶与冷凝管回流装置",
      });
    } finally {
      vi.doUnmock("@/lib/prisma");
      vi.resetModules();
      await empty.prismaClient.$disconnect();
    }
  });

  it("enforces all 5 reviewer counterexamples for 3-tier prerequisite verification", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("前置校验反例集", suffix);
    const diagram1 = await storeQuestionAsset(makeValidBmpBuffer(6, 6), "diagram_crop", "image/bmp");
    const diagram2 = await storeQuestionAsset(makeValidBmpBuffer(6, 6), "diagram_crop", "image/bmp");
    cleanup.assetIds.push(diagram1.id, diagram2.id);

    // 1a. Unresolved [FORMULA] with prerequisite_check -> forced unverified
    const qFormula = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "1",
      stemText: "氧化还原反应：[FORMULA] 生成 $Fe^{3+}$",
    });
    await addQuestionAnnotation({
      questionId: qFormula.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qFormula.q.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "teacher",
    });

    // 1b. Unverified critical diagram with prerequisite_check -> forced unverified
    const qUnverifiedDiagram = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "2",
      stemText: "氧化还原图示分析题",
      diagramAssetIds: [diagram1.id],
    });
    await addQuestionAnnotation({
      questionId: qUnverifiedDiagram.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qUnverifiedDiagram.q.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "teacher",
    });

    // 2. Single prerequisite_knowledge WITHOUT whole-question prerequisite_check -> unverified
    const qSingleTag = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "3",
      stemText: "氧化还原单标签未整题核查",
    });
    await addQuestionAnnotation({
      questionId: qSingleTag.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qSingleTag.q.id,
      dimension: "prerequisite_knowledge",
      tag: "元素周期律",
      source: "teacher",
    });

    // 3a. Complete ai_checked (checked_with_prerequisites)
    const qAiWith = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "4",
      stemText: "氧化还原 AI 核查（有前置）",
    });
    await addQuestionAnnotation({
      questionId: qAiWith.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qAiWith.q.id,
      dimension: "prerequisite_knowledge",
      tag: "原子结构",
      source: "ai",
    });
    await addQuestionAnnotation({
      questionId: qAiWith.q.id,
      dimension: "prerequisite_check",
      tag: "checked_with_prerequisites",
      source: "ai",
    });

    // 3b. Complete ai_checked (checked_none)
    const qAiNone = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "5",
      stemText: "氧化还原 AI 核查（无前置）",
    });
    await addQuestionAnnotation({
      questionId: qAiNone.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qAiNone.q.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "ai",
    });

    // 4. teacher_verified with verified diagram
    const qTeacher = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "6",
      stemText: "氧化还原教师确认题（含图）",
      diagramAssetIds: [diagram2.id],
    });
    await addQuestionAnnotation({
      questionId: qTeacher.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qTeacher.q.id,
      dimension: "image_semantics",
      tag: "verified_diagram",
      targetPart: diagram2.id,
      description: "原电池双液盐桥示意图",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qTeacher.q.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "teacher",
    });

    // 5. Revised version invalidates v1 prerequisite_check -> stale_version_check
    const qRevised = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "7",
      stemText: "氧化还原修订失效测试 v1",
    });
    await addQuestionAnnotation({
      questionId: qRevised.q.id,
      dimension: "capability",
      tag: "氧化还原",
      source: "teacher",
    });
    await addQuestionAnnotation({
      questionId: qRevised.q.id,
      questionVersionId: qRevised.v.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "teacher",
    });
    await reviseQuestionVersion({
      questionId: qRevised.q.id,
      expectedVersionId: qRevised.v.id,
      changeKind: "content_revision",
      stemText: "氧化还原修订失效测试 v2（引入新条件）",
      createdBy: "teacher",
    });

    const anyActiveRes = await queryQuestions({
      materialIds: [mat.id],
      requiredTags: ["氧化还原"],
      requireVerifiedPrerequisites: true,
      verificationMode: "any_active",
    });

    expect(anyActiveRes.items.map((i) => i.questionId).sort()).toEqual(
      [qAiWith.q.id, qAiNone.q.id, qTeacher.q.id].sort(),
    );
    const aiWithItem = anyActiveRes.items.find((i) => i.questionId === qAiWith.q.id)!;
    expect(aiWithItem.selectionEvidence.verificationTier).toBe("ai_checked");
    expect(aiWithItem.selectionEvidence.verificationBasis?.note).toContain("仅供参考");

    const unverifiedById = new Map(anyActiveRes.unverifiedQuestions.map((u) => [u.questionId, u]));
    expect(unverifiedById.get(qFormula.q.id)?.reason).toBe("unresolved_formula");
    expect(unverifiedById.get(qUnverifiedDiagram.q.id)?.reason).toBe("unverified_critical_diagram");
    expect(unverifiedById.get(qSingleTag.q.id)?.reason).toBe("missing_prerequisite_check");
    expect(unverifiedById.get(qRevised.q.id)?.reason).toBe("stale_version_check");

    const teacherOnlyRes = await queryQuestions({
      materialIds: [mat.id],
      requiredTags: ["氧化还原"],
      requireVerifiedPrerequisites: true,
      verificationMode: "teacher_only",
    });
    expect(teacherOnlyRes.items.map((i) => i.questionId)).toEqual([qTeacher.q.id]);
    const teacherUnverifiedById = new Map(
      teacherOnlyRes.unverifiedQuestions.map((u) => [u.questionId, u]),
    );
    expect(teacherUnverifiedById.get(qAiWith.q.id)?.reason).toBe("missing_teacher_verification");
    expect(teacherUnverifiedById.get(qAiNone.q.id)?.reason).toBe("missing_teacher_verification");
  });

  it("measures token/char/byte reductions across L0/L1/L2 vs L3 raw JSON on 10-response 3-version question", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("Token基准对比试卷", suffix);
    const { q, v: v1 } = await seedChemistryQuestion({
      materialId: mat.id,
      questionNo: "18",
      sharedStemText: "工业制备高纯 $\\ce{FeSO_4\\cdot 7H_2O}$ 流程涉及酸溶、氧化除杂与重结晶。",
      stemText: "已知溶液含 $Fe^{2+}$、$Fe^{3+}$、$SO_4^{2-}$，结合下表判断：\n| 离子 | 沉淀pH范围 | 检验试剂 |\n| --- | --- | --- |\n| $Fe^{3+}$ | $2.2\\sim 3.5$ | $KSCN$ |\n| $Fe^{2+}$ | $7.0\\sim 9.0$ | $K_3[Fe(CN)_6]$ |",
      options: [
        "A. 加入 $H_2O_2$ 将 $Fe^{2+}$ 全部氧化",
        "B. 控制 pH 在 $3.5\\sim 7.0$ 除去 $Fe^{3+}$",
        "C. 直接蒸发至干得到纯净晶体",
        "D. 用 $BaCl_2$ 检验是否含 $Fe^{2+}$",
      ],
      answerText: "B",
      analysisText: "调节 pH 至 $3.5\\sim 7.0$ 使 $Fe^{3+}$ 水解沉淀完全而 $Fe^{2+}$ 保留，需隔绝空气防止氧化。",
    });

    const rev2 = await reviseQuestionVersion({
      questionId: q.id,
      expectedVersionId: v1.id,
      changeKind: "ocr_correction",
      stemText: "已知溶液含 $Fe^{2+}$、$Fe^{3+}$、$SO_4^{2-}$，结合下表判断（v2校对）：\n| 离子 | 沉淀pH范围 | 检验试剂 |\n| --- | --- | --- |\n| $Fe^{3+}$ | $2.2\\sim 3.5$ | $KSCN$ |\n| $Fe^{2+}$ | $7.0\\sim 9.0$ | $K_3[Fe(CN)_6]$ |",
      createdBy: "teacher",
    });
    const rev3 = await reviseQuestionVersion({
      questionId: q.id,
      expectedVersionId: rev2.version.id,
      changeKind: "content_revision",
      stemText: "已知溶液含 $Fe^{2+}$、$Fe^{3+}$、$SO_4^{2-}$，结合下表判断（v3终稿）：\n| 离子 | 沉淀pH范围 | 检验试剂 |\n| --- | --- | --- |\n| $Fe^{3+}$ | $2.2\\sim 3.5$ | $KSCN$ |\n| $Fe^{2+}$ | $7.0\\sim 9.0$ | $K_3[Fe(CN)_6]$ |",
      createdBy: "teacher",
    });

    await runAgentOperation(AgentOperationSchema.parse({
      operation: "annotate_question",
      questionId: q.id,
      dimension: "prerequisite_check",
      tag: "checked_none",
      source: "ai",
    }));

    const studentIds: string[] = [];
    for (let idx = 0; idx < 10; idx += 1) {
      const stu = await prisma.student.create({
        data: { name: `测试学生${idx + 1}`, studentId: `m23-tok-${suffix}-${idx}`, gender: idx % 2 === 0 ? "男" : "女" },
      });
      studentIds.push(stu.id);
      cleanup.studentIds.push(stu.id);
    }

    await recordQuestionResponses(
      studentIds.map((studentId, idx) => ({
        idempotencyKey: `m23-tok-resp-${suffix}-${idx}`,
        questionId: q.id,
        questionVersionId: rev3.version.id,
        studentId,
        occurredAt: "2099-07-02",
        submissionStatus: "submitted" as const,
        assistLevel: idx % 2 === 0 ? ("independent" as const) : ("prompted" as const),
        outcome: idx % 3 === 0 ? ("correct" as const) : ("wrong" as const),
        initialAnswerText: `学生${idx + 1}初答：选A或B，理由是氧化还原和pH调控。`,
        prompts: idx % 2 === 0 ? [] : [{ step: 1, promptText: "先看Fe3+完全沉淀的pH上限" }],
        revisedAnswerText: idx % 2 === 0 ? null : "修正后选B，pH控制3.5-7.0",
        aiDiagnosis: { misconception: "混淆氧化剂与调pH试剂", confidence: 0.88 },
        teacherComment: `教师评语${idx + 1}：注意离子水解沉淀pH边界。`,
      })),
    );

    const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);
    const measure = (payload: unknown) => {
      const json = JSON.stringify(payload);
      return {
        chars: json.length,
        bytes: Buffer.byteLength(json, "utf8"),
        estTokens: estimateTokens(json),
      };
    };

    const resL0 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_detail",
      questionId: q.id,
      detailLevel: "L0",
    }));
    const resL1 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_detail",
      questionId: q.id,
      detailLevel: "L1",
    }));
    const resL2 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_detail",
      questionId: q.id,
      detailLevel: "L2",
    }));
    const resL3 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "get_question_detail",
      questionId: q.id,
      detailLevel: "L3",
    }));

    const m0 = measure(resL0.resource);
    const m1 = measure(resL1.resource);
    const m2 = measure(resL2.resource);
    const m3 = measure(resL3.resource);

    const red0 = Math.round((1 - m0.estTokens / m3.estTokens) * 1000) / 10;
    const red1 = Math.round((1 - m1.estTokens / m3.estTokens) * 1000) / 10;
    const red2 = Math.round((1 - m2.estTokens / m3.estTokens) * 1000) / 10;

    console.log(
      `[M2.3 Size Benchmark] L3_raw=${m3.chars}chars/${m3.bytes}B/estimatedTokens(~chars/3.5, not tokenizer-measured)=${m3.estTokens} | `
      + `L2=${m2.chars}chars/${m2.bytes}B/estimatedTokens(~chars/3.5)=${m2.estTokens} (-${red2}%) | `
      + `L1=${m1.chars}chars/${m1.bytes}B/estimatedTokens(~chars/3.5)=${m1.estTokens} (-${red1}%) | `
      + `L0=${m0.chars}chars/${m0.bytes}B/estimatedTokens(~chars/3.5)=${m0.estTokens} (-${red0}%)`,
    );

    expect(red0).toBeGreaterThanOrEqual(85);
    expect(red1).toBeGreaterThanOrEqual(75);
    expect(red2).toBeGreaterThanOrEqual(50);

    const queryL1 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      materialIds: [mat.id],
      detailLevel: "L1",
    }));
    const queryL3 = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      materialIds: [mat.id],
      detailLevel: "L3",
    }));
    const qm1 = measure(queryL1.resource);
    const qm3 = measure(queryL3.resource);
    const qRed1 = Math.round((1 - qm1.estTokens / qm3.estTokens) * 1000) / 10;
    console.log(
      `[M2.3 Query Benchmark] L3_raw=${qm3.chars}chars/${qm3.bytes}B/estimatedTokens(~chars/3.5, not tokenizer-measured)=${qm3.estTokens} | `
      + `L1=${qm1.chars}chars/${qm1.bytes}B/estimatedTokens(~chars/3.5)=${qm1.estTokens} (-${qRed1}%)`,
    );
    expect(qRed1).toBeGreaterThanOrEqual(75);
  });

  it("closes P1-1 bypasses: strict flags, empty diagram desc, dangling assets, image-based prompts, conflicts, and teacher_only mix", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("P1-1反例核验卷", suffix);
    const diagValid = await storeQuestionAsset(makeValidBmpBuffer(6, 6), "diagram_crop", "image/bmp");
    const diagEmptyDesc = await storeQuestionAsset(makeValidBmpBuffer(6, 6), "diagram_crop", "image/bmp");
    const diagDecorative = await storeQuestionAsset(makeValidBmpBuffer(6, 6), "diagram_crop", "image/bmp");
    const origImgPrompt = await storeQuestionAsset(makeValidBmpBuffer(8, 8), "question_crop", "image/bmp");
    const origImgVerified = await storeQuestionAsset(makeValidBmpBuffer(8, 8), "question_crop", "image/bmp");
    const origImgProvenance = await storeQuestionAsset(makeValidBmpBuffer(8, 8), "question_crop", "image/bmp");
    cleanup.assetIds.push(diagValid.id, diagEmptyDesc.id, diagDecorative.id, origImgPrompt.id, origImgVerified.id, origImgProvenance.id);

    // 1) Bypass attempts must reject with 400
    await expect(
      queryQuestions({ excludedKnowledgeTags: ["电化学"], requireVerifiedPrerequisites: false }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      queryQuestions({ verificationMode: "teacher_only", requireVerifiedPrerequisites: false }),
    ).rejects.toMatchObject({ status: 400 });

    // 2) verified_diagram with whitespace description -> unverified; decorative_diagram without description -> eligible
    const qEmptyDesc = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "1", stemText: "空白图注题", diagramAssetIds: [diagEmptyDesc.id],
    });
    await addQuestionAnnotation({ questionId: qEmptyDesc.q.id, dimension: "image_semantics", tag: "verified_diagram", targetPart: diagEmptyDesc.id, description: "   ", source: "teacher" });
    await addQuestionAnnotation({ questionId: qEmptyDesc.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    const qDecorative = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "2", stemText: "纯装饰插图题", diagramAssetIds: [diagDecorative.id],
    });
    await addQuestionAnnotation({ questionId: qDecorative.q.id, dimension: "image_semantics", tag: "decorative_diagram", targetPart: diagDecorative.id, source: "teacher" });
    await addQuestionAnnotation({ questionId: qDecorative.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    // 3) Dangling diagramAssetId -> missing_diagram_asset (not fabricated image/png)
    const qDangling = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "3", stemText: "缺失图资产题", diagramAssetIds: ["missing-asset-id-999"],
    });
    await addQuestionAnnotation({ questionId: qDangling.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    // 4) Image-based prompt (originalImageAssetId + [IMAGE] / empty stem) without verification -> blocked; verified -> eligible; ordinary provenance crop -> not blocked
    const qImgUnverified = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "4", stemText: "[IMAGE]", analysisStatus: "pending_supplement", originalImageAssetId: origImgPrompt.id,
    });
    await addQuestionAnnotation({ questionId: qImgUnverified.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    const qImgVerified = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "5", stemText: "[原图]", analysisStatus: "pending_supplement", originalImageAssetId: origImgVerified.id,
    });
    await addQuestionAnnotation({ questionId: qImgVerified.q.id, dimension: "image_semantics", tag: "verified_diagram", targetPart: "original_image", description: "图像题：电解池阳极产物判断", source: "teacher" });
    await addQuestionAnnotation({ questionId: qImgVerified.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    const qProvenance = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "6", stemText: "已知 $Na_2CO_3$ 溶液显碱性，写出水解离子方程式。", originalImageAssetId: origImgProvenance.id,
    });
    await addQuestionAnnotation({ questionId: qProvenance.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    // 5) checked_none + active prerequisite_knowledge -> prerequisite_check_conflict
    const qConflict = await seedChemistryQuestion({ materialId: mat.id, questionNo: "7", stemText: "核查冲突题" });
    await addQuestionAnnotation({ questionId: qConflict.q.id, dimension: "prerequisite_knowledge", tag: "盐类水解", source: "teacher" });
    await addQuestionAnnotation({ questionId: qConflict.q.id, dimension: "prerequisite_check", tag: "checked_none", source: "teacher" });

    // 6) Legacy unversioned prerequisite_knowledge (questionVersionId: null) does NOT satisfy checked_with_prerequisites
    const qLegacyPrereq = await seedChemistryQuestion({ materialId: mat.id, questionNo: "8", stemText: "历史无版本前置标签题" });
    await addQuestionAnnotation({ questionId: qLegacyPrereq.q.id, questionVersionId: null, dimension: "prerequisite_knowledge", tag: "氧化还原", source: "teacher" });
    await addQuestionAnnotation({ questionId: qLegacyPrereq.q.id, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" });

    // 7) Teacher check + unconfirmed AI prerequisite_knowledge -> ai_checked (rejected under teacher_only)
    const qMixedAiPrereq = await seedChemistryQuestion({ materialId: mat.id, questionNo: "9", stemText: "教师核查混入AI前置标签", diagramAssetIds: [diagValid.id] });
    await addQuestionAnnotation({ questionId: qMixedAiPrereq.q.id, dimension: "image_semantics", tag: "verified_diagram", targetPart: diagValid.id, description: "滴定管装置", source: "teacher" });
    const batchAiPrereq = await batchAnnotateQuestions([{ questionId: qMixedAiPrereq.q.id, dimension: "prerequisite_knowledge", tag: "酸碱中和滴定" }]);
    expect(batchAiPrereq.receipts[0]?.status).toBe("created");
    const createdAiAnn = await prisma.questionAnnotation.findUniqueOrThrow({ where: { id: batchAiPrereq.receipts[0]!.annotationId! } });
    expect(createdAiAnn.questionVersionId).toBe(qMixedAiPrereq.v.id);
    await addQuestionAnnotation({ questionId: qMixedAiPrereq.q.id, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" });

    // teacher_only WITHOUT excludedKnowledgeTags or requireVerifiedPrerequisites still enforces strict verification
    const teacherOnlyRes = await queryQuestions({
      materialIds: [mat.id],
      verificationMode: "teacher_only",
    });
    expect(teacherOnlyRes.items.map((i) => i.questionId).sort()).toEqual(
      [qDecorative.q.id, qImgVerified.q.id, qProvenance.q.id].sort(),
    );
    const unverifiedMap = new Map(teacherOnlyRes.unverifiedQuestions.map((u) => [u.questionId, u]));
    expect(unverifiedMap.get(qEmptyDesc.q.id)?.reason).toBe("unverified_critical_diagram");
    expect(unverifiedMap.get(qDangling.q.id)?.reason).toBe("missing_diagram_asset");
    expect(unverifiedMap.get(qImgUnverified.q.id)?.reason).toBe("unverified_critical_diagram");
    expect(unverifiedMap.get(qConflict.q.id)?.reason).toBe("prerequisite_check_conflict");
    expect(unverifiedMap.get(qConflict.q.id)?.contentGaps).toContain("prerequisite_check_conflict");
    expect(unverifiedMap.get(qLegacyPrereq.q.id)?.reason).toBe("missing_prerequisite_knowledge");
    expect(unverifiedMap.get(qMixedAiPrereq.q.id)?.reason).toBe("missing_teacher_verification");

    // Under any_active, qMixedAiPrereq is ai_checked with explicit note; after teacher confirm it promotes to teacher_verified
    const anyRes = await queryQuestions({
      materialIds: [mat.id],
      requireVerifiedPrerequisites: true,
      verificationMode: "any_active",
    });
    const mixedItem = anyRes.items.find((i) => i.questionId === qMixedAiPrereq.q.id)!;
    expect(mixedItem.selectionEvidence.verificationTier).toBe("ai_checked");
    expect(mixedItem.selectionEvidence.verificationBasis?.note).toContain("存在未由教师确认的 AI 前置知识标签");

    const confirmedPrereq = await confirmQuestionAnnotation({ annotationId: createdAiAnn.id });
    expect(confirmedPrereq.annotation.questionVersionId).toBe(qMixedAiPrereq.v.id);
    const teacherOnlyAfterConfirm = await queryQuestions({
      materialIds: [mat.id],
      verificationMode: "teacher_only",
    });
    expect(teacherOnlyAfterConfirm.items.some((i) => i.questionId === qMixedAiPrereq.q.id)).toBe(true);
  });

  it("enforces P2 single-copy compact query payload, capped unverifiedQuestions, and agent L1 default", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await seedChemistryMaterial("P2紧凑载荷与截断卷", suffix);
    const longStem = "长题干测试".repeat(35);

    const { q: qVerified } = await seedChemistryQuestion({
      materialId: mat.id, questionNo: "1", stemText: "已知过氧化钠与水反应，判断产物。",
    });
    await addQuestionAnnotation({ questionId: qVerified.id, dimension: "capability", tag: "反应分析", source: "teacher" });
    await addQuestionAnnotation({ questionId: qVerified.id, dimension: "prerequisite_knowledge", tag: "过氧化钠性质", source: "teacher" });
    await addQuestionAnnotation({ questionId: qVerified.id, dimension: "prerequisite_check", tag: "checked_with_prerequisites", source: "teacher" });

    for (let i = 0; i < 6; i += 1) {
      const { q } = await seedChemistryQuestion({
        materialId: mat.id, questionNo: `U${i + 1}`, stemText: `未核验题${i + 1}-${longStem}`,
      });
      await addQuestionAnnotation({ questionId: q.id, dimension: "capability", tag: "反应分析", source: "teacher" });
    }

    const compactRes = await queryQuestions({
      materialIds: [mat.id],
      requiredTags: ["反应分析"],
      requireVerifiedPrerequisites: true,
      limit: 3,
      detailLevel: "L1",
    });
    expect(Object.keys(compactRes)).not.toContain("questions");
    expect(Object.keys(compactRes)).not.toContain("compactItems");
    expect(compactRes.items).toHaveLength(1);
    expect(compactRes.items[0]?.selectionEvidence).toMatchObject({
      matchedTags: ["反应分析"],
      verificationTier: "teacher_verified",
      usageCount: 0,
    });
    expect((compactRes.items[0]?.selectionEvidence as { verifiedPrerequisites: unknown[] }).verifiedPrerequisites).toHaveLength(1);
    expect(compactRes.unverifiedQuestions).toHaveLength(3);
    expect(compactRes.unverifiedTotal).toBe(6);
    expect(compactRes.unverifiedTruncated).toBe(true);
    expect(compactRes.unverifiedQuestions[0]!.stemPreview!.length).toBeLessThanOrEqual(120);
    expect(compactRes.unverifiedQuestions[0]).not.toHaveProperty("appearances");
    expect(compactRes.unverifiedQuestions[0]).not.toHaveProperty("annotations");

    // Agent query_questions without response filters defaults to L1
    const agentDefault = await runAgentOperation(AgentOperationSchema.parse({
      operation: "query_questions",
      materialIds: [mat.id],
      requiredTags: ["反应分析"],
      requireVerifiedPrerequisites: true,
    }));
    const agentDefaultPayload = agentDefault.resource as { detailLevel?: string; questions?: unknown; items: unknown[] };
    expect(agentDefaultPayload.detailLevel).toBe("L1");
    expect(agentDefaultPayload.questions).toBeUndefined();
    expect(agentDefaultPayload.items).toHaveLength(1);
  });
});

