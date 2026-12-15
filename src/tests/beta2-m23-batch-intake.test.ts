import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getBatchById,
  POST as postBatchAction,
} from "@/app/api/questions/batches/[id]/route";
import {
  GET as getBatches,
  POST as postBatches,
} from "@/app/api/questions/batches/route";
import { prisma } from "@/lib/prisma";
import { runAgentQuestionBankOperation } from "@/services/agent-question-bank-service";
import {
  archiveBatchStudentResponses,
  batchCorrectSplitQuestions,
  createPaperIntakeBatch,
  getPaperIntakeLedger,
  splitPaperIntakeBatch,
  updatePaperIntakeReceipts,
} from "@/services/paper-batch-intake-service";
import { ingestSourceMaterial } from "@/services/question-capture-service";

let runtimeRoot = "";
const cleanup = {
  semesterIds: [] as string[],
  studentIds: [] as string[],
  materialIds: [] as string[],
};

async function ingestTestPaper(input: Parameters<typeof ingestSourceMaterial>[0]) {
  const ing = await ingestSourceMaterial(input);
  cleanup.materialIds.push(ing.material.id);
  return ing;
}

async function makePng(width: number, height: number, color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { ...color, alpha: 1 } },
  }).png().toBuffer();
}

function buildMinimalZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildChemistryPaperDocx(diagramPng: Buffer, suffix: string): Buffer {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p><w:r><w:t>1. [${suffix}] 下列气体中属于酸性氧化物的是</w:t></w:r></w:p>
    <w:p><w:r><w:t>A. CO</w:t></w:r></w:p>
    <w:p><w:r><w:t>B. SO</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>2</w:t></w:r></w:p>
    <w:p><w:r><w:t>【答案】B</w:t></w:r></w:p>
    <w:p><w:r><w:t>【解析】SO₂ 能与碱反应生成亚硫酸盐和水。</w:t></w:r></w:p>
    <w:p><w:r><w:t>15. [${suffix}] 工业上以黄铁矿（FeS₂）为原料制备 H₂SO₄ 的流程如图所示：</w:t></w:r></w:p>
    <w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>(1) 写出沸腾炉中煅烧 FeS₂ 的化学方程式。</w:t></w:r></w:p>
    <w:p><w:r><w:t>(2) 吸收塔中为何用 98.3% 浓硫酸吸收 SO₃ 而不用水？</w:t></w:r></w:p>
    <w:p><w:r><w:t>【答案】(1) 4FeS₂ + 11O₂ ==高温== 2Fe₂O₃ + 8SO₂；(2) 防止形成酸雾，提高吸收效率</w:t></w:r></w:p>
    <w:p><w:r><w:t>【解析】(1) 硫元素被氧化为 +4 价；(2) SO₃ 与水放热易形成酸雾。</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig1.png"/>
</Relationships>`;

  return buildMinimalZip([
    { name: "word/document.xml", data: Buffer.from(docXml, "utf8") },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(relsXml, "utf8") },
    { name: "word/media/fig1.png", data: diagramPng },
  ]);
}

async function seedRosterContext(suffix: string) {
  const sem = await prisma.semester.create({
    data: { name: `test-b2-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
  });
  cleanup.semesterIds.push(sem.id);
  const klass = await prisma.class.create({
    data: { semesterId: sem.id, code: `B2-${suffix}`, name: "高三化学实验班" },
  });
  const session = await prisma.classSession.create({
    data: {
      code: `20990501${suffix.slice(0, 6)}`,
      semesterId: sem.id,
      semesterNumber: 1,
      lessonNumber: 1,
      date: "2099-05-01",
      classId: klass.id,
    },
  });
  const students = await Promise.all(
    ["陈一", "林二", "周三", "吴四", "郑五", "离班六"].map((name, idx) =>
      prisma.student.create({
        data: { name, studentId: `b2-s${idx + 1}-${suffix}`, gender: idx % 2 === 0 ? "男" : "女" },
      }),
    ),
  );
  cleanup.studentIds.push(...students.map((s) => s.id));
  await prisma.studentClassEnrollment.createMany({
    data: students.map((s, idx) => ({
      studentId: s.id,
      semesterId: sem.id,
      classId: klass.id,
      rosterStatus: idx === 5 ? "INACTIVE" : "ACTIVE",
    })),
  });
  return { sem, klass, session, activeStudents: students.slice(0, 5), inactiveStudent: students[5] };
}

beforeEach(async () => {
  cleanup.semesterIds = [];
  cleanup.studentIds = [];
  cleanup.materialIds = [];
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m23-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
    if (cleanup.materialIds.length > 0) {
      await prisma.paperIntakeBatch.deleteMany({ where: { sourceMaterialId: { in: cleanup.materialIds } } });
      const apps = await prisma.questionSourceAppearance.findMany({
        where: { materialId: { in: cleanup.materialIds } },
        select: { questionId: true },
      });
      const qIds = Array.from(new Set(apps.map((a) => a.questionId)));
      if (qIds.length > 0) {
        await prisma.studentQuestionResponse.deleteMany({ where: { questionId: { in: qIds } } });
        await prisma.lessonQuestionShortlistItem.deleteMany({ where: { questionId: { in: qIds } } });
        await prisma.questionUsageRecord.deleteMany({ where: { questionId: { in: qIds } } });
        await prisma.questionAnnotation.deleteMany({ where: { questionId: { in: qIds } } });
        await prisma.question.deleteMany({ where: { id: { in: qIds } } });
      }
      await prisma.sourceMaterial.deleteMany({ where: { id: { in: cleanup.materialIds } } });
    }
    if (cleanup.studentIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({ where: { studentId: { in: cleanup.studentIds } } });
      await prisma.student.deleteMany({ where: { id: { in: cleanup.studentIds } } });
    }
    if (cleanup.semesterIds.length > 0) {
      await prisma.classSession.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.class.deleteMany({ where: { semesterId: { in: cleanup.semesterIds } } });
      await prisma.semester.deleteMany({ where: { id: { in: cleanup.semesterIds } } });
    }
  } finally {
    vi.unstubAllEnvs();
    if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true });
  }
});

describe("B2-01 Batch Paper Intake, Single-Split & Response Archiving", () => {
  it("manages 5-status receipt ledger, claims unclaimed receipt, and updates missing pages", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents, inactiveStudent } = await seedRosterContext(suffix);
    const [s1, s2, s3, s4, s5] = activeStudents;

    const diagramPng = await makePng(120, 80, { r: 220, g: 235, b: 250 });
    const paperBuf = buildChemistryPaperDocx(diagramPng, suffix);
    const ing = await ingestTestPaper({
      title: `化学周测-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: paperBuf,
    });

    const scanPngBase64 = (await makePng(80, 100, { r: 240, g: 240, b: 240 })).toString("base64");
    const created = await createPaperIntakeBatch({
      idempotencyKey: `batch-key-${suffix}`,
      title: `高三化学周测收卷-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      expectedPages: 2,
      receipts: [
        {
          studentId: s1.id,
          status: "received",
          fileBase64: scanPngBase64,
          fileMimeType: "image/png",
          receivedPages: [1, 2],
        },
        {
          studentId: s2.id,
          status: "missing_pages",
          receivedPages: [1],
          missingPages: [2],
          issueNote: "缺少第2页背面",
        },
        {
          studentId: s3.id,
          status: "blurry",
          receivedPages: [1, 2],
          issueNote: "第2页反光模糊",
        },
        {
          status: "unclaimed",
          claimedName: "字迹潦草待认领",
          receivedPages: [1, 2],
          issueNote: "姓名栏被遮挡",
        },
      ],
    });

    expect(created.deduplicated).toBe(false);
    expect(created.ledger.counts).toEqual({
      received: 1,
      missing_pages: 1,
      blurry: 1,
      unclaimed: 1,
      missing_paper: 2,
      total: 6,
    });
    expect(created.ledger.receipts.some((r) => r.studentId === inactiveStudent.id)).toBe(false);
    expect(created.ledger.receiptsByStatus.missing_paper.map((r) => r.studentId).sort()).toEqual(
      [s4.id, s5.id].sort(),
    );

    // Idempotent batch creation
    const dup = await createPaperIntakeBatch({
      idempotencyKey: `batch-key-${suffix}`,
      title: `高三化学周测收卷-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [],
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.ledger.batch.id).toBe(created.ledger.batch.id);

    // Claim unclaimed -> s4 (received) & supplement s2's missing page
    const unclaimedReceipt = created.ledger.receiptsByStatus.unclaimed[0];
    const s2Receipt = created.ledger.receiptsByStatus.missing_pages[0];
    const suppPngBase64 = (await makePng(80, 100, { r: 230, g: 245, b: 230 })).toString("base64");

    const updated = await updatePaperIntakeReceipts(created.ledger.batch.id, {
      updates: [
        {
          receiptId: unclaimedReceipt.id,
          studentId: s4.id,
          status: "received",
          issueNote: "已核对笔迹认领为吴四",
        },
        {
          receiptId: s2Receipt.id,
          status: "received",
          receivedPages: [1, 2],
          missingPages: [],
          fileBase64: suppPngBase64,
          fileMimeType: "image/png",
          issueNote: "已补齐第2页",
        },
      ],
    });

    expect(updated.ledger.counts).toEqual({
      received: 3,
      missing_pages: 0,
      blurry: 1,
      unclaimed: 0,
      missing_paper: 1,
      total: 5,
    });
    expect(updated.ledger.receipts.filter((r) => r.studentId === s4.id)).toHaveLength(1);
    expect(updated.ledger.receiptsByStatus.missing_paper[0].studentId).toBe(s5.id);
  });

  it("splits original paper once with checkpoint resume, idempotency, batch correction, and multi-student archiving", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);
    const [s1, , s3, s4, s5] = activeStudents;

    const diagramPng = await makePng(120, 80, { r: 210, g: 230, b: 240 });
    const paperBuf = buildChemistryPaperDocx(diagramPng, suffix);
    const ing = await ingestTestPaper({
      title: `化学综合卷-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: paperBuf,
    });
    const materialCountBefore = await prisma.sourceMaterial.count();

    const batchRes = await createPaperIntakeBatch({
      idempotencyKey: `split-batch-${suffix}`,
      title: `单次拆题与归档测试-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [
        { studentId: s1.id, status: "received", receivedPages: [1, 2] },
        { studentId: s3.id, status: "blurry", receivedPages: [1, 2], issueNote: "模糊待重拍" },
        { status: "unclaimed", claimedName: "待认领卷" },
      ],
    });
    const batchId = batchRes.ledger.batch.id;
    const unclaimedId = batchRes.ledger.receiptsByStatus.unclaimed[0].id;
    await updatePaperIntakeReceipts(batchId, {
      updates: [{ receiptId: unclaimedId, studentId: s4.id, status: "received" }],
    });

    // 1) Simulate mid-split crash after slot 1
    await expect(
      splitPaperIntakeBatch(batchId, {}, {
        onBeforeCaptureSlot: (slotIndex) => {
          if (slotIndex === 1) {
            throw new Error("Simulated split crash after slot 1");
          }
        },
      }),
    ).rejects.toThrow("Simulated split crash after slot 1");

    const partialLedger = await getPaperIntakeLedger(batchId);
    expect(partialLedger.batch.status).toBe("split_partial");
    expect(partialLedger.splitCheckpoint.totalSlots).toBe(3);
    expect(Object.keys(partialLedger.splitCheckpoint.completedSlots)).toEqual(["1"]);
    expect(await prisma.sourceMaterial.count()).toBe(materialCountBefore);

    // 2) Resume split -> completes 15(1) and 15(2) with shared stem intact, no duplicate slot 1
    const resumed = await splitPaperIntakeBatch(batchId);
    expect(resumed.alreadySplit).toBe(false);
    expect(resumed.skippedCompletedCount).toBe(1);
    expect(resumed.createdCount).toBe(2);
    expect(resumed.resumedCount).toBe(2);
    expect(resumed.failedCount).toBe(0);
    expect(resumed.questionIds).toHaveLength(3);
    expect(resumed.ledger.batch.status).toBe("split_complete");
    expect(await prisma.sourceMaterial.count()).toBe(materialCountBefore);

    const q1 = resumed.ledger.splitQuestions.find((q) => q.questionNo === "1");
    const q15a = resumed.ledger.splitQuestions.find((q) => q.questionNo === "15(1)");
    const q15b = resumed.ledger.splitQuestions.find((q) => q.questionNo === "15(2)");
    expect(q1).toBeDefined();
    expect(q15a).toBeDefined();
    expect(q15b).toBeDefined();
    expect(q15a!.sharedStemText).toContain("黄铁矿");
    expect(q15b!.sharedStemText).toContain("黄铁矿");
    expect(q15a!.stemText).toContain("沸腾炉");
    expect(q15b!.stemText).toContain("98.3%");
    expect(q15a!.answerText).toContain("4FeS₂");
    expect(q15b!.answerText).toContain("防止形成酸雾");

    const appearancesForMaterial = await prisma.questionSourceAppearance.count({
      where: { materialId: ing.material.id },
    });
    expect(appearancesForMaterial).toBe(3);

    // 3) Second call to splitPaperIntakeBatch is completely idempotent
    const repeatSplit = await splitPaperIntakeBatch(batchId);
    expect(repeatSplit.alreadySplit).toBe(true);
    expect(repeatSplit.createdCount).toBe(0);
    expect(repeatSplit.resumedCount).toBe(0);
    expect(repeatSplit.questionIds).toEqual(resumed.questionIds);
    expect(await prisma.questionSourceAppearance.count({ where: { materialId: ing.material.id } })).toBe(3);
    expect(await prisma.sourceMaterial.count()).toBe(materialCountBefore);

    // 4) Batch correction with OCR revision + conflict isolation
    const corrected = await batchCorrectSplitQuestions(batchId, {
      corrections: [
        {
          questionId: q15a!.questionId,
          expectedVersionId: q15a!.currentVersionId,
          changeKind: "ocr_correction",
          stemText: "写出沸腾炉中高温煅烧 FeS₂ 制备 SO₂ 的化学方程式。",
          changeNote: "修正OCR漏字",
        },
        {
          questionId: q15b!.questionId,
          expectedVersionId: q15b!.currentVersionId,
          changeKind: "ocr_correction",
          answerText: "防止 SO₃ 与水反应放热形成酸雾，提高吸收效率",
        },
        {
          questionId: q1!.questionId,
          expectedVersionId: "stale-version-id",
          changeKind: "ocr_correction",
          stemText: "不应生效的冲突修改",
        },
      ],
    });
    expect(corrected.updatedCount).toBe(2);
    expect(corrected.conflictCount).toBe(1);
    expect(corrected.errorCount).toBe(0);
    const revised15a = corrected.ledger.splitQuestions.find((q) => q.questionNo === "15(1)");
    expect(revised15a!.versionNumber).toBe(2);
    expect(revised15a!.stemText).toContain("制备 SO₂");

    // 5) Multi-student response archiving with mid-archive crash + resume + blurry/missing_paper isolation
    const archivePayload = {
      items: [
        {
          studentId: s1.id,
          responses: [
            { questionNo: "1", submissionStatus: "submitted" as const, assistLevel: "independent" as const, outcome: "correct" as const, initialAnswerText: "B", score: 4, maxScore: 4 },
            { questionNo: "15(1)", submissionStatus: "submitted" as const, assistLevel: "independent" as const, outcome: "correct" as const, initialAnswerText: "4FeS2+11O2=2Fe2O3+8SO2", score: 5, maxScore: 5 },
            { questionNo: "15(2)", submissionStatus: "submitted" as const, assistLevel: "prompted" as const, outcome: "correct" as const, initialAnswerText: "防止酸雾", prompts: [{ promptText: "提示SO3溶于水放热" }], score: 4, maxScore: 5 },
          ],
        },
        {
          studentId: s4.id,
          responses: [
            { questionNo: "1", submissionStatus: "submitted" as const, assistLevel: "independent" as const, outcome: "wrong" as const, initialAnswerText: "A", score: 0, maxScore: 4 },
            { questionNo: "15(1)", submissionStatus: "submitted" as const, assistLevel: "independent" as const, outcome: "partial" as const, initialAnswerText: "FeS2+O2->SO2", score: 2, maxScore: 5 },
            { questionNo: "15(2)", submissionStatus: "missing" as const },
          ],
        },
        {
          studentId: s3.id,
          responses: [{ questionNo: "1", submissionStatus: "submitted" as const, outcome: "correct" as const }],
        },
        {
          studentId: s5.id,
          responses: [{ questionNo: "1", submissionStatus: "missing" as const }],
        },
      ],
    };

    await expect(
      archiveBatchStudentResponses(batchId, archivePayload, {
        onBeforeStudentArchive: (studentIdx) => {
          if (studentIdx === 1) {
            throw new Error("Simulated archive crash after s1");
          }
        },
      }),
    ).rejects.toThrow("Simulated archive crash after s1");

    const countS1AfterCrash = await prisma.studentQuestionResponse.count({
      where: { studentId: s1.id, idempotencyKey: { startsWith: `batch:${batchId}:s:${s1.id}:` } },
    });
    expect(countS1AfterCrash).toBe(3);

    // Resume archiving
    const archived = await archiveBatchStudentResponses(batchId, archivePayload);
    expect(archived.archivedStudentCount).toBe(2);
    expect(archived.skippedStudents.map((s) => `${s.studentId}:${s.status}`).sort()).toEqual(
      [`${s3.id}:blurry`, `${s5.id}:missing_paper`].sort(),
    );
    expect(archived.isolatedReceipts.some((r) => r.studentId === s3.id && r.status === "blurry")).toBe(true);
    expect(archived.isolatedReceipts.some((r) => r.studentId === s5.id && r.status === "missing_paper")).toBe(true);

    const s1Statuses = archived.responseReceipts.slice(0, 3).map((r) => r.status);
    const s4Statuses = archived.responseReceipts.slice(3, 6).map((r) => r.status);
    expect(s1Statuses).toEqual(["deduplicated", "deduplicated", "deduplicated"]);
    expect(s4Statuses).toEqual(["created", "created", "created"]);

    expect(await prisma.studentQuestionResponse.count({
      where: { studentId: s1.id, idempotencyKey: { startsWith: `batch:${batchId}:` } },
    })).toBe(3);
    expect(await prisma.studentQuestionResponse.count({
      where: { studentId: s3.id, idempotencyKey: { startsWith: `batch:${batchId}:` } },
    })).toBe(0);
    expect(await prisma.studentQuestionResponse.count({
      where: { studentId: s5.id, idempotencyKey: { startsWith: `batch:${batchId}:` } },
    })).toBe(0);

    expect(archived.batchComplete).toBe(false);
    expect(archived.callStatus).toBe("partial");
    expect(archived.ledger.batch.status).toBe("split_complete");
    expect(archived.ledger.receipts.find((r) => r.studentId === s1.id)?.archivedResponseCount).toBe(3);
    expect(archived.ledger.receipts.find((r) => r.studentId === s4.id)?.archivedResponseCount).toBe(3);
    expect(await prisma.sourceMaterial.count()).toBe(materialCountBefore);
    expect(await prisma.questionSourceAppearance.count({ where: { materialId: ing.material.id } })).toBe(3);
  });

  it("records needs_manual_region in failedSlots when source material requires manual region", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);
    const imgBuf = await makePng(100, 100, { r: 200, g: 200, b: 200 });
    const ing = await ingestTestPaper({
      title: `纯图原卷-${suffix}`,
      mimeType: "image/png",
      buffer: imgBuf,
    });
    const batchRes = await createPaperIntakeBatch({
      idempotencyKey: `manual-batch-${suffix}`,
      title: `纯图批-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [{ studentId: activeStudents[0].id, status: "received" }],
    });

    const splitRes = await splitPaperIntakeBatch(batchRes.ledger.batch.id);
    expect(splitRes.alreadySplit).toBe(false);
    expect(splitRes.failedCount).toBe(1);
    expect(splitRes.ledger.batch.status).toBe("split_partial");
    expect(splitRes.ledger.splitCheckpoint.failedSlots["1"]?.draftId).toBeTruthy();
  });

  it("exposes GET/POST /api/questions/batches and /api/questions/batches/[id] end-to-end", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);
    const [s1, s2] = activeStudents;

    const diagramPng = await makePng(100, 80, { r: 215, g: 225, b: 245 });
    const paperBuf = buildChemistryPaperDocx(diagramPng, suffix);
    const ing = await ingestTestPaper({
      title: `API化学卷-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: paperBuf,
    });

    // POST /api/questions/batches -> 201
    const createReq = new NextRequest("http://127.0.0.1/api/questions/batches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idempotencyKey: `api-batch-${suffix}`,
        title: `API收卷-${suffix}`,
        sourceMaterialId: ing.material.id,
        classId: klass.id,
        sessionId: session.id,
        receipts: [
          { studentId: s1.id, status: "received", receivedPages: [1] },
          { status: "unclaimed", claimedName: "待认领" },
        ],
      }),
    });
    const createRes = await postBatches(createReq);
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json() as { deduplicated: boolean; ledger: { batch: { id: string }; receiptsByStatus: { unclaimed: Array<{ id: string }> } } };
    expect(createdJson.deduplicated).toBe(false);
    const batchId = createdJson.ledger.batch.id;
    const unclaimedId = createdJson.ledger.receiptsByStatus.unclaimed[0].id;

    // GET /api/questions/batches
    const listRes = await getBatches(new NextRequest(`http://127.0.0.1/api/questions/batches?classId=${klass.id}`));
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json() as { batches: Array<{ batch: { id: string } }> };
    expect(listJson.batches.some((b) => b.batch.id === batchId)).toBe(true);

    // GET /api/questions/batches/[id]
    const getRes = await getBatchById(
      new NextRequest(`http://127.0.0.1/api/questions/batches/${batchId}`),
      { params: Promise.resolve({ id: batchId }) },
    );
    expect(getRes.status).toBe(200);

    // POST update_receipts
    const updateRes = await postBatchAction(
      new NextRequest(`http://127.0.0.1/api/questions/batches/${batchId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_receipts",
          updates: [{ receiptId: unclaimedId, studentId: s2.id, status: "received" }],
        }),
      }),
      { params: Promise.resolve({ id: batchId }) },
    );
    expect(updateRes.status).toBe(200);

    // POST split
    const splitRes = await postBatchAction(
      new NextRequest(`http://127.0.0.1/api/questions/batches/${batchId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "split" }),
      }),
      { params: Promise.resolve({ id: batchId }) },
    );
    expect(splitRes.status).toBe(200);
    const splitJson = await splitRes.json() as {
      questionIds: string[];
      ledger: { splitQuestions: Array<{ questionId: string; currentVersionId: string; questionNo: string }> };
    };
    expect(splitJson.questionIds).toHaveLength(3);

    // POST correct
    const q1 = splitJson.ledger.splitQuestions[0];
    const correctRes = await postBatchAction(
      new NextRequest(`http://127.0.0.1/api/questions/batches/${batchId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "correct",
          corrections: [{
            questionId: q1.questionId,
            expectedVersionId: q1.currentVersionId,
            changeKind: "ocr_correction",
            changeNote: "API修订",
          }],
        }),
      }),
      { params: Promise.resolve({ id: batchId }) },
    );
    expect(correctRes.status).toBe(200);

    // POST archive_responses
    const archiveRes = await postBatchAction(
      new NextRequest(`http://127.0.0.1/api/questions/batches/${batchId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "archive_responses",
          items: [
            {
              studentId: s1.id,
              responses: [
                { questionNo: "1", submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" },
              ],
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: batchId }) },
    );
    expect(archiveRes.status).toBe(200);
    const archiveJson = await archiveRes.json() as { batchComplete: boolean; ledger: { batch: { status: string } } };
    expect(archiveJson.batchComplete).toBe(false);
    expect(archiveJson.ledger.batch.status).toBe("split_complete");
  });

  it("supports B2-01 batch paper intake operations through runAgentQuestionBankOperation", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);
    const [s1, s2] = activeStudents;

    const diagramPng = await makePng(80, 60, { r: 210, g: 230, b: 245 });
    const paperBuf = buildChemistryPaperDocx(diagramPng, suffix);
    const ing = await ingestTestPaper({
      title: `Agent化学卷-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: paperBuf,
    });

    const created = await runAgentQuestionBankOperation({
      operation: "create_paper_intake_batch",
      idempotencyKey: `agent-batch-${suffix}`,
      title: `Agent批次-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [
        { studentId: s1.id, status: "received", receivedPages: [1, 2] },
        { studentId: s2.id, status: "missing_paper", issueNote: "缺卷" },
      ],
    });
    expect(created.state).toBe("completed");
    const createdResource = created.resource as { deduplicated: boolean; ledger: { batch: { id: string } } };
    expect(createdResource.deduplicated).toBe(false);
    const batchId = createdResource.ledger.batch.id;

    const ledgerRes = await runAgentQuestionBankOperation({
      operation: "get_paper_intake_ledger",
      batchId,
    });
    expect(ledgerRes.state).toBe("completed");

    const splitRes = await runAgentQuestionBankOperation({
      operation: "split_paper_intake_batch",
      batchId,
    });
    expect(splitRes.state).toBe("completed");
    const splitResource = splitRes.resource as { questionIds: string[] };
    expect(splitResource.questionIds).toHaveLength(3);

    const archiveRes = await runAgentQuestionBankOperation({
      operation: "archive_batch_responses",
      batchId,
      items: [
        {
          studentId: s1.id,
          responses: [
            { questionNo: "1", submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" },
          ],
        },
        {
          studentId: s2.id,
          responses: [
            { questionNo: "1", submissionStatus: "missing" },
          ],
        },
      ],
    });
    expect(archiveRes.state).toBe("needs_attention");
    const archiveResource = archiveRes.resource as {
      callStatus: string;
      batchComplete: boolean;
      archivedStudentCount: number;
      skippedStudents: Array<{ studentId: string; status: string }>;
      ledger: { batch: { status: string } };
    };
    expect(archiveResource.callStatus).toBe("partial");
    expect(archiveResource.batchComplete).toBe(false);
    expect(archiveResource.archivedStudentCount).toBe(1);
    expect(archiveResource.skippedStudents).toHaveLength(1);
    expect(archiveResource.ledger.batch.status).toBe("split_complete");
  });

  it("enforces P1-2 receipt binding, scope/slot consistency, truthful error accounting, and terminal archived guard", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { sem, klass, session, activeStudents } = await seedRosterContext(suffix);
    const [s1, s2] = activeStudents;
    const outsider = await prisma.student.create({
      data: { name: "外班生", studentId: `b2-out-${suffix}`, gender: "男" },
    });
    cleanup.studentIds.push(outsider.id);
    const otherClass = await prisma.class.create({
      data: { semesterId: sem.id, code: `B2-OTHER-${suffix}`, name: "对照班" },
    });
    const otherSession = await prisma.classSession.create({
      data: {
        code: `20990502${suffix.slice(0, 6)}`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 2,
        date: "2099-05-02",
        classId: otherClass.id,
      },
    });
    const sameClassOtherSession = await prisma.classSession.create({
      data: {
        code: `20990503${suffix.slice(0, 6)}`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 2,
        date: "2099-05-03",
        classId: klass.id,
      },
    });

    const diagramPng = await makePng(80, 60, { r: 200, g: 220, b: 240 });
    const ing = await ingestTestPaper({
      title: `P1-2校验卷-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: buildChemistryPaperDocx(diagramPng, suffix),
    });

    // Only s1 & s2 are active in class; set s1..s5 receipts where s1/s2 received and others missing_paper, plus 1 unclaimed
    const batchRes = await createPaperIntakeBatch({
      idempotencyKey: `p12-batch-${suffix}`,
      title: `P1-2归档校验-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [
        { studentId: s1.id, status: "received", receivedPages: [1, 2] },
        { studentId: s2.id, status: "received", receivedPages: [1, 2] },
        { status: "unclaimed", claimedName: "未认领卷" },
      ],
    });
    const batchId = batchRes.ledger.batch.id;
    const unclaimedId = batchRes.ledger.receiptsByStatus.unclaimed[0]!.id;
    const splitRes = await splitPaperIntakeBatch(batchId);
    expect(splitRes.questionIds).toHaveLength(3);
    const q1Slot = splitRes.ledger.splitQuestions.find((q) => q.questionNo === "1")!;
    const q15aSlot = splitRes.ledger.splitQuestions.find((q) => q.questionNo === "15(1)")!;

    // 1) Student without receipt in batch -> skipped with status "no_receipt", 0 responses written, state "blocked"
    const noReceiptAgent = await runAgentQuestionBankOperation({
      operation: "archive_batch_responses",
      batchId,
      items: [{
        studentId: outsider.id,
        responses: [{ questionNo: "1", submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" }],
      }],
    });
    expect(noReceiptAgent.state).toBe("blocked");
    const noReceiptRes = noReceiptAgent.resource as {
      callStatus: string;
      archivedStudentCount: number;
      skippedStudents: Array<{ studentId: string; status: string; receiptId: string | null }>;
    };
    expect(noReceiptRes.callStatus).toBe("failed");
    expect(noReceiptRes.archivedStudentCount).toBe(0);
    expect(noReceiptRes.skippedStudents[0]).toMatchObject({ studentId: outsider.id, receiptId: null, status: "no_receipt" });
    expect(await prisma.studentQuestionResponse.count({ where: { studentId: outsider.id } })).toBe(0);

    // 2) Unclaimed receipt by receiptId -> skipped with status "unclaimed", 0 responses written
    const unclaimedRes = await archiveBatchStudentResponses(batchId, {
      items: [{
        studentId: outsider.id,
        receiptId: unclaimedId,
        responses: [{ questionNo: "1", submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" }],
      }],
    });
    expect(unclaimedRes.callStatus).toBe("failed");
    expect(unclaimedRes.skippedStudents[0]).toMatchObject({ studentId: outsider.id, receiptId: unclaimedId, status: "unclaimed" });
    expect(await prisma.studentQuestionResponse.count({ where: { studentId: outsider.id } })).toBe(0);

    // 3) Session/class consistency & questionNo/questionId mismatch
    await expect(
      archiveBatchStudentResponses(batchId, {
        sessionId: sameClassOtherSession.id,
        items: [{ studentId: s1.id, responses: [{ questionNo: "1", submissionStatus: "missing" }] }],
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      archiveBatchStudentResponses(batchId, {
        sessionId: otherSession.id,
        items: [{ studentId: s1.id, responses: [{ questionNo: "1", submissionStatus: "missing" }] }],
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(
      archiveBatchStudentResponses(batchId, {
        items: [{
          studentId: s1.id,
          responses: [{ questionNo: "1", questionId: q15aSlot.questionId, submissionStatus: "missing" }],
        }],
      }),
    ).rejects.toMatchObject({ status: 400 });

    // 4) Partial error (s1 valid, s2 invalid missing+outcome) -> callStatus "partial", agent "needs_attention", NOT archived
    const partialErrAgent = await runAgentQuestionBankOperation({
      operation: "archive_batch_responses",
      batchId,
      items: [
        {
          studentId: s1.id,
          responses: [
            { questionNo: "1", questionId: q1Slot.questionId, submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" },
          ],
        },
        {
          studentId: s2.id,
          responses: [
            { questionNo: "1", submissionStatus: "missing", outcome: "correct" },
          ],
        },
      ],
    });
    expect(partialErrAgent.state).toBe("needs_attention");
    const partialRes = partialErrAgent.resource as {
      callStatus: string;
      batchComplete: boolean;
      archivedStudentCount: number;
      failedStudentCount: number;
      summary: { createdCount: number; errorCount: number };
      ledger: { batch: { status: string } };
    };
    expect(partialRes.callStatus).toBe("partial");
    expect(partialRes.batchComplete).toBe(false);
    expect(partialRes.archivedStudentCount).toBe(1);
    expect(partialRes.failedStudentCount).toBe(1);
    expect(partialRes.summary.createdCount).toBe(1);
    expect(partialRes.summary.errorCount).toBe(1);
    expect(partialRes.ledger.batch.status).toBe("split_complete");

    // 5) Resolve all receipts to received and archive all 3 questions for every receipt -> batchComplete=true, status="archived"
    const cleanBatch = await createPaperIntakeBatch({
      idempotencyKey: `p12-clean-${suffix}`,
      title: `全员收齐-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: activeStudents.map((st) => ({ studentId: st.id, status: "received" as const, receivedPages: [1, 2] })),
    });
    await splitPaperIntakeBatch(cleanBatch.ledger.batch.id);
    const fullAgent = await runAgentQuestionBankOperation({
      operation: "archive_batch_responses",
      batchId: cleanBatch.ledger.batch.id,
      items: activeStudents.map((st) => ({
        studentId: st.id,
        responses: [
          { questionNo: "1", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "B" },
          { questionNo: "15(1)", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "4FeS2+11O2=2Fe2O3+8SO2" },
          { questionNo: "15(2)", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "防止酸雾" },
        ],
      })),
    });
    expect(fullAgent.state).toBe("completed");
    const fullRes = fullAgent.resource as {
      callStatus: string;
      batchComplete: boolean;
      archivedStudentCount: number;
      ledger: { batch: { status: string } };
    };
    expect(fullRes.callStatus).toBe("completed");
    expect(fullRes.batchComplete).toBe(true);
    expect(fullRes.archivedStudentCount).toBe(activeStudents.length);
    expect(fullRes.ledger.batch.status).toBe("archived");
  });

  it("locks studentId and fileAssetId on receipts that already have archived responses", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);
    const [s1, s2] = activeStudents;

    const diagramPng = await makePng(80, 60, { r: 210, g: 225, b: 245 });
    const ing = await ingestTestPaper({
      title: `锁卷校验-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: buildChemistryPaperDocx(diagramPng, suffix),
    });
    const scanPng1 = (await makePng(80, 100, { r: 235, g: 235, b: 235 })).toString("base64");
    const scanPng2 = (await makePng(80, 100, { r: 220, g: 240, b: 220 })).toString("base64");

    const batchRes = await createPaperIntakeBatch({
      idempotencyKey: `lock-batch-${suffix}`,
      title: `归档锁定-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: [
        {
          studentId: s1.id,
          status: "received",
          fileBase64: scanPng1,
          fileMimeType: "image/png",
          receivedPages: [1, 2],
        },
        { studentId: s2.id, status: "missing_paper", issueNote: "缺卷" },
      ],
    });
    const batchId = batchRes.ledger.batch.id;
    const s1ReceiptBefore = batchRes.ledger.receipts.find((r) => r.studentId === s1.id)!;
    expect(s1ReceiptBefore.fileAssetId).toBeTruthy();

    await splitPaperIntakeBatch(batchId);
    const archiveRes = await archiveBatchStudentResponses(batchId, {
      items: [
        {
          studentId: s1.id,
          responses: [
            { questionNo: "1", submissionStatus: "submitted", outcome: "correct", initialAnswerText: "B" },
          ],
        },
      ],
    });
    expect(archiveRes.archivedStudentCount).toBe(1);

    // Attempt to rebind studentId s1 -> s2 -> rejected with 409
    await expect(
      updatePaperIntakeReceipts(batchId, {
        updates: [{ receiptId: s1ReceiptBefore.id, studentId: s2.id }],
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Attempt to swap fileAssetId (via new upload or null) -> rejected with 409
    await expect(
      updatePaperIntakeReceipts(batchId, {
        updates: [{ receiptId: s1ReceiptBefore.id, fileBase64: scanPng2, fileMimeType: "image/png" }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      updatePaperIntakeReceipts(batchId, {
        updates: [{ receiptId: s1ReceiptBefore.id, fileAssetId: null }],
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Verify s1's receipt & archived responses remain untouched
    const ledgerAfter = await getPaperIntakeLedger(batchId);
    const s1ReceiptAfter = ledgerAfter.receipts.find((r) => r.id === s1ReceiptBefore.id)!;
    expect(s1ReceiptAfter.studentId).toBe(s1.id);
    expect(s1ReceiptAfter.fileAssetId).toBe(s1ReceiptBefore.fileAssetId);
    expect(s1ReceiptAfter.archivedResponseCount).toBe(1);
    expect(
      await prisma.studentQuestionResponse.count({
        where: { studentId: s1.id, idempotencyKey: { startsWith: `batch:${batchId}:s:${s1.id}:q:` } },
      }),
    ).toBe(1);
    expect(
      await prisma.studentQuestionResponse.count({
        where: { studentId: s2.id, idempotencyKey: { startsWith: `batch:${batchId}:` } },
      }),
    ).toBe(0);
  });

  it("downgrades batch.status from archived to split_complete when a receipt changes away from received", async () => {
    const suffix = randomUUID().slice(0, 8);
    const { klass, session, activeStudents } = await seedRosterContext(suffix);

    const diagramPng = await makePng(80, 60, { r: 205, g: 225, b: 240 });
    const ing = await ingestTestPaper({
      title: `降级重算卷-${suffix}`,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: buildChemistryPaperDocx(diagramPng, suffix),
    });

    const batchRes = await createPaperIntakeBatch({
      idempotencyKey: `downgrade-batch-${suffix}`,
      title: `状态降级-${suffix}`,
      sourceMaterialId: ing.material.id,
      classId: klass.id,
      sessionId: session.id,
      receipts: activeStudents.map((st) => ({
        studentId: st.id,
        status: "received" as const,
        receivedPages: [1, 2],
      })),
    });
    const batchId = batchRes.ledger.batch.id;
    await splitPaperIntakeBatch(batchId);

    const archiveRes = await archiveBatchStudentResponses(batchId, {
      items: activeStudents.map((st) => ({
        studentId: st.id,
        responses: [
          { questionNo: "1", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "B" },
          { questionNo: "15(1)", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "4FeS2+11O2=2Fe2O3+8SO2" },
          { questionNo: "15(2)", submissionStatus: "submitted" as const, outcome: "correct" as const, initialAnswerText: "防止酸雾" },
        ],
      })),
    });
    expect(archiveRes.batchComplete).toBe(true);
    expect(archiveRes.ledger.batch.status).toBe("archived");

    const targetReceipt = archiveRes.ledger.receipts[0]!;
    const downgraded = await updatePaperIntakeReceipts(batchId, {
      updates: [
        {
          receiptId: targetReceipt.id,
          status: "missing_pages",
          receivedPages: [1],
          missingPages: [2],
          issueNote: "复核发现第2页缺失",
        },
      ],
    });
    expect(downgraded.ledger.batch.status).toBe("split_complete");
    const updatedReceipt = downgraded.ledger.receipts.find((r) => r.id === targetReceipt.id)!;
    expect(updatedReceipt.status).toBe("missing_pages");
    expect(updatedReceipt.archivedResponseCount).toBe(3);

    const dbBatch = await prisma.paperIntakeBatch.findUnique({
      where: { id: batchId },
      select: { status: true },
    });
    expect(dbBatch?.status).toBe("split_complete");
  });
});
