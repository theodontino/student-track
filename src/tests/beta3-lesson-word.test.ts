import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { bankWordForTargets } from "@/services/bank-word";

function paragraphs(buffer: Buffer): string[] {
  const json = execFileSync("python3", ["-c", [
    "from docx import Document",
    "import io,json,sys",
    "doc = Document(io.BytesIO(sys.stdin.buffer.read()))",
    "print(json.dumps([p.text for p in doc.paragraphs]))",
  ].join("\n")], { input: buffer, encoding: "utf8" });
  return JSON.parse(json);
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
    try {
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
    } finally {
      await prisma.question.delete({ where: { id: q.id } });
    }
  });
});
