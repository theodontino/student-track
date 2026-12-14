"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Drawer,
  ErrorState,
  Input,
  LoadingState,
  Select,
  StatusBanner,
} from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type { SessionSummary } from "@/features/teaching-context/types";
import { QuestionResponseDetailPanel } from "./QuestionResponseDetailPanel";
import type { QuestionDetailData, SeenSummaryEntry } from "./types";

interface QuestionEvidenceDrawerProps {
  questionId: string | null;
  focusedResponseId: string | null;
  focusedStudentId: string | null;
  sessions: SessionSummary[];
  activeSelectionRef: string | null;
  onClose: () => void;
  onShortlistChanged?: () => void;
}

export function QuestionEvidenceDrawer({
  questionId,
  focusedStudentId,
  focusedResponseId,
  sessions,
  activeSelectionRef,
  onClose,
  onShortlistChanged,
}: QuestionEvidenceDrawerProps) {
  const [detail, setDetail] = useState<QuestionDetailData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedResponseId, setSelectedResponseId] = useState<string>("");
  const [targetSessionId, setTargetSessionId] = useState<string>("");
  const [selectionReason, setSelectionReason] = useState("");
  const [shortlistBusy, setShortlistBusy] = useState(false);
  const [shortlistNotice, setShortlistNotice] = useState<string | null>(null);
  const [seenSummary, setSeenSummary] = useState<SeenSummaryEntry[]>([]);
  const [showVersionHistory, setShowVersionHistory] = useState(false);

  useEffect(() => {
    if (!questionId) {
      setDetail(null);
      setError("");
      setShortlistNotice(null);
      setSeenSummary([]);
      return;
    }
    let cancelled = false;
    setDetail(null);
    setLoading(true);
    setError("");
    setShortlistNotice(null);
    setSeenSummary([]);
    void requestJson<QuestionDetailData>(`/api/questions/${encodeURIComponent(questionId)}`)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        const preferred = focusedResponseId ? data.responses.find(r => r.responseId === focusedResponseId) : focusedStudentId
          ? data.responses.find((r) => r.studentId === focusedStudentId)
          : undefined;
        if (focusedResponseId && !preferred) { setDetail(null); setError("原作答已不可用，请刷新报表"); return; }
        setSelectedResponseId(preferred?.responseId ?? "");
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "读取题目详情失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [questionId, focusedStudentId, focusedResponseId]);

  useEffect(() => {
    if (!targetSessionId && sessions.length > 0) {
      const firstId = sessions.find((s) => s.id)?.id ?? "";
      setTargetSessionId(firstId);
    }
  }, [sessions, targetSessionId]);

  const activeResponse = useMemo(() => {
    if (!detail) return null;
    return detail.responses.find((r) => r.responseId === selectedResponseId) ?? null;
  }, [detail, selectedResponseId]);

  const outdatedCount = useMemo(
    () => detail?.responses.filter((r) => r.versionComparison.isOutdated).length ?? 0,
    [detail],
  );

  async function handleShortlist() {
    if (!detail || !targetSessionId) return;
    setShortlistBusy(true);
    setShortlistNotice(null);
    try {
      const res = await requestJson<{
        seenSummary: SeenSummaryEntry[];
        actualUsageCount: number;
      }>("/api/questions/shortlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetSessionId,
          questionId: detail.id,
          pinnedVersionId: currentVersion?.id ?? detail.currentVersionId,
          selectionReason: selectionReason.trim() || undefined,
          selectionSourceRef: activeSelectionRef || undefined,
        }),
      });
      setSeenSummary(res.seenSummary);
      setShortlistNotice(`已加入备选清单（实际使用次数仍为 ${res.actualUsageCount}）`);
      onShortlistChanged?.();
    } catch (err) {
      setShortlistNotice(err instanceof Error ? err.message : "加入备选清单失败");
    } finally {
      setShortlistBusy(false);
    }
  }

  async function handleRemoveShortlist() {
    if (!detail || !targetSessionId) return;
    setShortlistBusy(true);
    setShortlistNotice(null);
    try {
      await requestJson("/api/questions/shortlist", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetSessionId, questionId: detail.id }),
      });
      setShortlistNotice("已从该课次备选清单移除（原题与原答不受影响）");
      onShortlistChanged?.();
    } catch (err) {
      setShortlistNotice(err instanceof Error ? err.message : "移除备选失败");
    } finally {
      setShortlistBusy(false);
    }
  }

  const currentVersion = activeResponse
    ? detail?.versions.find(v => v.id === activeResponse.questionVersionId) ?? null
    : detail?.currentVersion ?? null;
  const displayText = (text: string) => currentVersion?.createdBy === "import" && currentVersion.diagramAssetIds.length
    ? text.replace(/!\[[^\]]*\]\([^)]+\)/g, "（见配图）")
    : text;
  const assetIds = [
    ...(currentVersion?.originalImageAssetId ? [currentVersion.originalImageAssetId] : []),
    ...(currentVersion?.diagramAssetIds ?? []),
  ];

  return (
    <Drawer open={Boolean(questionId)} title="题目证据与作答详情" size="wide" onClose={onClose}>
      <div className="p-5 space-y-4">
        {loading && <LoadingState label="正在加载题目详情与作答证据…" />}
        {!loading && error && <ErrorState message={error} />}
        {!loading && !error && detail && (
          <>
            <Card className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="info">{activeResponse ? "作答时" : "当前"} v{currentVersion?.versionNumber ?? "缺失"}</Badge>
                  <Badge tone="neutral">{detail.subject} · {detail.level}</Badge>
                  {currentVersion?.analysisStatus !== "complete" ? (
                    <Badge tone="warning">解析：待补</Badge>
                  ) : (
                    <Badge tone="success">解析完整</Badge>
                  )}
                  <Badge tone="neutral">实际使用 {detail.actualUsageCount} 次</Badge>
                  <Badge tone="neutral">备选 {detail.activeShortlistCount} 处</Badge>
                </div>
                {detail.versions.length > 1 && (
                  <Button
                    variant="ghost"
                    uiSize="sm"
                    onClick={() => setShowVersionHistory((v) => !v)}
                  >
                    {showVersionHistory ? "收起版本历史" : `查看版本历史 (${detail.versions.length})`}
                  </Button>
                )}
              </div>

              {outdatedCount > 0 && (
                <StatusBanner tone="warning">
                  本题目存在 {outdatedCount} 份历史版本作答记录；切换下方学生作答可对照当时题面版本与当前题面。
                </StatusBanner>
              )}

              {currentVersion?.sharedStemText && (
                <div className="rounded border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2.5 text-xs text-[var(--color-ink-soft)]">
                  <strong>共用题干：</strong>{currentVersion.sharedStemText}
                </div>
              )}

              <div className="text-sm font-medium text-[var(--color-ink)] whitespace-pre-wrap">
                {displayText(currentVersion?.stemText ?? "（暂无题干文本）")}
              </div>

              {currentVersion && currentVersion.options.length > 0 && (
                <ul className="space-y-1 text-xs text-[var(--color-ink-soft)]">
                  {currentVersion.options.map((opt, i) => <li key={i}>{displayText(opt)}</li>)}
                </ul>
              )}

              <div className="text-xs space-y-1">
                <div><strong>答案：</strong>{displayText(currentVersion?.answerText ?? "待补")}</div>
                <div>
                  <strong>解析：</strong>
                  {currentVersion?.analysisText ? displayText(currentVersion.analysisText) : <span className="text-[var(--color-warning)]">待补</span>}
                </div>
              </div>

              {assetIds.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {assetIds.map((assetId) => (
                    <img
                      key={assetId}
                      src={`/api/question-assets/${encodeURIComponent(assetId)}/content`}
                      alt="题目原图或配图（加载失败时请补录）"
                      className="w-full h-auto rounded border border-[var(--color-border)] object-contain"
                    />
                  ))}
                </div>
              )}

              {detail.appearances.length > 0 && (
                <div className="border-t border-[var(--color-border)] pt-2 space-y-1 text-xs text-[var(--color-muted)]">
                  <div className="font-semibold text-[var(--color-ink-soft)]">出处定位：</div>
                  {detail.appearances.map((app) => (
                    <div key={app.id}>
                      {app.materialTitle}{app.materialPageCount === null ? "（页数未知）" : ""} · 第 {app.questionNo} 题 · {app.pageStart === null || app.pageEnd === null
                        ? "页码未知"
                        : `第 ${app.pageStart}${app.pageEnd !== app.pageStart ? `–${app.pageEnd}` : ""} 页`}
                      {app.hasCrossPage ? " · 跨页" : ""}
                      {app.hasSharedStem ? " · 共用题干" : ""}
                    </div>
                  ))}
                </div>
              )}

              {showVersionHistory && (
                <div className="border-t border-[var(--color-border)] pt-2 space-y-1.5 text-xs">
                  <div className="font-semibold text-[var(--color-ink-soft)]">历史版本记录：</div>
                  {detail.versions.map((v) => (
                    <div key={v.id} className="rounded bg-[var(--color-surface-subtle)] p-2">
                      <span className="font-semibold">v{v.versionNumber}</span> ({v.changeKind})
                      {v.createdBy === "import" && v.changeNote?.startsWith('{"chemqb":')
                        ? " · 从化学题库导入"
                        : v.changeNote ? ` · ${v.changeNote}` : ""}
                      <div className="mt-0.5 text-[var(--color-muted)] line-clamp-2">{v.stemText}</div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--color-ink)]">
                  学生作答四层明细（{detail.responses.length} 条）
                </h3>
                {detail.responses.length > 0 && (
                  <Select
                    value={activeResponse?.responseId ?? ""}
                    onChange={(e) => setSelectedResponseId(e.target.value)}
                    aria-label="选择学生作答"
                  >
                    <option value="">当前题面</option>
                    {detail.responses.map((r) => (
                      <option key={r.responseId} value={r.responseId}>
                        {r.studentName} · v{r.questionVersionNumber}{r.versionComparison.isOutdated ? "(旧版)" : ""} · {r.occurredAt}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
              {activeResponse ? (
                <QuestionResponseDetailPanel response={activeResponse} />
              ) : (
                <p className="text-xs text-[var(--color-muted)]">暂无关联作答记录</p>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--color-ink)]">加入未来课次备选清单</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select
                  value={targetSessionId}
                  onChange={(e) => setTargetSessionId(e.target.value)}
                  aria-label="目标课次"
                >
                  <option value="">选择目标课次…</option>
                  {sessions.filter((s) => s.id).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.date} · {s.class ?? "全校"} · {s.displayLabel ?? s.code}
                    </option>
                  ))}
                </Select>
                <Input
                  placeholder="选题理由（可选，例如：提示后仍需巩固）"
                  value={selectionReason}
                  onChange={(e) => setSelectionReason(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={handleShortlist} disabled={shortlistBusy || !targetSessionId} uiSize="sm">
                  {shortlistBusy ? "处理中…" : "加入备选清单"}
                </Button>
                <Button
                  variant="secondary"
                  onClick={handleRemoveShortlist}
                  disabled={shortlistBusy || !targetSessionId}
                  uiSize="sm"
                >
                  从备选移除
                </Button>
              </div>
              {shortlistNotice && (
                <StatusBanner tone="info">{shortlistNotice}</StatusBanner>
              )}
              {seenSummary.length > 0 && (
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {seenSummary.map((s) => (
                    <Badge key={s.studentId} tone={s.seenStatus === "seen" ? "warning" : "neutral"}>
                      {s.studentName}：{s.displayLabel}
                    </Badge>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </Drawer>
  );
}
