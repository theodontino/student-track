import type { QuestionVersionDto } from "@/lib/contracts/question-bank";
import { buildQuestionSemanticIR } from "@/lib/question-bank/semantic-ir";

// Fixed synthetic content. The diagram ID deliberately has no matching asset.
const version: QuestionVersionDto = {
  id: "example-version-1",
  questionId: "example-question-1",
  versionNumber: 1,
  changeKind: "initial_capture",
  sharedStemText: null,
  stemText: [
    "阅读下表，比较 H₂SO₄ 溶液的实验记录。",
    "",
    "| 记录 | 现象 |",
    "| --- | --- |",
    "| A | 溶液澄清 |",
    "| B | 出现沉淀 |",
    "",
    "原始公式（暂不支持排版）：\\begin{array}{c}a+b\\\\c+d\\end{array}",
    "结合配图说明两次记录的差异。",
  ].join("\n"),
  options: [],
  answerText: null,
  analysisText: null,
  analysisStatus: "pending_supplement",
  originalImageAssetId: null,
  diagramAssetIds: ["example-missing-diagram"],
  createdBy: "import",
  changeNote: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

export const questionIR = buildQuestionSemanticIR({
  questionId: version.questionId,
  currentVersion: version,
  annotations: [],
  assets: [],
});
