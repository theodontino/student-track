import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getQuestionAnnotations,
  POST as postQuestionAnnotation,
} from "@/app/api/questions/[id]/annotations/route";
import { POST as postShortlistWord } from "@/app/api/questions/shortlist/word/route";
import { prisma } from "@/lib/prisma";
import {
  formatQuestionPromptSections,
  parseAndValidateAnnotationOutput,
} from "@/lib/question-bank/annotation-validator";
import { libraryList } from "@/services/bank-library";
import { exportSessionShortlistWord } from "@/services/bank-word";
import { storeQuestionAsset } from "@/services/question-asset-storage";
import {
  recordQuestionResponses,
  reorderSessionShortlist,
  replaceShortlistedQuestion,
  shortlistQuestionForSession,
} from "@/services/question-response-service";
import { assertLoopbackUrl, parseAnnotateArgs } from "../../scripts/bank-annotate";

let runtimeRoot = "";
const cleanup = {
  questionIds: [] as string[],
  materialIds: [] as string[],
  studentIds: [] as string[],
  semesterIds: [] as string[],
};

function readDocxXmlEntry(docxBuffer: Buffer, entryName = "word/document.xml"): string {
  // Locate End of Central Directory (EOCD) signature 0x06054b50.
  let eocdOffset = -1;
  for (let i = docxBuffer.length - 22; i >= Math.max(0, docxBuffer.length - 65_557); i--) {
    if (docxBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP buffer: missing EOCD");
  }
  const cdSize = docxBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = docxBuffer.readUInt32LE(eocdOffset + 16);
  const cdEnd = cdOffset + cdSize;

  let cursor = cdOffset;
  while (cursor < cdEnd) {
    if (docxBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header");
    }
    const method = docxBuffer.readUInt16LE(cursor + 10);
    const compressedSize = docxBuffer.readUInt32LE(cursor + 20);
    const nameLen = docxBuffer.readUInt16LE(cursor + 28);
    const extraLen = docxBuffer.readUInt16LE(cursor + 30);
    const commentLen = docxBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = docxBuffer.readUInt32LE(cursor + 42);
    const fileName = docxBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");

    if (fileName === entryName) {
      if (docxBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error("Invalid ZIP local file header");
      }
      const localNameLen = docxBuffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = docxBuffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressed = docxBuffer.subarray(dataStart, dataStart + compressedSize);
      const raw = method === 0 ? compressed : zlib.inflateRawSync(compressed);
      return raw.toString("utf8");
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error(`Entry not found in DOCX: ${entryName}`);
}

beforeEach(async () => {
  cleanup.questionIds = [];
  cleanup.materialIds = [];
  cleanup.studentIds = [];
  cleanup.semesterIds = [];
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "student-track-m21-aw-"));
  vi.stubEnv("STUDENT_TRACK_RUNTIME_ROOT", runtimeRoot);
});

afterEach(async () => {
  try {
    if (cleanup.questionIds.length > 0) {
      await prisma.studentQuestionResponse.deleteMany({
        where: { questionId: { in: cleanup.questionIds } },
      });
      await prisma.lessonQuestionShortlistItem.deleteMany({
        where: { questionId: { in: cleanup.questionIds } },
      });
      await prisma.questionAnnotation.deleteMany({
        where: { questionId: { in: cleanup.questionIds } },
      });
      await prisma.question.deleteMany({
        where: { id: { in: cleanup.questionIds } },
      });
    }
    if (cleanup.materialIds.length > 0) {
      await prisma.sourceMaterial.deleteMany({
        where: { id: { in: cleanup.materialIds } },
      });
    }
    if (cleanup.studentIds.length > 0) {
      await prisma.student.deleteMany({
        where: { id: { in: cleanup.studentIds } },
      });
    }
    if (cleanup.semesterIds.length > 0) {
      await prisma.classSession.deleteMany({
        where: { semesterId: { in: cleanup.semesterIds } },
      });
      await prisma.class.deleteMany({
        where: { semesterId: { in: cleanup.semesterIds } },
      });
      await prisma.semester.deleteMany({
        where: { id: { in: cleanup.semesterIds } },
      });
    }
  } finally {
    vi.unstubAllEnvs();
    if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true });
  }
});

async function seedQuestion(opts: {
  materialId: string;
  questionNo: string;
  stemText: string;
  answerText: string;
  analysisText: string;
}) {
  const q = await prisma.question.create({
    data: { subject: "general", level: "standard", analysisStatus: "complete" },
  });
  const v = await prisma.questionVersion.create({
    data: {
      questionId: q.id,
      versionNumber: 1,
      changeKind: "initial_capture",
      stemText: opts.stemText,
      optionsJson: JSON.stringify(["A. 选项甲", "B. 选项乙"]),
      answerText: opts.answerText,
      analysisText: opts.analysisText,
      createdBy: "teacher",
    },
  });
  await prisma.question.update({
    where: { id: q.id },
    data: { currentVersionId: v.id },
  });
  await prisma.questionSourceAppearance.create({
    data: {
      materialId: opts.materialId,
      questionId: q.id,
      locatorFingerprint: `aw-${opts.materialId}-${opts.questionNo}`,
      questionNo: opts.questionNo,
      pageStart: 1,
      pageEnd: 1,
      regionsJson: JSON.stringify([{ page: 1, x: 10, y: 10, w: 80, h: 40 }]),
    },
  });
  cleanup.questionIds.push(q.id);
  return q;
}

describe("M2.1 annotation validator and local CLI helpers", () => {
  it("formats plain-text sections without escaping quotes and validates grounded fenced JSON", () => {
    const promptText = formatQuestionPromptSections({
      stemText: '阅读提示："不要随意改写原文"。\n第二行条件包含关键参数 X=2。',
      options: ["A. 结论一", "B. 结论二"],
      answerText: "选 A",
      analysisText: "因为关键参数 X=2，所以结论一成立。",
    });
    expect(promptText).toContain("[STEM]");
    expect(promptText).toContain("[OPTIONS]");
    expect(promptText).toContain("[ANSWER]");
    expect(promptText).toContain("[ANALYSIS]");
    expect(promptText).toContain('"不要随意改写原文"');
    expect(promptText).not.toContain('\\"');

    const fenced = [
      "```json",
      JSON.stringify({
        annotations: [
          {
            dimension: "knowledge_point",
            tag: "参数分析",
            description: "依据给定参数判断结论",
            evidence: '阅读提示："不要随意改写原文"。 第二行条件包含关键参数 X=2。',
            targetPart: "stem",
          },
        ],
        uncertainFields: [],
        evidenceGaps: [],
      }),
      "```",
    ].join("\n");

    const okResult = parseAndValidateAnnotationOutput(fenced, promptText);
    expect(okResult.ok).toBe(true);
    expect(okResult.annotations).toHaveLength(1);
    expect(okResult.rejectedReasons).toEqual([]);
  });

  it("rejects malformed JSON, >7 items, missing fields, >60 char description, and typo rewrites in evidence", () => {
    const source = formatQuestionPromptSections({
      stemText: "某溶液含有 Fe2+ 与 Cl- 离子。",
      answerText: "略",
      analysisText: "通过离子检验确定。",
    });

    expect(parseAndValidateAnnotationOutput("{not-valid", source).ok).toBe(false);

    const tooMany = JSON.stringify({
      annotations: Array.from({ length: 8 }, (_, idx) => ({
        dimension: "knowledge_point",
        tag: `标签${idx}`,
        description: "简述",
        evidence: "Fe2+ 与 Cl-",
      })),
    });
    const overLimit = parseAndValidateAnnotationOutput(tooMany, source);
    expect(overLimit.ok).toBe(false);
    expect(overLimit.rejectedReasons.some((r) => r.includes("7"))).toBe(true);

    const missingFields = JSON.stringify({
      annotations: [{ dimension: "knowledge_point", tag: "" }],
    });
    const missingRes = parseAndValidateAnnotationOutput(missingFields, source);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.rejectedReasons.length).toBeGreaterThanOrEqual(2);

    const longDesc = JSON.stringify({
      annotations: [
        {
          dimension: "capability",
          tag: "推断",
          description: "一".repeat(61),
          evidence: "Fe2+ 与 Cl-",
        },
      ],
    });
    expect(parseAndValidateAnnotationOutput(longDesc, source).ok).toBe(false);

    // Silent typo rewrite ("溶夜" instead of "溶液") must fail verbatim grounding.
    const typoRewrite = JSON.stringify({
      annotations: [
        {
          dimension: "knowledge_point",
          tag: "离子检验",
          description: "依据原文",
          evidence: "某溶夜含有 Fe2+",
        },
      ],
    });
    const typoRes = parseAndValidateAnnotationOutput(typoRewrite, source);
    expect(typoRes.ok).toBe(false);
    expect(typoRes.evidenceGaps).toContain("某溶夜含有 Fe2+");
  });

  it("enforces loopback-only URLs and parses annotate CLI args", () => {
    expect(assertLoopbackUrl("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
    expect(() => assertLoopbackUrl("https://api.openai.com/v1/chat/completions")).toThrow();
    const args = parseAnnotateArgs([
      "--limit",
      "5",
      "--question-id",
      "q1,q2",
      "--only-unannotated",
      "--rubric",
      "local-rubric.md",
      "--apply",
    ]);
    expect(args).toEqual({
      limit: 5,
      questionIds: ["q1", "q2"],
      onlyUnannotated: true,
      rubricPath: "local-rubric.md",
      apply: true,
    });
  });
});

describe("M2.1 annotations HTTP API, library listing, and shortlist dual Word export", () => {
  it("handles annotation add/confirm lifecycle and surfaces active annotations in libraryList", async () => {
    const suffix = randomUUID().slice(0, 8);
    const bytes = Buffer.from(`%PDF-1.4 ann-${suffix}`);
    const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
    const mat = await prisma.sourceMaterial.create({
      data: {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        title: `标注测试卷-${suffix}`,
        sourceKind: "pdf",
        fileAssetId: asset.id,
        mimeType: "application/pdf",
        pageCount: 1,
      },
    });
    cleanup.materialIds.push(mat.id);

    const q = await seedQuestion({
      materialId: mat.id,
      questionNo: "1",
      stemText: `标注联调唯一题干-${suffix}`,
      answerText: "答案A",
      analysisText: "解析内容",
    });

    const addReq = new NextRequest(`http://localhost/api/questions/${q.id}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "add",
        dimension: "capability",
        tag: "信息提取",
        description: "从题干提取条件",
        evidence: `标注联调唯一题干-${suffix}`,
        source: "ai",
      }),
    });
    const addRes = await postQuestionAnnotation(addReq, {
      params: Promise.resolve({ id: q.id }),
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as { annotation: { id: string; source: string } };
    expect(added.annotation.source).toBe("ai");

    const listRes = await getQuestionAnnotations(
      new NextRequest(`http://localhost/api/questions/${q.id}/annotations`),
      { params: Promise.resolve({ id: q.id }) },
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { annotations: Array<{ id: string }> };
    expect(listed.annotations.map((a) => a.id)).toContain(added.annotation.id);

    const libBefore = await libraryList("ready", `标注联调唯一题干-${suffix}`, 0);
    expect(libBefore.items).toHaveLength(1);
    expect(libBefore.items[0]?.annotations).toEqual([
      expect.objectContaining({
        id: added.annotation.id,
        source: "ai",
        tag: "信息提取",
      }),
    ]);

    const confirmReq = new NextRequest(`http://localhost/api/questions/${q.id}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "confirm",
        annotationId: added.annotation.id,
      }),
    });
    const confirmRes = await postQuestionAnnotation(confirmReq, {
      params: Promise.resolve({ id: q.id }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmed = (await confirmRes.json()) as {
      annotation: { id: string; source: string; supersedesId: string | null };
    };
    expect(confirmed.annotation.source).toBe("teacher");
    expect(confirmed.annotation.supersedesId).toBe(added.annotation.id);

    // Repeating confirmation on an already superseded annotation returns 409.
    const dupRes = await postQuestionAnnotation(
      new NextRequest(`http://localhost/api/questions/${q.id}/annotations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "confirm", annotationId: added.annotation.id }),
      }),
      { params: Promise.resolve({ id: q.id }) },
    );
    expect(dupRes.status).toBe(409);

    // Missing question returns 404.
    const notFoundRes = await getQuestionAnnotations(
      new NextRequest("http://localhost/api/questions/missing-q/annotations"),
      { params: Promise.resolve({ id: "missing-q" }) },
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("exports reordered & replaced session shortlist to student and teacher DOCX without leaks", async () => {
    const suffix = randomUUID().slice(0, 8);
    const sem = await prisma.semester.create({
      data: { name: `aw-sem-${suffix}`, startDate: "2099-01-01", endDate: "2099-12-31" },
    });
    cleanup.semesterIds.push(sem.id);
    const klass = await prisma.class.create({
      data: { semesterId: sem.id, code: `AW-${suffix}`, name: "导出测试班" },
    });
    const session = await prisma.classSession.create({
      data: {
        code: `20990601${suffix.slice(0, 4)}01`,
        semesterId: sem.id,
        semesterNumber: 1,
        lessonNumber: 1,
        date: "2099-06-01",
        classId: klass.id,
      },
    });
    const student = await prisma.student.create({
      data: { name: "机密学生甲", studentId: `secret-stu-${suffix}`, gender: "男" },
    });
    cleanup.studentIds.push(student.id);
    await prisma.studentClassEnrollment.create({
      data: { studentId: student.id, semesterId: sem.id, classId: klass.id, rosterStatus: "ACTIVE" },
    });

    // Empty shortlist rejects cleanly with 400.
    await expect(exportSessionShortlistWord(session.id, "student")).rejects.toMatchObject({
      status: 400,
    });
    const emptyRes = await postShortlistWord(
      new Request("http://localhost/api/questions/shortlist/word", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: session.id, mode: "student" }),
      }),
    );
    expect(emptyRes.status).toBe(400);

    const bytes = Buffer.from(`%PDF-1.4 word-${suffix}`);
    const asset = await storeQuestionAsset(bytes, "source_material", "application/pdf");
    const mat = await prisma.sourceMaterial.create({
      data: {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        title: `导出测试卷-${suffix}`,
        sourceKind: "pdf",
        fileAssetId: asset.id,
        mimeType: "application/pdf",
        pageCount: 1,
      },
    });
    cleanup.materialIds.push(mat.id);

    const q1 = await seedQuestion({
      materialId: mat.id,
      questionNo: "1",
      stemText: `题干ALPHA-${suffix}`,
      answerText: `机密答案ALPHA-${suffix}`,
      analysisText: `机密解析ALPHA-${suffix}`,
    });
    const q2 = await seedQuestion({
      materialId: mat.id,
      questionNo: "2",
      stemText: `题干BRAVO将被替换-${suffix}`,
      answerText: `机密答案BRAVO-${suffix}`,
      analysisText: `机密解析BRAVO-${suffix}`,
    });
    const q3 = await seedQuestion({
      materialId: mat.id,
      questionNo: "3",
      stemText: `题干CHARLIE-${suffix}`,
      answerText: `机密答案CHARLIE-${suffix}`,
      analysisText: `机密解析CHARLIE-${suffix}`,
    });
    const q4 = await seedQuestion({
      materialId: mat.id,
      questionNo: "4",
      stemText: `题干DELTA替换入-${suffix}`,
      answerText: `机密答案DELTA-${suffix}`,
      analysisText: `机密解析DELTA-${suffix}`,
    });

    const privateAnnotationMarker = `教师私密标注MARKER-${suffix}`;
    await prisma.questionAnnotation.create({
      data: {
        questionId: q1.id,
        dimension: "common_pitfall",
        tag: privateAnnotationMarker,
        description: privateAnnotationMarker,
        evidence: `题干ALPHA-${suffix}`,
        source: "teacher",
      },
    });
    await recordQuestionResponses([
      {
        idempotencyKey: `aw-resp-${suffix}`,
        questionId: q1.id,
        studentId: student.id,
        classId: klass.id,
        sessionId: session.id,
        occurredAt: "2099-06-01",
        submissionStatus: "submitted",
        assistLevel: "independent",
        outcome: "wrong",
        initialAnswerText: `机密作答文本-${suffix}`,
      },
    ]);

    await shortlistQuestionForSession({ targetSessionId: session.id, questionId: q1.id });
    await shortlistQuestionForSession({ targetSessionId: session.id, questionId: q2.id });
    await shortlistQuestionForSession({ targetSessionId: session.id, questionId: q3.id });
    await reorderSessionShortlist({
      targetSessionId: session.id,
      orderedQuestionIds: [q3.id, q2.id, q1.id],
    });
    await replaceShortlistedQuestion({
      targetSessionId: session.id,
      removeQuestionId: q2.id,
      newQuestionId: q4.id,
    });
    // Final active order must be [q3, q4, q1].

    const studentHttpRes = await postShortlistWord(
      new Request("http://localhost/api/questions/shortlist/word", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: session.id, mode: "student" }),
      }),
    );
    expect(studentHttpRes.status).toBe(200);
    const studentDocx = Buffer.from(await studentHttpRes.arrayBuffer());
    const studentXml = readDocxXmlEntry(studentDocx);

    const posStudentQ3 = studentXml.indexOf(`题干CHARLIE-${suffix}`);
    const posStudentQ4 = studentXml.indexOf(`题干DELTA替换入-${suffix}`);
    const posStudentQ1 = studentXml.indexOf(`题干ALPHA-${suffix}`);
    expect(posStudentQ3).toBeGreaterThan(-1);
    expect(posStudentQ4).toBeGreaterThan(posStudentQ3);
    expect(posStudentQ1).toBeGreaterThan(posStudentQ4);
    expect(studentXml).not.toContain(`题干BRAVO将被替换-${suffix}`);

    // Zero answers, analyses, private annotations, or student info in student DOCX.
    expect(studentXml).not.toContain(`机密答案ALPHA-${suffix}`);
    expect(studentXml).not.toContain(`机密答案CHARLIE-${suffix}`);
    expect(studentXml).not.toContain(`机密答案DELTA-${suffix}`);
    expect(studentXml).not.toContain(`机密解析ALPHA-${suffix}`);
    expect(studentXml).not.toContain(`机密解析CHARLIE-${suffix}`);
    expect(studentXml).not.toContain(`机密解析DELTA-${suffix}`);
    expect(studentXml).not.toContain(privateAnnotationMarker);
    expect(studentXml).not.toContain("机密学生甲");
    expect(studentXml).not.toContain(`secret-stu-${suffix}`);
    expect(studentXml).not.toContain(`机密作答文本-${suffix}`);

    const teacherDocx = await exportSessionShortlistWord(session.id, "teacher");
    const teacherXml = readDocxXmlEntry(teacherDocx);

    const posTeacherQ3 = teacherXml.indexOf(`题干CHARLIE-${suffix}`);
    const posTeacherQ4 = teacherXml.indexOf(`题干DELTA替换入-${suffix}`);
    const posTeacherQ1 = teacherXml.indexOf(`题干ALPHA-${suffix}`);
    expect(posTeacherQ3).toBeGreaterThan(-1);
    expect(posTeacherQ4).toBeGreaterThan(posTeacherQ3);
    expect(posTeacherQ1).toBeGreaterThan(posTeacherQ4);
    expect(teacherXml).not.toContain(`题干BRAVO将被替换-${suffix}`);
    expect(teacherXml).toContain(`机密答案CHARLIE-${suffix}`);
    expect(teacherXml).toContain(`机密解析CHARLIE-${suffix}`);
    expect(teacherXml).toContain(`机密答案DELTA-${suffix}`);
    expect(teacherXml).toContain(`机密解析DELTA-${suffix}`);
    expect(teacherXml).toContain(`机密答案ALPHA-${suffix}`);
    expect(teacherXml).toContain(`机密解析ALPHA-${suffix}`);
  });
});
