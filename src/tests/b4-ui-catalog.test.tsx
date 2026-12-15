import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DynamicReportRenderer } from "@/features/b4-ui/DynamicReportRenderer";
import {
  filterAndSortTableRows,
  isAiAnalysisStale,
  parseReportDefinition,
  type ReportDefinition,
} from "@/lib/b4-ui/catalog";

const baseAsOf = Date.UTC(2026, 1, 1);

const sampleReport: ReportDefinition = {
  id: "example-report-1",
  schemaVersion: "1.0",
  catalogVersion: "st-b4-v1",
  mode: "live",
  title: "示例备课与进度报表",
  layoutSize: "2x1",
  generationPreference: "auto",
  queryRef: {
    queryId: "example.class.progress",
    params: { classId: "class-1" },
    asOf: baseAsOf,
    ruleVersion: "rule-v1",
  },
  actionRefs: [
    {
      actionId: "open_lesson_prep",
      label: "打开备课工作台",
      targetId: "session-1",
      requiresTeacherConfirm: true,
    },
  ],
  components: [
    {
      id: "c-metric",
      kind: "metric_card",
      label: "在读人数",
      value: 18,
      status: "ok",
      drilldownId: "drill-enrollment",
    },
    {
      id: "c-progress-no-denom",
      kind: "progress_bar",
      label: "批量处理阶段",
      current: 12,
      total: null,
      stageLabel: "拆题进行中",
    },
    {
      id: "c-table",
      kind: "data_table",
      title: "合成题目表",
      searchable: true,
      columns: [
        { key: "code", label: "题号", sortable: true },
        { key: "score", label: "独立正确率", sortable: true },
      ],
      rows: [
        { code: "Q2", score: 85 },
        { code: "Q1", score: 60 },
        { code: "Q3", score: null },
      ],
    },
    {
      id: "c-question",
      kind: "question_content",
      title: "第 1 题示例",
      ir: {
        blocks: [{ kind: "text", sourcePart: "stem", text: "合成化学方程式示例" }],
        contentGaps: ["unresolved_formula"],
      },
    },
  ],
  aiAnalysis: {
    text: "基于当前合成快照的观察摘要。",
    dataFingerprint: "fp-1",
    asOf: baseAsOf,
    ruleVersion: "rule-v1",
  },
};

describe("B4-03A Controlled dynamic UI catalog & renderer", () => {
  it("renders valid definitions across chat, dashboard, and outliner densities without invoking actions", () => {
    const onAction = vi.fn();
    for (const density of ["chat", "dashboard", "outliner"] as const) {
      const html = renderToStaticMarkup(
        <DynamicReportRenderer definition={sampleReport} density={density} onAction={onAction} />,
      );
      expect(html).toContain(`data-density="${density}"`);
      expect(html).toContain("示例备课与进度报表");
      expect(html).toContain("拆题进行中 · 12");
      expect(html).not.toContain("%");
      expect(html).toContain("公式原文尚待核对");
    }
    expect(onAction).not.toHaveBeenCalled();
  });

  it("renders explicit unavailable fallback for invalid schema, unsupported catalog, or unknown components", () => {
    expect(parseReportDefinition({ ...sampleReport, catalogVersion: "unknown-v99" }).ok).toBe(false);
    const badHtml = renderToStaticMarkup(
      <DynamicReportRenderer
        definition={{ ...sampleReport, components: [{ id: "bad", kind: "raw_html", html: "<script/>" }] }}
      />,
    );
    expect(badHtml).toContain('role="alert"');
    expect(badHtml).toContain("动态报表协议不受支持或定义无效");
  });

  it("detects stale AI analysis deterministically when data fingerprint, asOf, or ruleVersion changes", () => {
    const freshHtml = renderToStaticMarkup(
      <DynamicReportRenderer
        definition={sampleReport}
        liveMeta={{ dataFingerprint: "fp-1", asOf: baseAsOf, ruleVersion: "rule-v1" }}
      />,
    );
    expect(freshHtml).not.toContain("AI 分析已过期");

    const staleHtml = renderToStaticMarkup(
      <DynamicReportRenderer
        definition={sampleReport}
        liveMeta={{ dataFingerprint: "fp-2", asOf: baseAsOf, ruleVersion: "rule-v1" }}
      />,
    );
    expect(staleHtml).toContain("AI 分析已过期");
    expect(
      isAiAnalysisStale(sampleReport.aiAnalysis!, {
        dataFingerprint: "fp-1",
        asOf: baseAsOf + 1000,
        ruleVersion: "rule-v1",
      }),
    ).toBe(true);
  });

  it("filters and sorts data_table rows deterministically with nulls last", () => {
    const rows = [
      { code: "Q2", score: 85 },
      { code: "Q1", score: 60 },
      { code: "Q3", score: null },
    ];
    expect(filterAndSortTableRows(rows, "q1", null)).toEqual([{ code: "Q1", score: 60 }]);
    expect(filterAndSortTableRows(rows, "", "score", "asc").map((r) => r.code)).toEqual(["Q1", "Q2", "Q3"]);
    expect(filterAndSortTableRows(rows, "", "score", "desc").map((r) => r.code)).toEqual(["Q2", "Q1", "Q3"]);
  });
});

it("marks unverified analysis, rejects inconsistent progress, and disables unconnected actions", () => {
  const unverified = renderToStaticMarkup(<DynamicReportRenderer definition={sampleReport} />);
  expect(unverified).toContain("AI 分析版本尚未核实");
  expect(unverified).toContain("disabled");
  const mismatch = renderToStaticMarkup(<DynamicReportRenderer definition={{
    ...sampleReport, aiAnalysis: { ...sampleReport.aiAnalysis!, ruleVersion: "old-rule" },
  }} />);
  expect(mismatch).toContain("AI 分析已过期");
  const invalid = { ...sampleReport, components: [{ id: "p", kind: "progress_bar", label: "进度", current: 3, total: 2 }] };
  expect(parseReportDefinition(invalid).ok).toBe(false);
  expect(renderToStaticMarkup(<DynamicReportRenderer definition={invalid} />)).toContain('role="alert"');
});
