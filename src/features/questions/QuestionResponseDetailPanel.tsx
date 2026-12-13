"use client";

import { Badge, Card, StatusBanner } from "@/components/ui";
import { CLASSIFICATION_META, type QuestionDetailResponseData } from "./types";

interface QuestionResponseDetailPanelProps {
  response: QuestionDetailResponseData;
}

export function QuestionResponseDetailPanel({ response }: QuestionResponseDetailPanelProps) {
  const meta = response.submissionStatus === "not_assigned" ? { label: "未布置", tone: "neutral" as const }
    : response.submissionStatus === "submitted" && response.gradingLayer.outcome === "ungraded"
      ? { label: "未评分", tone: "neutral" as const } : CLASSIFICATION_META[response.classification];
  const { originalLayer, gradingLayer, aiDiagnosisLayer, teacherLayer } = response;
  const aiText = aiDiagnosisLayer === null || aiDiagnosisLayer === undefined
    ? null
    : typeof aiDiagnosisLayer === "string"
      ? aiDiagnosisLayer
      : JSON.stringify(aiDiagnosisLayer, null, 2);

  return (
    <div className="space-y-3">
      {response.versionComparison.isOutdated && response.versionComparison.notice && (
        <StatusBanner tone="warning">
          <strong>历史版本提醒：</strong>
          {response.versionComparison.notice}（保留作答当时题面，未自动改写为新版）
        </StatusBanner>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
        <Badge tone={meta.tone}>{meta.label}</Badge>
        <Badge tone="neutral">作答版本 v{response.questionVersionNumber}</Badge>
        <span>{response.className ?? "未分班"}</span>
        <span>·</span>
        <span>时间 {response.occurredAt}</span>
      </div>

      <Card className="p-3 space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--color-muted)]">
          1. 原始作答与提示过程
        </h4>
        <div className="space-y-1.5 text-sm">
          <div>
            <span className="font-medium text-[var(--color-ink-soft)]">首次作答：</span>
            <span className="text-[var(--color-ink)]">
              {originalLayer.initialAnswerText ?? "（无文字记录）"}
            </span>
          </div>
          {originalLayer.initialImageAssetId && (
            <img
              src={`/api/question-assets/${encodeURIComponent(originalLayer.initialImageAssetId)}/content`}
              alt={`${response.studentName}首次作答原图`}
              className="max-h-48 rounded border border-[var(--color-border)] object-contain"
            />
          )}
          {originalLayer.prompts.length > 0 && (
            <div className="rounded border border-[var(--color-info-border)] bg-[var(--color-info-bg)] p-2 space-y-1">
              <div className="text-xs font-semibold text-[var(--color-info-text)]">
                教师提示记录（{originalLayer.prompts.length} 条，提示后改对不并入独立答对）
              </div>
              {originalLayer.prompts.map((p, idx) => (
                <div key={idx} className="text-xs text-[var(--color-ink-soft)]">
                  #{p.step ?? idx + 1}{p.hintType ? ` [${p.hintType}]` : ""}：{p.promptText}
                </div>
              ))}
            </div>
          )}
          {(originalLayer.revisedAnswerText || originalLayer.revisedImageAssetId) && (
            <div>
              <span className="font-medium text-[var(--color-ink-soft)]">提示后修订作答：</span>
              <span className="text-[var(--color-ink)]">
                {originalLayer.revisedAnswerText ?? "（仅附图）"}
              </span>
              {originalLayer.revisedImageAssetId && (
                <img
                  src={`/api/question-assets/${encodeURIComponent(originalLayer.revisedImageAssetId)}/content`}
                  alt={`${response.studentName}修订作答原图`}
                  className="mt-1.5 max-h-48 rounded border border-[var(--color-border)] object-contain"
                />
              )}
            </div>
          )}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-3 space-y-1">
          <h4 className="text-xs font-semibold text-[var(--color-muted)]">2. 评分结果</h4>
          <div className="text-sm font-medium text-[var(--color-ink)]">
            {gradingLayer.score !== null && gradingLayer.maxScore !== null
              ? `${gradingLayer.score} / ${gradingLayer.maxScore}`
              : gradingLayer.score !== null
                ? `${gradingLayer.score} 分`
                : "未打分"}
          </div>
          <div className="text-xs text-[var(--color-muted)]">结果：{gradingLayer.outcome}</div>
        </Card>

        <Card className="p-3 space-y-1">
          <h4 className="text-xs font-semibold text-[var(--color-muted)]">3. 模型解释候选</h4>
          <div className="text-xs text-[var(--color-ink-soft)] whitespace-pre-wrap break-words">
            {aiText ?? "暂无模型解释候选"}
          </div>
        </Card>

        <Card className="p-3 space-y-1">
          <h4 className="text-xs font-semibold text-[var(--color-muted)]">4. 教师意见</h4>
          <div className="text-xs text-[var(--color-ink-soft)] whitespace-pre-wrap break-words">
            {teacherLayer.teacherComment ?? "暂无教师意见"}
          </div>
        </Card>
      </div>
    </div>
  );
}
