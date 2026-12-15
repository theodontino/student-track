import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DynamicReportRenderer } from "@/features/b4-ui/DynamicReportRenderer";
import { buildPopReportDefinition, StudentPopOverview } from "@/features/b4-ui/StudentPopOverview";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";

const sampleDimensions: DimensionEntry[] = [
  { key: "initiative", label: "主动性", group: "upper", score: 42.5, status: "published", evidenceCount: 4 },
  { key: "learning_ability", label: "学习能力", group: "upper", score: 61.2, status: "provisional", evidenceCount: 2 },
  {
    key: "compliance",
    label: "依从性",
    group: "upper",
    score: 28.4,
    status: "published",
    evidenceCount: 3,
    decayRecovery: true,
  },
  { key: "external_performance", label: "外部表现", group: "lower", score: null, status: "unknown", evidenceCount: 0 },
  { key: "internal_performance", label: "内部表现", group: "lower", score: 54.0, status: "published", evidenceCount: 5 },
  { key: "client_relationship", label: "客户关系", group: "lower", score: null, status: "unknown", evidenceCount: 0 },
];

const popProps = {
  student: {
    id: "example-stu-1",
    name: "合成学生甲",
    mainClassLabel: "高二化学强化 A 班",
    schoolLabel: "示例中学 · 高二（3）班",
  },
  dimensions: sampleDimensions,
  elementPoints: { availableBalance: 25, cumulativeEarned: 60, historicalCleared: 35 },
  credit: { current: 8.5, overdueDebt: 5, onTimeRate: 0.75 },
  events: [
    {
      id: "ev-1",
      title: "独立完成氧化还原配平微测",
      occurredLabel: "2026-01-12",
      dimensionLabel: "内部表现",
      sourceType: "question_response",
    },
  ],
  asOf: Date.UTC(2026, 0, 15),
  ruleVersion: "rule-v1",
};

describe("B4-03B POP six-dimension & dual-resource slice", () => {
  it("renders upper 3 and lower 3 dimensions with explicit unknown/decay labels and no total score", () => {
    const html = renderToStaticMarkup(<StudentPopOverview {...popProps} />);
    expect(html).toContain("上三维（行为与投入）");
    expect(html).toContain("下三维（表现与关系）");
    expect(html).toContain("主动性");
    expect(html).toContain("客户关系");
    expect(html).toContain("未知");
    expect(html).toContain("时间衰减自然恢复（非实际学习进步）");
    expect(html).not.toContain("总分");
    expect(html).toContain('data-resource-kind="element_points"');
    expect(html).toContain('data-resource-kind="credit"');
    expect(html).toContain("元素分余额：25");
    expect(html).toContain("有效 Credit：8.5");
  });

  it("shares the exact same POP data contract with DynamicReportRenderer via buildPopReportDefinition", () => {
    const def = buildPopReportDefinition(popProps);
    const dynamicHtml = renderToStaticMarkup(<DynamicReportRenderer definition={def} density="dashboard" />);
    expect(dynamicHtml).toContain("合成学生甲 · POP 概览");
    expect(dynamicHtml).toContain("元素分可用余额");
    expect(dynamicHtml).toContain("当前有效 Credit");
    expect(dynamicHtml).toContain("时间衰减自然恢复（非实际学习进步）");
    expect(dynamicHtml).toContain("未知");
  });
});
