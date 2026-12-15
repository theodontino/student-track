import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { bankWordForTargets } from "@/services/bank-word";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import { ServiceError } from "@/services/service-error";
import { studentMediaRoot } from "@/services/student-media-storage";

function paragraphs(buffer: Buffer): string[] {
  const json = execFileSync("python3", ["-c", [
    "from docx import Document",
    "import io,json,sys",
    "doc = Document(io.BytesIO(sys.stdin.buffer.read()))",
    "print(json.dumps([p.text for p in doc.paragraphs]))",
  ].join("\n")], { input: buffer, encoding: "utf8" });
  return JSON.parse(json);
}

function inspectDocx(buffer: Buffer): { documentXml: string; entries: string[] } {
  const json = execFileSync("python3", ["-c", [
    "import io,json,sys,zipfile",
    "zf = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))",
    "print(json.dumps({'entries': zf.namelist(), 'documentXml': zf.read('word/document.xml').decode('utf8')}))",
  ].join("\n")], { input: buffer, encoding: "utf8" });
  return JSON.parse(json);
}

async function makePngBuffer(): Promise<Buffer> {
  return sharp({
    create: { width: 12, height: 12, channels: 3, background: { r: 30, g: 90, b: 160 } },
  }).png().toBuffer();
}

const cleanup = {
  questionIds: [] as string[],
  materialIds: [] as string[],
  assetIds: [] as string[],
};

afterEach(async () => {
  for (const id of cleanup.questionIds.splice(0)) {
    await prisma.question.deleteMany({ where: { id } });
  }
  for (const id of cleanup.materialIds.splice(0)) {
    await prisma.sourceMaterial.deleteMany({ where: { id } });
  }
  for (const id of cleanup.assetIds.splice(0)) {
    const row = await prisma.questionAsset.findUnique({ where: { id }, select: { relativeLocator: true } });
    if (row) {
      await fs.rm(path.join(studentMediaRoot(), row.relativeLocator), { force: true });
      await prisma.questionAsset.deleteMany({ where: { id } });
    }
  }
});

async function createTestMaterial(suffix: string) {
  const pdf = Buffer.from(`%PDF-1.4 ${suffix}`);
  const fileAsset = await storeQuestionAsset(pdf, "source_material", "application/pdf");
  cleanup.assetIds.push(fileAsset.id);
  const mat = await prisma.sourceMaterial.create({
    data: {
      sha256: createHash("sha256").update(pdf).digest("hex"),
      title: `测试卷-${suffix}`,
      sourceKind: "pdf",
      fileAssetId: fileAsset.id,
      mimeType: "application/pdf",
      pageCount: 1,
    },
  });
  cleanup.materialIds.push(mat.id);
  return mat;
}

const lesson = {
  title: "氧化还原反应",
  goal: "辨别化合价变化",
  notes: "内部备注",
  walkMinutes: 4,
  carryMinutes: 1,
  activities: [
    { role: "导入", minutes: 3, instruction: "先提问再展示" },
    { role: "巩固", minutes: 12, instruction: "核查电子转移" },
  ],
};

const singleLesson = {
  title: "元素化合物专题",
  goal: "掌握硫酸铜与浓硫酸反应",
  activities: [{ role: "精讲", minutes: 8, instruction: "核对化学方程式配平" }],
};

describe("M3 lesson Word", () => {
  it("rejects misaligned activities before loading questions", async () => {
    await expect(bankWordForTargets({
      mode: "student", lesson, targets: [{ questionId: "test-missing" }],
    })).rejects.toThrow("教学环节必须与导出题目逐一对应");
  });

  it("binds activities to pinned versions without leaking lesson notes into handouts", async () => {
    const q = await prisma.question.create({
      data: {
        versions: { create: [1, 2].map(versionNumber => ({
          versionNumber, stemText: "练习题干" + versionNumber,
          answerText: "参考解答", analysisText: "示例解析",
          createdBy: "teacher", changeKind: versionNumber === 1 ? "initial_capture" : "content_revision",
        })) },
      },
      include: { versions: { orderBy: { versionNumber: "desc" } } },
    });
    cleanup.questionIds.push(q.id);
    const targets = q.versions.map(v => ({ questionId: q.id, versionId: v.id }));
    const teacher = paragraphs(await bankWordForTargets({ mode: "teacher", lesson, targets })).join("\n");
    expect(teacher).toContain("氧化还原反应（教师版）");
    expect(teacher).toContain("【教学目标】辨别化合价变化");
    expect(teacher).toMatch(/导入 · 3 分钟\n练习题干2\n【教学提示】先提问再展示/);
    expect(teacher).toMatch(/巩固 · 12 分钟\n练习题干1\n【教学提示】核查电子转移/);
    expect(teacher).toContain("【课堂安排 · 20 分钟】第1题 3 分　第2题 12 分　巡堂 4 分　处理遗留 1 分");
    expect(teacher).toContain("参考解答");
    expect(teacher).toContain("示例解析");

    const student = paragraphs(await bankWordForTargets({ mode: "student", lesson, targets }));
    expect(student).toEqual([
      lesson.title, "1．练习", "练习题干2", "", "", "", "", "2．练习", "练习题干1", "", "", "", "",
    ]);
    const legacy = paragraphs(await bankWordForTargets({ mode: "student", targets }));
    expect(legacy).toEqual([
      "化学练习", "1．练习", "练习题干2", "", "", "", "2．练习", "练习题干1", "", "", "",
    ]);
  });

  it("rejects image-only stem with unverified originalImageAssetId in student mode", async () => {
    const png = await makePngBuffer();
    const orig = await storeQuestionAsset(png, "question_crop", "image/png");
    cleanup.assetIds.push(orig.id);
    const q = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "[IMAGE]", analysisStatus: "pending_supplement",
          originalImageAssetId: orig.id,
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(q.id);
    await expect(bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: q.id, versionId: q.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects refs mapping page_raster into student prompt", async () => {
    const suffix = randomUUID().slice(0, 8);
    const mat = await createTestMaterial(suffix);
    const pageRaster = await storeQuestionAsset(await makePngBuffer(), "page_raster", "image/png");
    cleanup.assetIds.push(pageRaster.id);
    const q = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "根据下图回答：\n![](raw-page.png)",
          originalImageAssetId: pageRaster.id,
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(q.id);
    await prisma.bankIntake.create({
      data: {
        id: `intake-${suffix}`,
        materialId: mat.id,
        fingerprint: createHash("sha256").update(suffix).digest("hex"),
        questionId: q.id,
        originalJson: "{}",
        imagesJson: JSON.stringify([{ id: pageRaster.id, ref: "raw-page.png" }]),
        issues: "[]",
      },
    });
    await expect(bankWordForTargets({
      mode: "student",
      targets: [{ questionId: q.id, versionId: q.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });

  it("embeds teacher-verified clean question_crop PNG for image-based student prompt", async () => {
    const crop = await storeQuestionAsset(await makePngBuffer(), "question_crop", "image/png");
    cleanup.assetIds.push(crop.id);
    const q = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "请观察实验图示：\n[IMAGE]",
          analysisStatus: "pending_supplement",
          originalImageAssetId: crop.id,
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(q.id);
    const v = q.versions[0]!;
    await prisma.questionAnnotation.create({
      data: {
        questionId: q.id,
        questionVersionId: v.id,
        dimension: "image_semantics",
        tag: "verified_diagram",
        targetPart: "original_image",
        description: "硫酸铜结晶实验装置图",
        source: "teacher",
        isActive: true,
      },
    });
    const docx = await bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: q.id, versionId: v.id }],
    });
    const { entries, documentXml } = inspectDocx(docx);
    expect(entries.some((e) => e.startsWith("word/media/") && e.endsWith(".png"))).toBe(true);
    expect(documentXml).toContain("请观察实验图示");
    expect(documentXml).not.toContain("[IMAGE]");
  });

  it("skips trace-only originalImageAssetId cleanly for text-only student stem", async () => {
    const traceScan = await storeQuestionAsset(await makePngBuffer(), "page_raster", "image/png");
    cleanup.assetIds.push(traceScan.id);
    const q = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "写出碳酸钠水解的离子方程式：$CO_3^{2-} + H_2O \\rightleftharpoons HCO_3^- + OH^-$",
          originalImageAssetId: traceScan.id,
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(q.id);
    const docx = await bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: q.id, versionId: q.versions[0]!.id }],
    });
    const { entries, documentXml } = inspectDocx(docx);
    expect(entries.some((e) => e.startsWith("word/media/"))).toBe(false);
    expect(documentXml).toContain("碳酸钠水解");
    expect(documentXml).toContain("w:vertAlign");
  });

  it("renders prose and Markdown table chemistry formulas into clean OOXML without raw LaTeX", async () => {
    const stem = [
      "反应：$\\ce{Cu + 2H2SO4(浓) ->[\\Delta] CuSO4 + SO2 ^ + 2H2O}$，产物离子含 $Fe^{3+}$ 与 $SO_4^{2-}$。",
      "| 试剂 | 化学式 | 现象 |",
      "| --- | --- | --- |",
      "| 胆矾 | $\\ce{CuSO4.5H2O}$ | 蓝色晶体 |",
      "| 熟石灰 | $\\ce{Ca(OH)2}$ | 微溶碱 |",
    ].join("\n");
    const q = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: stem,
          answerText: "$\\ce{SO2}$ 使品红褪色",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(q.id);
    const docx = await bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: q.id, versionId: q.versions[0]!.id }],
    });
    const { documentXml } = inspectDocx(docx);
    expect(documentXml).toContain("w:vertAlign");
    expect(documentXml).toContain("w:tbl");
    expect(documentXml).toContain("w:tblHeader");
    expect(documentXml).toContain("w:cantSplit");
    expect(documentXml).toContain("△");
    expect(documentXml).toContain("→");
    expect(documentXml).toContain("↑");
    expect(documentXml).not.toContain("\\ce{");
    expect(documentXml).not.toContain("$");
  });

  it("fails closed with 400 on [FORMULA], unknown LaTeX command, and corrupt PNG", async () => {
    const qFormula = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "反应物 [FORMULA] 与稀硫酸反应",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qFormula.id);
    await expect(bankWordForTargets({
      mode: "student",
      targets: [{ questionId: qFormula.id, versionId: qFormula.versions[0]!.id }],
    })).rejects.toBeInstanceOf(ServiceError);
    await expect(bankWordForTargets({
      mode: "student",
      targets: [{ questionId: qFormula.id, versionId: qFormula.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });

    const qUnknownCmd = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "计算 $\\unknowncmd{x}$ 的值",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qUnknownCmd.id);
    await expect(bankWordForTargets({
      mode: "student",
      targets: [{ questionId: qUnknownCmd.id, versionId: qUnknownCmd.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });

    const corruptPng = await storeQuestionAsset(Buffer.from("not-a-valid-png"), "diagram_crop", "image/png");
    cleanup.assetIds.push(corruptPng.id);
    const qCorrupt = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "观察图：",
          diagramAssetIdsJson: JSON.stringify([corruptPng.id]),
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qCorrupt.id);
    await expect(bankWordForTargets({
      mode: "student",
      targets: [{ questionId: qCorrupt.id, versionId: qCorrupt.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects bare LaTeX commands outside $ delimiters", async () => {
    const qBare = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "写出 \\ce{H2SO4} 与铜反应的方程式",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qBare.id);
    await expect(bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: qBare.id, versionId: qBare.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });

  it("renders \\frac{1}{2x} as 1/(2x) and rejects nested frac", async () => {
    const qFrac = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "浓度计算：$\\frac{1}{2x}$ 与 $\\frac{a}{b}^{2}$、$\\frac{1}{2}x$、$\\frac{1}{2}\\frac{a}{b}$",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qFrac.id);
    const docx = await bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: qFrac.id, versionId: qFrac.versions[0]!.id }],
    });
    const text = paragraphs(docx).join("\n");
    expect(text).toContain("1/(2x)");
    expect(text).toContain("(a/b)2、(1/2)x、(1/2)(a/b)");
    const { documentXml } = inspectDocx(docx);
    expect(documentXml).toMatch(/<w:t>\)<\/w:t><\/w:r><w:r><w:rPr>[^]*?<w:vertAlign w:val="superscript"\/><\/w:rPr><w:t>2<\/w:t>/);

    const qNested = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "繁分式：$\\frac{a}{\\frac{b}{c}}$",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qNested.id);
    await expect(bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: qNested.id, versionId: qNested.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects nested syntax inside text/mathrm wrappers while allowing plain \\text{浓}", async () => {
    const qAllowed = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "试剂：$H_2SO_4(\\text{浓})$",
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qAllowed.id);
    const docx = await bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: qAllowed.id, versionId: qAllowed.versions[0]!.id }],
    });
    expect(paragraphs(docx).join("\n")).toContain("(浓)");

    for (const badFormula of ["$\\mathrm{H_2SO_4}$", "$\\text{\\unknown}$", "$\\text{a^2}$"]) {
      const qBad = await prisma.question.create({
        data: {
          versions: { create: {
            versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
            stemText: `非法嵌套：${badFormula}`,
          } },
        },
        include: { versions: true },
      });
      cleanup.questionIds.push(qBad.id);
      await expect(bankWordForTargets({
        mode: "student",
        lesson: singleLesson,
        targets: [{ questionId: qBad.id, versionId: qBad.versions[0]!.id }],
      })).rejects.toMatchObject({ status: 400 });
    }
  });

  it("rejects disallowed asset kinds and unreadable_diagram in non-original diagramAssetIds", async () => {
    for (const kind of ["page_raster", "source_material", "response_crop"] as const) {
      const asset = await storeQuestionAsset(await makePngBuffer(), kind, "image/png");
      cleanup.assetIds.push(asset.id);
      const q = await prisma.question.create({
        data: {
          versions: { create: {
            versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
            stemText: "根据图示判断：",
            diagramAssetIdsJson: JSON.stringify([asset.id]),
          } },
        },
        include: { versions: true },
      });
      cleanup.questionIds.push(q.id);
      await expect(bankWordForTargets({
        mode: "student",
        lesson: singleLesson,
        targets: [{ questionId: q.id, versionId: q.versions[0]!.id }],
      })).rejects.toMatchObject({ status: 400 });
    }

    const diagram = await storeQuestionAsset(await makePngBuffer(), "diagram_crop", "image/png");
    cleanup.assetIds.push(diagram.id);
    const qUnreadable = await prisma.question.create({
      data: {
        versions: { create: {
          versionNumber: 1, changeKind: "initial_capture", createdBy: "teacher",
          stemText: "观察装置图：",
          diagramAssetIdsJson: JSON.stringify([diagram.id]),
        } },
      },
      include: { versions: true },
    });
    cleanup.questionIds.push(qUnreadable.id);
    await prisma.questionAnnotation.create({
      data: {
        questionId: qUnreadable.id,
        questionVersionId: qUnreadable.versions[0]!.id,
        dimension: "image_semantics",
        tag: "unreadable_diagram",
        targetPart: diagram.id,
        source: "teacher",
        isActive: true,
      },
    });
    await expect(bankWordForTargets({
      mode: "student",
      lesson: singleLesson,
      targets: [{ questionId: qUnreadable.id, versionId: qUnreadable.versions[0]!.id }],
    })).rejects.toMatchObject({ status: 400 });
  });
});
