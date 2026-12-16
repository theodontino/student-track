import { spawnSync } from "node:child_process";
import { assertSafeTestDatabaseUrl } from "../../scripts/test-environment";
import { getQuestionDetail as getImportedQuestion, queryQuestions } from "@/services/question-response-service";
import { studentMediaRoot } from "@/services/student-media-storage";
import { QuestionSourceAppearanceDtoSchema } from "@/lib/contracts/question-bank";
import { AgentOperationSchema } from "@/lib/agent-operations";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { parseSourceMaterial } from "@/lib/question-bank/paper-parser";
import { readQuestionAsset, storeQuestionAsset } from "@/services/question-asset-storage";
import {
  StudentAnswerLeakError,
  addQuestionAnnotation,
  captureQuestionFromMaterial,
  confirmQuestionCaptureRegions,
  getQuestionDetail,
  ingestSourceMaterial,
  reviseQuestionVersion,
} from "@/services/question-capture-service";
import { importFromChemQb } from "../../scripts/import-from-chem-qb";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as {
  DatabaseSync: new (filePath: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...args: unknown[]): void };
    close(): void;
  };
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

function encodePdfHexUtf16(text: string): string {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    bytes.push((code >> 8) & 0xff, code & 0xff);
  }
  return `<${Buffer.from(bytes).toString("hex")}>`;
}

function buildTestPdf(pages: Array<Array<{ x: number; y: number; text: string }>>): Buffer {
  // Build a Type0 + Identity-H + ToUnicode CMap PDF so CJK & ASCII text round-trip through pdfjs-dist.
  const chars = new Set<number>();
  for (const p of pages) {
    for (const ln of p) {
      for (const ch of ln.text) chars.add(ch.charCodeAt(0));
    }
  }
  const bfEntries = [...chars]
    .sort((a, b) => a - b)
    .map((code) => {
      const hex = code.toString(16).padStart(4, "0");
      return `<${hex}> <${hex}>`;
    });
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    `${bfEntries.length} beginbfchar`,
    ...bfEntries,
    "endbfchar",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");

  const objects: string[] = [];
  const pageObjNums: number[] = [];
  // Obj 1: Catalog, Obj 2: Pages, Obj 3: Font Type0, Obj 4: ToUnicode, Obj 5: CIDFont
  const pageBaseObj = 6;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjNums.push(pageBaseObj + i * 2);
  }
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);
  objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /CustomFont /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 4 0 R >>\nendobj\n`);
  objects.push(`4 0 obj\n<< /Length ${Buffer.byteLength(cmap, "utf8")} >>\nstream\n${cmap}\nendstream\nendobj\n`);
  objects.push(`5 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /CustomFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>\nendobj\n`);

  for (let i = 0; i < pages.length; i += 1) {
    const pObj = pageBaseObj + i * 2;
    const cObj = pObj + 1;
    const ops = pages[i]
      .map((ln) => `BT /F1 12 Tf 1 0 0 1 ${ln.x} ${ln.y} Tm ${encodePdfHexUtf16(ln.text)} Tj ET`)
      .join("\n");
    objects.push(`${pObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cObj} 0 R >>\nendobj\n`);
    objects.push(`${cObj} 0 obj\n<< /Length ${Buffer.byteLength(ops, "utf8")} >>\nstream\n${ops}\nendstream\nendobj\n`);
  }

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

function buildSampleDocx(pngBuffer: Buffer): Buffer {
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p><w:r><w:t>1. 实验室用浓 </w:t></w:r>
      <w:r><w:t>H</w:t></w:r>
      <w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>2</w:t></w:r>
      <w:r><w:t>SO</w:t></w:r>
      <w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>4</w:t></w:r>
      <w:r><w:t> 制备 </w:t></w:r>
      <w:m><m:oMath><m:sSub><m:e><m:r><m:t>SO</m:t></m:r></m:e><m:sub><m:r><m:t>2</m:t></m:r></m:sub></m:sSub></m:oMath></w:m>
      <w:r><w:t>，检测 </w:t></w:r>
      <w:r><w:t>SO</w:t></w:r>
      <w:r><w:rPr><w:vertAlign w:val="subscript"/></w:rPr><w:t>4</w:t></w:r>
      <w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2-</w:t></w:r>
      <w:r><w:t> 如图1所示。</w:t></w:r>
    </w:p>
    <w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>A. 紫色石蕊变红</w:t></w:r></w:p>
    <w:p><w:r><w:t>B. 品红溶液褪色</w:t></w:r></w:p>
    <w:p><w:r><w:t>【学生作答】我选A（不应混入干净题面）</w:t></w:r></w:p>
    <w:p><w:r><w:t>【答案】B</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fig1.png"/>
</Relationships>`;

  return buildMinimalZip([
    { name: "word/document.xml", data: Buffer.from(docXml, "utf8") },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(relsXml, "utf8") },
    { name: "word/media/fig1.png", data: pngBuffer },
  ]);
}
describe("question-capture & chem-qb import", () => {
  it("keeps bracketed handout exercises distinct from numbered teaching notes", async () => {
    const pdf = buildTestPdf([[
      { x: 60, y: 730, text: "1．道尔顿提出原子学说。" },
      { x: 60, y: 680, text: "【例题 1-1】判断原子结构模型。" },
      { x: 60, y: 650, text: "A．模型甲" },
      { x: 60, y: 620, text: "B．模型乙" },
      { x: 60, y: 590, text: "【答案】A" },
      { x: 60, y: 520, text: "【练习 1-1】判断核外电子数。" },
      { x: 60, y: 490, text: "A．选项甲" },
      { x: 60, y: 460, text: "B．选项乙" },
      { x: 60, y: 430, text: "【答案】B" },
    ]]);
    const parsed = await parseSourceMaterial({ buffer: pdf, mimeType: "application/pdf", title: "合成讲义" });
    expect(parsed.questions.map((question) => question.questionNo)).toEqual(["例题 1-1", "练习 1-1"]);
    expect(parsed.questions.map((question) => question.answerText)).toEqual(["A", "B"]);
    expect(parsed.questions[0].stemText).not.toContain("道尔顿提出原子学说");
    expect(parsed.questions[0].regions).toHaveLength(1);
    const answerLine = parsed.pages[0].textLines.find((line) => line.text.includes("【答案】A"));
    expect(answerLine).toBeDefined();
    expect(parsed.questions[0].regions[0].y + parsed.questions[0].regions[0].h).toBeLessThan(answerLine!.y);
    const pageImage = await makePng(1200, 1600, { r: 255, g: 255, b: 255 });
    const ingested = await ingestSourceMaterial({ title: "合成讲义", mimeType: "application/pdf", buffer: pdf, pageImages: [pageImage] });
    const agentAttempt = await captureQuestionFromMaterial({ materialId: ingested.material.id, questionNo: "例题 1-1", createdBy: "agent" });
    expect(agentAttempt.status).toBe("needs_manual_region");
    const teacherCapture = await captureQuestionFromMaterial({ materialId: ingested.material.id, questionNo: "例题 1-1", createdBy: "teacher" });
    expect(teacherCapture.status).toBe("captured");
  });
  it("parses PDF with shared stem, cross-page Q3 stitching, missing analysis status, and SHA-256 deduplication", async () => {
    const pdfBuffer = buildTestPdf([
      [
        { x: 60, y: 740, text: "1. 下列气体中属于酸性氧化物的是 CO₂" },
        { x: 60, y: 690, text: "【阅读】阅读下列材料回答第 2-3 题：实验室制取氯气并探究其性质。" },
        { x: 60, y: 650, text: "2. 实验室常用浓盐酸与二氧化锰共热制备氯气。" },
        { x: 60, y: 180, text: "第 3 题：将氯气通入紫色石蕊试液中，如图1所示观察现象。" },
        { x: 60, y: 140, text: "(1) 描述试液颜色变化。" },
      ],
      [
        { x: 60, y: 740, text: "(2) 写出氯气与水反应的化学方程式。" },
        { x: 60, y: 700, text: "【答案】先变红后褪色；Cl₂ + H₂O ⇌ HCl + HClO" },
      ],
    ]);
    const page1Png = await makePng(1200, 1600, { r: 245, g: 248, b: 255 });
    const page2Png = await makePng(1200, 1600, { r: 255, g: 248, b: 245 });

    const ing1 = await ingestSourceMaterial({
      title: "合成化学试卷A",
      mimeType: "application/pdf",
      buffer: pdfBuffer,
      pageImages: [page1Png, page2Png],
      originNote: "测试合成试卷",
    });
    expect(ing1.deduplicated).toBe(false);
    expect(ing1.pageRasterAssetIds).toHaveLength(2);
    expect(ing1.parsed.questions).toHaveLength(3);

    const q3Parsed = ing1.parsed.questions.find((q) => q.questionNo === "3");
    expect(q3Parsed).toBeDefined();
    expect(q3Parsed!.hasCrossPage).toBe(true);
    expect(q3Parsed!.hasSharedStem).toBe(true);
    expect(q3Parsed!.sharedStemText).toContain("实验室制取氯气");
    expect(q3Parsed!.analysisStatus).toBe("pending_supplement");
    expect(q3Parsed!.regions).toHaveLength(3); // Shared stem and both question pages.

    // Repeat ingest is idempotent by SHA-256
    const ingDup = await ingestSourceMaterial({
      title: "合成化学试卷A-重复",
      mimeType: "application/pdf",
      buffer: pdfBuffer,
    });
    expect(ingDup.deduplicated).toBe(true);
    expect(ingDup.material.id).toBe(ing1.material.id);

    expect(await captureQuestionFromMaterial({ materialId: ing1.material.id, questionNo: "3" }))
      .toMatchObject({ integrity: "incomplete" });
    const diagram = await storeQuestionAsset(page1Png, "diagram_crop", "image/png");
    // Capture Q3 -> stitched cross-page image & pending_supplement
    const cap1 = await captureQuestionFromMaterial({
      materialId: ing1.material.id, diagramAssetIds: [diagram.id],
      questionNo: "第 3 题",
    });
    expect(cap1.status).toBe("captured");
    if (cap1.status !== "captured") return;
    expect(cap1.deduplicated).toBe(false);
    expect(cap1.appearance.hasCrossPage).toBe(true);
    expect(cap1.appearance.hasSharedStem).toBe(true);
    expect(cap1.version.analysisStatus).toBe("pending_supplement");
    expect(cap1.version.originalImageAssetId).toBeTruthy();

    const stitched = await readQuestionAsset(cap1.version.originalImageAssetId!);
    expect(stitched.asset.height).toBeGreaterThan(80);

    // Repeat capture on same material + questionNo is idempotent
    const capDup = await captureQuestionFromMaterial({
      materialId: ing1.material.id,
      questionNo: "3",
    });
    expect(capDup.status).toBe("captured");
    if (capDup.status === "captured") {
      expect(capDup.deduplicated).toBe(true);
      expect(capDup.question.id).toBe(cap1.question.id);
    }

    // Separate paper with similar text does NOT silently merge; targetQuestionId shares explicitly
    const pdfB = buildTestPdf([[{ x: 60, y: 740, text: "1. 将氯气通入紫色石蕊试液中，观察现象。" }]]);
    const ingB = await ingestSourceMaterial({ title: "试卷B", mimeType: "application/pdf", buffer: pdfB });
    const capSimilar = await captureQuestionFromMaterial({ materialId: ingB.material.id, questionNo: "1" });
    expect(capSimilar).toMatchObject({ status: "needs_manual_region", integrity: "incomplete" });
    await ingestSourceMaterial({ title: "试卷B", mimeType: "application/pdf", buffer: pdfB, pageImages: [page1Png] });
    const repaired = await captureQuestionFromMaterial({ materialId: ingB.material.id, questionNo: "1" });
    expect(repaired.status).toBe("captured");
    if (repaired.status === "captured") {
      expect(repaired.question.id).not.toBe(cap1.question.id);
    }

    const pdfC = buildTestPdf([[{ x: 60, y: 740, text: "5. 氯气通入石蕊试液（复用题）。" }]]);
    const ingC = await ingestSourceMaterial({ title: "试卷C", mimeType: "application/pdf", buffer: pdfC, pageImages: [page1Png] });
    const capShared = await captureQuestionFromMaterial({
      materialId: ingC.material.id,
      questionNo: "5",
      targetQuestionId: cap1.question.id,
      maxScore: 6,
    });
    expect(capShared.status).toBe("captured");
    if (capShared.status === "captured") {
      expect(capShared.question.id).toBe(cap1.question.id);
      expect(capShared.question.appearances).toHaveLength(2);
      expect(capShared.appearance.questionNo).toBe("5");
      expect(capShared.appearance.maxScore).toBe(6);
    }
  });

  it("extracts DOCX chemical subscripts/superscripts & OMML without [FORMULA], embeds diagrams, and rejects student answer leaks", async () => {
    const diagramPng = await makePng(180, 120, { r: 220, g: 240, b: 220 });
    const docxBuf = buildSampleDocx(diagramPng);
    const parsed = await parseSourceMaterial({ buffer: docxBuf, mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", title: "化学DOCX卷" });
    expect(parsed.questions).toHaveLength(1);
    const q1 = parsed.questions[0];
    expect(q1.stemText).toContain("H₂SO₄");
    expect(q1.stemText).toContain("SO₂");
    expect(q1.stemText).toContain("SO₄²⁻");
    expect(q1.stemText).not.toContain("[FORMULA]");
    expect(q1.stemText).not.toContain("【学生作答】");
    expect(q1.hasLeakMarkers).toBe(true);

    const ing = await ingestSourceMaterial({
      title: "化学DOCX卷",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: docxBuf,
    });
    const cap = await captureQuestionFromMaterial({ materialId: ing.material.id, questionNo: "1" });
    expect(cap.status).toBe("captured");
    if (cap.status !== "captured") return;
    expect(cap.version.diagramAssetIds).toHaveLength(1);

    // Explicit leak override or response_crop asset must be rejected
    await expect(captureQuestionFromMaterial({
      materialId: ing.material.id,
      questionNo: "2",
      stemOverride: "学生作答：选A",
    })).rejects.toThrow(StudentAnswerLeakError);

    const respCrop = await storeQuestionAsset(await makePng(50, 50, { r: 10, g: 10, b: 10 }), "response_crop", "image/png");
    await expect(reviseQuestionVersion({
      questionId: cap.question.id, expectedVersionId: cap.version.id,
      changeKind: "ocr_correction",
      originalImageAssetId: respCrop.id,
    })).rejects.toThrow(StudentAnswerLeakError);

    // SVG ingestion smoke check
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect width="100" height="80"/></svg>', "utf8");
    const svgIng = await ingestSourceMaterial({ title: "SVG装置图", mimeType: "image/svg+xml", buffer: svgBuf });
    expect(svgIng.parsed.needsManualRegion).toBe(true);
  });

  it("handles image fallback -> needs_manual_region -> confirmQuestionCaptureRegions -> OCR v2 revision -> AI/teacher annotations", async () => {
    const imgBuf = await makePng(800, 1000, { r: 250, g: 250, b: 240 });
    const ing = await ingestSourceMaterial({ title: "拍照卷", mimeType: "image/png", buffer: imgBuf });
    expect(ing.parsed.needsManualRegion).toBe(true);

    const pending = await captureQuestionFromMaterial({ materialId: ing.material.id, questionNo: "4" });
    expect(pending.status).toBe("needs_manual_region");
    if (pending.status !== "needs_manual_region") return;

    const confirmed = await confirmQuestionCaptureRegions({
      draftId: pending.draftId,
      regions: [{ page: 1, x: 20, y: 40, w: 400, h: 220 }],
      overrides: { stemText: "初始OCR：H2O2 分解", answerText: "2H₂O₂ = 2H₂O + O₂↑" },
    });
    expect(confirmed.status).toBe("captured");
    if (confirmed.status !== "captured") return;
    expect(confirmed.version.versionNumber).toBe(1);
    expect(confirmed.version.analysisStatus).toBe("pending_supplement");
    expect(confirmed.version.originalImageAssetId).toBeTruthy();

    const draftRow = await prisma.questionCaptureDraft.findUnique({ where: { id: pending.draftId } });
    expect(draftRow?.status).toBe("confirmed");

    // OCR correction creates v2 while preserving v1 immutably
    const revised = await reviseQuestionVersion({
      questionId: confirmed.question.id, expectedVersionId: confirmed.version.id,
      changeKind: "ocr_correction",
      stemText: "纠错后：2H₂O₂ 在 MnO₂ 催化下分解",
      analysisText: "MnO₂ 作催化剂加快反应速率。",
      changeNote: "修正分子式下标并补解析",
    });
    const stale = { questionId: confirmed.question.id, expectedVersionId: confirmed.version.id,
      changeKind: "ocr_correction" as const, stemText: "过期修订" };
    await expect(reviseQuestionVersion(stale)).rejects.toThrow(/版本已变化/);
    expect(AgentOperationSchema.safeParse({ ...stale, operation: "revise_question_version", createdBy: "teacher" }).success).toBe(false);
    expect(revised.version.versionNumber).toBe(2);
    expect(revised.version.changeKind).toBe("ocr_correction");
    expect(revised.question.currentVersionId).toBe(revised.version.id);
    expect(revised.question.analysisStatus).toBe("complete");
    expect(revised.question.versions).toHaveLength(2);
    expect(revised.question.versions[0].stemText).toBe("初始OCR：H2O2 分解");

    // Annotations: AI candidate vs Teacher confirmation superseding it
    const aiAnn = await addQuestionAnnotation({
      questionId: confirmed.question.id,
      dimension: "认知要求",
      tag: "基础记忆",
      description: "AI初标",
      source: "ai",
    });
    const teacherAnn = await addQuestionAnnotation({
      questionId: confirmed.question.id,
      dimension: "认知要求",
      tag: "实验原理分析",
      description: "教师确认标签",
      source: "teacher",
      supersedesId: aiAnn.id,
    });
    expect(teacherAnn.isActive).toBe(true);
    const detail = await getQuestionDetail(confirmed.question.id);
    expect(detail?.annotations.find((a) => a.id === aiAnn.id)?.isActive).toBe(false);
    expect(detail?.annotations.find((a) => a.id === teacherAnn.id)?.isActive).toBe(true);
  });

  // QB-02A-R2 兼容性重写：原「db_py 幂等导入」用例断言的写入 API（importedSources/
  // importedQuestions/deduplicatedSources…）已随 P1-4 删除（旧实现保留在 git 历史，
  // QB-02B 重新设计后再接线）。本用例改为验证：db_py schema 被显式拒绝、
  // 计划构建对源库与目标路径零写入。不再假装旧功能仍支持。
  it("rejects db_py schema and writes nothing to source db or target path", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chem-qb-import-test-"));
    tempDirs.push(tmpDir);
    const archiveDir = path.join(tmpDir, "archive");
    fs.mkdirSync(path.join(archiveDir, "assets"), { recursive: true });

    const srcBytes = Buffer.from("%PDF-1.4\n%synthetic-chem-qb-source\n", "utf8");
    const srcSha = createHash("sha256").update(srcBytes).digest("hex");
    fs.writeFileSync(path.join(archiveDir, "paper1.pdf"), srcBytes);
    const cropPng = await makePng(160, 90, { r: 235, g: 240, b: 250 });
    fs.writeFileSync(path.join(archiveDir, "assets", "q1.png"), cropPng);

    const dbPath = path.join(tmpDir, "chem_qb.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE sources (id TEXT PRIMARY KEY, sha256 TEXT UNIQUE, original_path TEXT, original_name TEXT, folder_hints_json TEXT, ext TEXT, file_size INTEGER, archive_path TEXT, created_at TEXT);
      CREATE TABLE assets (id TEXT PRIMARY KEY, source_id TEXT, asset_type TEXT, file_path TEXT, page_num INTEGER, created_at TEXT);
      CREATE TABLE questions (id TEXT PRIMARY KEY, source_id TEXT, primary_asset_id TEXT, level TEXT, grade TEXT, question_type TEXT, knowledge_points_json TEXT, prerequisites_json TEXT, original_number TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE revisions (id TEXT PRIMARY KEY, question_id TEXT, version INTEGER, content_json TEXT, source TEXT, model_name TEXT, created_at TEXT);
      CREATE TABLE annotations (id TEXT PRIMARY KEY, question_id TEXT, dimension TEXT, tag TEXT, description TEXT, evidence TEXT, target_part TEXT, source TEXT, model_name TEXT, supersedes_id TEXT, is_active INTEGER, created_at TEXT);
    `);
    db.prepare("INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      "src_1", srcSha, "/fake/paper1.pdf", "合成chem-qb试卷.pdf", "[]", ".pdf", srcBytes.length, "archive/paper1.pdf", "2026-12-01T00:00:00Z",
    );
    db.prepare("INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)").run(
      "ast_1", "src_1", "crop", "assets/q1.png", 1, "2026-12-01T00:00:00Z",
    );
    db.prepare("INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)").run(
      "ast_missing", "src_1", "crop", "assets/does_not_exist.png", 1, "2026-12-01T00:00:00Z",
    );
    db.prepare("INSERT INTO questions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      "q_chem_1", "src_1", "ast_1", "L2", "高一", "实验题", '["离子检验"]', '["酸碱盐"]', "7", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z",
    );
    db.prepare("INSERT INTO revisions VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "rev_1", "q_chem_1", 1, JSON.stringify({ stem: "检验 SO₄²⁻ 的离子反应", parts: [], raw_answer: "Ba²⁺ + SO₄²⁻ = BaSO₄↓", raw_analysis: "" }), "ai", "qwen", "2026-12-01T00:00:00Z",
    );
    db.prepare("INSERT INTO revisions VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "rev_2", "q_chem_1", 2, JSON.stringify({ stem: "检验 SO₄²⁻ 的规范步骤与离子方程式", parts: [], raw_answer: "先加稀盐酸无现象，再加 BaCl₂", raw_analysis: "排除 CO₃²⁻、Ag⁺ 干扰" }), "teacher", "", "2026-12-01T00:01:00Z",
    );
    db.prepare("INSERT INTO annotations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      "ann_1", "q_chem_1", "易错点", "未酸化直接加钡盐", "干扰离子检验", "先加稀盐酸", "all", "teacher", "", null, 1, "2026-12-01T00:02:00Z",
    );
    db.close();

    // 拒绝 + 零写入验证（合成目标路径不得被创建；源库字节不得变化）
    const targetDb = path.join(tmpDir, "target-not-created.db");
    const dbBytesBefore = fs.readFileSync(dbPath);
    const res = await importFromChemQb({ dbPath, archiveDir, targetDbPath: targetDb });
    expect(res.schemaKind).toBe("unsupported");
    expect(res.schemaErrors.some((e) => e.startsWith("SCHEMA_UNSUPPORTED"))).toBe(true);
    expect(res.applyAllowed).toBe(false);
    expect(res.questions).toHaveLength(0);
    expect(res.counts.total).toBe(0);
    expect(fs.existsSync(targetDb)).toBe(false);
    expect(fs.readFileSync(dbPath)).toEqual(dbBytesBefore);
  });
});

it("imports one source atomically, retries with shared diagrams and opens search results", async () => {
  const target = assertSafeTestDatabaseUrl();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chem-source-"));
  tempDirs.push(root);
  const mediaRoot = studentMediaRoot();
  fs.mkdirSync(mediaRoot, { recursive: true });
  const png = await makePng(61, 42, { r: 11, g: 58, b: 130 });
  const doc = buildSampleDocx(png);
  const sha = createHash("sha256").update(doc).digest("hex");
  fs.writeFileSync(path.join(root, "figure.png"), png);
  fs.writeFileSync(path.join(root, "sample.docx"), doc);
  const file = path.join(root, "source.db");
  const source = new DatabaseSync(file);
  source.exec(`
    CREATE TABLE documents(sha256 TEXT PRIMARY KEY,name TEXT,rel_path TEXT,has_answer TEXT);
    CREATE TABLE questions(id TEXT PRIMARY KEY,doc_sha256 TEXT,q_seq INTEGER,q_num TEXT,stem TEXT,raw_text TEXT,
      options_json TEXT,answer TEXT,analysis TEXT,knowledge_tags TEXT,has_image INTEGER,images_json TEXT,has_formula INTEGER,split_status TEXT);
    INSERT INTO documents VALUES('${sha}','合成检索样本','sample.docx','解析版');
  `);
  for (const n of [1,2]) source.prepare(`INSERT INTO questions VALUES(?,?,?,?,?,?,'[]','A','示例解析','[]',1,'["figure.png"]',0,'done')`)
    .run("sample"+n, sha, n, n === 1 ? "3(甲)" : "", "合成检索样本"+n+" ![](figure.png)", "合成题 ![](figure.png)");
  source.close();
  const run = () => spawnSync(process.execPath, ["--import", "tsx", "scripts/import-from-chem-qb.ts",
    "--db", file, "--archive", root, "--target-db", target, "--media-root", mediaRoot, "--apply"], { encoding: "utf8" });
  const db = new DatabaseSync(target);
  db.exec(`CREATE TRIGGER test_qb_abort BEFORE INSERT ON QuestionVersion WHEN NEW.stemText LIKE '合成检索样本2%'
    BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END;`);
  try {
    expect(run().stderr).toContain("synthetic rollback");
    expect(await prisma.sourceMaterial.findUnique({ where: { sha256: sha } })).toBeNull();
    expect(await prisma.questionVersion.count({ where: { stemText: { startsWith: "合成检索样本1" } } })).toBe(0);
  } finally { db.exec("DROP TRIGGER test_qb_abort"); db.close(); }
  const result = run();
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(JSON.parse(result.stdout).inserted).toBe(2);
  expect(JSON.parse(run().stdout).planned.skip_duplicate).toBe(2);
  const found = await queryQuestions({ searchText: "合成检索样本1" });
  expect(found.total).toBe(1);
  const detail = await getImportedQuestion(found.items[0].questionId);
  expect(detail.currentVersion?.answerText).toBe("A");
  expect(detail.appearances[0]).toMatchObject({ questionNo: "3(甲)", pageStart: null, pageEnd: null, materialPageCount: null });
  expect(QuestionSourceAppearanceDtoSchema.safeParse(detail.appearances[0]).success).toBe(true);
  for (const pages of [[null,2],[1,null],[3,2],[0,1]]) {
    expect(QuestionSourceAppearanceDtoSchema.safeParse({ ...detail.appearances[0], pageStart: pages[0], pageEnd: pages[1] }).success).toBe(false);
  }
  expect(await readQuestionAsset(detail.currentVersion!.diagramAssetIds[0])).toMatchObject({ buffer: png });
  const changed = new DatabaseSync(file);
  changed.exec("UPDATE questions SET answer='B' WHERE q_seq=1");
  changed.close();
  const conflict = run();
  expect(conflict.status).toBe(2);
  expect(JSON.parse(conflict.stdout).planned.conflict).toBe(1);
  expect((await getImportedQuestion(found.items[0].questionId)).currentVersion?.answerText).toBe("A");
  const roles = new DatabaseSync(file);
  roles.exec("UPDATE questions SET answer='A'; UPDATE documents SET has_answer='原卷'");
  roles.prepare("INSERT INTO questions VALUES(?,?,?,?,?,?,'[]','','','[]',0,'[]',0,'done')")
    .run("sample3", sha, 3, "", "合成无答案", "合成无答案");
  roles.close();
  const missing = run();
  expect(missing.status).toBe(2);
  expect(JSON.parse(missing.stdout).missingAnswer).toBe(1);
  expect((await queryQuestions({ searchText: "合成无答案" })).total).toBe(0);
  const answers = new DatabaseSync(file);
  answers.exec("UPDATE documents SET has_answer='仅答案'; UPDATE questions SET answer='C' WHERE q_seq=3");
  answers.close();
  const pending = run();
  expect(pending.status, pending.stderr).toBe(0);
  const item = (await queryQuestions({ searchText: "合成无答案" })).items[0];
  expect(item.analysisStatus).toBe("pending_supplement");
  expect(item.appearances[0].questionNo).toBe("q3");
  const unsafe = new DatabaseSync(file);
  unsafe.prepare("INSERT INTO questions VALUES(?,?,?,?,?,?,'[]','C','','[]',0,'[]',0,'done')")
    .run("sample4", sha, 4, "", "【学生作答】合成内容", "合成内容");
  unsafe.close();
  expect(run().stderr).toContain("STUDENT_RESPONSE_REFUSED");
}, 30000);
