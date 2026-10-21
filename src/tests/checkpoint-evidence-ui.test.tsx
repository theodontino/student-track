import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StudentCheckpointEvidence } from "@/features/students/StudentCheckpointEvidence";
import { SessionDialog } from "@/features/courses/SessionDialog";
import type { StudentSessionMetric } from "@/features/students/types";

describe("checkpoint teacher surfaces", () => {
  it("offers checkpoint creation without common lesson progress", () => {
    const markup = renderToStaticMarkup(<SessionDialog open semesterId="test-semester" classId="test-class" className="合成班" initialType="CHECKPOINT" onClose={() => undefined} onSaved={() => undefined} />);
    expect(markup).toContain("新建教学检查点");
    expect(markup).toContain("创建检查点");
    expect(markup).toContain("不占授课编号");
    expect(markup).not.toContain("采用系统建议");
  });
  it("shows original zero, absent, A-only history and disabled scores separately", () => {
    const base: StudentSessionMetric = { id: "test-metric", date: "2040-01-01", scoreA: 0, scoreB: null, scoreC: null, scoreD: null, session: { id: "test-node", date: "2040-01-01", code: "test-code", semesterNumber: 2, type: "CHECKPOINT", displayLabel: "合成月考", disabledMetrics: '["B","C","D"]' } };
    const markup = renderToStaticMarkup(<StudentCheckpointEvidence studentId="test-student" metrics={[
      { ...base, rawScore: 0, maxScore: 120, assessmentStatus: "RECORDED" },
      { ...base, id: "test-absent", scoreA: null, assessmentStatus: "ABSENT" },
      { ...base, id: "test-legacy", scoreA: 4.2, assessmentStatus: null },
      { ...base, id: "test-disabled", rawScore: 83, maxScore: 120, assessmentStatus: "RECORDED", session: { ...base.session!, disabledMetrics: '["A","B","C","D"]' } },
    ]} />);
    for (const text of ["0 / 120", "83 / 120", "缺考", "未录入", "仅有 A 评价", "N/A（原值保留）", "查看成绩历史"]) expect(markup).toContain(text);
    expect(markup).toContain("不参与课堂综合分");
  });
});
