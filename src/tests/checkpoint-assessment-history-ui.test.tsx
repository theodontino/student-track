import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CheckpointAssessmentHistoryList } from "@/features/courses/CheckpointAssessmentDialog";
import type { CheckpointAssessmentHistory } from "@/services/checkpoint-assessment-service";

const history: CheckpointAssessmentHistory = {
  id: "test-checkpoint-history", rawScore: 83, maxScore: 120, assessmentStatus: "RECORDED", scoreA: 3.5,
  conversionRuleVersion: "raw-ratio-5.v1", archivedAt: "2040-01-01T00:00:00Z", changeType: "clear",
  sessionConfigSnapshot: JSON.stringify({ type: "CHECKPOINT", displayLabel: "合成旧月考", metricDescriptors: { A: "校内阶段测" }, disabledMetrics: ["A", "B", "C", "D"] }),
};

describe("checkpoint editor history", () => {
  it("uses archived labels and applicability while retaining the raw result", () => {
    const markup = renderToStaticMarkup(<CheckpointAssessmentHistoryList records={[history]} />);
    for (const value of ["合成旧月考", "校内阶段测", "83 / 120", "N/A（原值保留）"]) expect(markup).toContain(value);
    expect(markup).not.toContain("A 3.5");
  });

  it("does not label an empty legacy record as an A evaluation", () => {
    const markup = renderToStaticMarkup(<CheckpointAssessmentHistoryList records={[{ ...history, rawScore: null, maxScore: null, assessmentStatus: null, scoreA: null, sessionConfigSnapshot: null }]} />);
    expect(markup).toContain("未录入");
    expect(markup).not.toContain("仅有 A 评价");
  });
});
