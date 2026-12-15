"use client";

import { useCallback, useEffect, useState } from "react";
import { requestJson } from "@/lib/api-client";

type ApprovalBatchDto = {
  id: string;
  batchType: string;
  title: string;
  batchHash: string;
  itemCount: number;
  status: string;
  requiresHumanSend: boolean;
  noSendOnly: boolean;
  frozenBy: string;
  frozenAt: string;
  approvedBy: string | null;
};

type LedgerResponse = {
  credit: {
    current: number | null;
    overdueDebt: number | null;
    onTimeRate: number | null;
    fulfilledCount: number;
    activeOverdueCount: number;
    cancelledCount: number;
  };
  elementPoints: {
    availableBalance: number | null;
    cumulativeEarned: number | null;
    historicalCleared: number | null;
    legacyNet: number;
  };
  commitments: Array<{
    id: string;
    action: string;
    dueDate: string;
    status: string;
    faceValue: number | null;
  }>;
};

export function B5LedgerAndApprovalPanels({
  semesterId,
  studentId,
}: {
  semesterId: string;
  studentId: string;
}) {
  const [batches, setBatches] = useState<ApprovalBatchDto[]>([]);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const loadData = useCallback(async () => {
    try {
      const [apv, ldg] = await Promise.all([
        requestJson<{ batches: ApprovalBatchDto[] }>("/api/b4/approvals"),
        semesterId && studentId
          ? requestJson<LedgerResponse>(
              `/api/b4/ledgers?semesterId=${encodeURIComponent(semesterId)}&studentId=${encodeURIComponent(studentId)}`,
            )
          : Promise.resolve(null),
      ]);
      setBatches(apv.batches ?? []);
      setLedger(ldg);
    } catch {
      // Keep graceful read-only fallback
    }
  }, [semesterId, studentId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleApprovalDecision(batch: ApprovalBatchDto, decision: "approve" | "reject") {
    setBusy(true);
    setMessage("");
    try {
      await requestJson("/api/b4/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: decision,
          batchId: batch.id,
          expectedBatchHash: batch.batchHash,
        }),
      });
      setMessage(`已${decision === "approve" ? "批准" : "驳回"}批次「${batch.title}」`);
      await loadData();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "审批操作失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="b5-ledger-approval-panels">
      <section className="space-y-2 rounded-lg border border-[var(--color-border)] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">承诺、Credit 与元素分正式账本</h3>
          <span className="text-[11px] opacity-70">不可变只追加 · 冲正留痕</span>
        </div>
        {!ledger ? (
          <p className="text-xs opacity-70">请选择班级与学生以查看实时 Credit 与元素分三口径账本。</p>
        ) : (
          <div className="space-y-2 text-xs">
            <div className="grid grid-cols-3 gap-2 rounded border border-[var(--color-border)] p-2">
              <div>
                <div className="opacity-70">当前 Credit</div>
                <strong>{ledger.credit.current ?? "未知"}</strong>
              </div>
              <div>
                <div className="opacity-70">逾期欠账</div>
                <strong>{ledger.credit.overdueDebt ?? "未知"}</strong>
              </div>
              <div>
                <div className="opacity-70">按时履约率</div>
                <strong>
                  {ledger.credit.onTimeRate !== null
                    ? `${Math.round(ledger.credit.onTimeRate * 100)}%`
                    : "未知"}
                </strong>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 rounded border border-[var(--color-border)] p-2">
              <div>
                <div className="opacity-70">元素分可用</div>
                <strong>{ledger.elementPoints.availableBalance ?? "未启用清算"}</strong>
              </div>
              <div>
                <div className="opacity-70">历史已清算</div>
                <strong>{ledger.elementPoints.historicalCleared ?? "未知"}</strong>
              </div>
              <div>
                <div className="opacity-70">旧账本净额</div>
                <strong>{ledger.elementPoints.legacyNet}</strong>
              </div>
            </div>
            <div>
              <div className="mb-1 font-medium">近期服务承诺（{ledger.commitments.length} 条）</div>
              {ledger.commitments.length === 0 ? (
                <p className="opacity-70">暂无记录</p>
              ) : (
                <ul className="space-y-1">
                  {ledger.commitments.slice(0, 5).map((c) => (
                    <li key={c.id} className="flex justify-between border-t pt-1">
                      <span>{c.action}</span>
                      <span className="opacity-75">
                        {c.status} · 截止 {c.dueDate}
                        {c.faceValue ? ` · 面值${c.faceValue}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-lg border border-[var(--color-border)] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">冻结教师审批批次与执行门禁</h3>
          <span className="text-[11px] opacity-70">禁止 Agent 自批 / 外发须人工</span>
        </div>
        {message && <p className="rounded bg-emerald-500/10 p-1.5 text-xs text-emerald-700">{message}</p>}
        {batches.length === 0 ? (
          <p className="text-xs opacity-70">当前暂无冻结审批批次。</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {batches.slice(0, 6).map((b) => (
              <li key={b.id} className="space-y-1 rounded border border-[var(--color-border)] p-2">
                <div className="flex items-center justify-between gap-2">
                  <strong>{b.title}</strong>
                  <span className="rounded border px-1.5 py-0.5 text-[10px]">{b.status}</span>
                </div>
                <div className="opacity-75">
                  类型：{b.batchType} · {b.itemCount} 项
                  {b.requiresHumanSend ? " · 严禁自动发送" : ""}
                  {b.noSendOnly ? " · WCG 仅预填不发送" : ""}
                </div>
                {b.status === "frozen" && (
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApprovalDecision(b, "approve")}
                      className="rounded border border-[var(--color-border)] px-2 py-0.5 font-medium"
                    >
                      教师批准
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApprovalDecision(b, "reject")}
                      className="rounded border border-[var(--color-border)] px-2 py-0.5"
                    >
                      驳回
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
