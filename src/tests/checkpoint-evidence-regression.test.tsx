import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  assessmentStatusLabel,
  StudentCheckpointEvidence,
} from "@/features/students/StudentCheckpointEvidence";
import type { StudentSessionMetric } from "@/features/students/types";

const session = {
  id: "test-checkpoint-evidence-session",
  date: "2099-01-01",
  code: "test-checkpoint-evidence-code",
  semesterNumber: 1,
  type: "CHECKPOINT" as const,
  displayLabel: "合成检查点",
  disabledMetrics: '["B","C","D"]',
};

function metric(id: string, scoreA: number | null, assessmentStatus: StudentSessionMetric["assessmentStatus"]): StudentSessionMetric {
  return { id, date: session.date, scoreA, scoreB: null, scoreC: null, scoreD: null, assessmentStatus, session };
}

describe("checkpoint evidence status labels", () => {
  it("distinguishes unentered records from legacy A-only records", () => {
    expect(assessmentStatusLabel(null, null)).toBe("未录入");
    expect(assessmentStatusLabel(null, 4.2)).toBe("仅有 A 评价");

    const markup = renderToStaticMarkup(<StudentCheckpointEvidence
      studentId="test-student"
      metrics={[metric("test-unentered", null, null), metric("test-legacy", 4.2, null)]}
    />);
    expect(markup).toContain("未录入");
    expect(markup).toContain("仅有 A 评价");
  });
});
