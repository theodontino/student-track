"use client";

import { useEffect, useState } from "react";
import { Coins, GraduationCap, WalletCards } from "lucide-react";
import { LoadingState } from "@/components/ui";
import { requestJson } from "@/lib/api-client";
import type { StudentDetail } from "./types";
import { formatNumber, shortDate } from "./StudentProfileResearch";
import styles from "./StudentPop.module.css";

export function StudentSchoolFacts({ student, onRetry }: { student: StudentDetail; onRetry: () => void }) {
  const data = student.research?.school;
  return <section className={styles.panel}>
    <header className={styles.panelHead}><div><h2><GraduationCap size={16} /> 校内身份与考试</h2><p>已确认的学校、行政班及考试事实</p></div></header>
    {!student.rosterStatus ? <p className={styles.message}>本学期没有该学生的在册记录。</p>
      : !data ? <p className={styles.message} role="alert">校内记录读取失败。 <button className={styles.textLink} onClick={onRetry}>重试</button></p>
      : <><div className={styles.history}>
        <h3>身份有效期</h3>
        {data.identities.length ? data.identities.map(row => <div key={row.id} className={styles.historyRow}>
          <div><strong>{row.school.name} · {row.grade} · {row.administrativeClass}</strong><small>{row.effectiveFrom} — {row.effectiveThrough}</small></div><span>教师确认</span>
        </div>) : <p>暂无已确认校内身份。</p>}
      </div>
      <div className={styles.history}>
        <h3>考试事实</h3>
        {data.exams.length ? data.exams.map(row => <details key={row.id} className={styles.contribution}><summary>
          <time>{row.examDate}</time><span><strong>{row.subject} · {row.examType}</strong><small>{row.identity.school.name} · {row.identity.grade}</small></span>
          <b>{row.status === "revoked" ? "已撤回" : row.rank != null && row.participantCount != null ? `${row.rank}/${row.participantCount}` : "无可核实名次"}</b>
        </summary><div className={styles.contributionBody}>
          <div className={styles.contributionNumbers}>
            <span>卷面 <b>{formatNumber(row.rawScore)} / {formatNumber(row.rawMaxScore)}</b></span>
            <span>赋分 <b>{formatNumber(row.assignedScore)} / {formatNumber(row.assignedMaxScore)}</b></span>
            <span>排名范围 <b>{row.cohortKey || "未知"}</b></span>
            <span>排名口径 <b>{row.rankConvention || "未知"}</b></span>
          </div><p>修订 r{row.revision} · 来源凭据 {row.evidenceRef}</p>
        </div></details>) : <p>暂无已确认校内考试。</p>}
      </div></>}
  </section>;
}

type Ledger = {
  commitments: { id: string; action: string; dueDate: string; status: string; promiseConfirmedAt: string | null }[];
  creditEntries: { id: string; entryKind: string; delta: number; ruleVersion: string; occurredAt: string; note: string | null }[];
  resetEntries: { id: string; entryKind: string; balanceBefore: number; clearedAmount: number; balanceAfter: number; createdAt: string }[];
};

const commitmentStates: Record<string, string> = {
  active: "待兑现", fulfilled: "已兑现", overdue: "已逾期", cancelled: "已取消", partial_delivered: "部分交付",
};

export function StudentLedger({ kind, student, semesterId }: { kind: "element" | "credit"; student: StudentDetail; semesterId: string }) {
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { id, rosterStatus, research } = student;
  const available = Boolean(rosterStatus && semesterId);
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ studentId: id, semesterId });
    void requestJson<Ledger>(`/api/b4/ledgers?${query}`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setLedger(data);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "账本读取失败");
    });
    return () => controller.abort();
  }, [available, id, semesterId, revision]);
  const credit = research?.credit;
  const element = research?.element;
  const isCredit = kind === "credit";
  const title = isCredit ? "Credit 账本" : "元素分账本";
  const stats = isCredit ? [
    ["当前衰减值", credit?.current], ["到期债务", credit?.overdueDebt],
    ["已兑现承诺", credit?.current == null ? null : credit?.fulfilledCount],
    ["历史逾期", credit?.current == null ? null : credit?.overdueHistoryCount],
  ] : [
    ["可用余额", element?.availableBalance], ["累计获得", element?.cumulativeEarned],
    ["历史清算", element?.historicalCleared], ["历史奖励净额", element?.legacyNet],
  ];

  return <section className={styles.panel}>
    <header className={styles.panelHead}><div><h2>{isCredit ? <WalletCards size={16} /> : <Coins size={16} />}{title}</h2><p>{isCredit ? "该学生名下的教师承诺与兑现流水" : "该学生名下的奖励与清算流水"}</p></div></header>
    {!available ? <p className={styles.message}>本学期没有该学生的在册记录。</p> : <>
      <div className={styles.dimensionStats}>{stats.map(([label,value]) => <div key={label}><span>{label}</span><strong>{formatNumber(value as number | null | undefined)}</strong></div>)}</div>
      {isCredit && credit?.projectionRuleVersion && <p className={styles.message}>规则 {credit.projectionRuleVersion} · 半衰期 {credit.halfLifeDays} 天</p>}
      {error && <p className={styles.message} role="alert">{error} <button className={styles.textLink} onClick={() => { setError(""); setRevision(value => value + 1); }}>重试</button></p>}
      {!ledger && !error && <LoadingState label="正在加载账本流水…" />}
      {ledger && (isCredit ? <>
        <div className={styles.history}><h3>承诺记录</h3>{ledger.commitments.length ? ledger.commitments.map(item => <div key={item.id} className={styles.historyRow}>
          <div><strong>{item.action}</strong><small>到期 {item.dueDate}</small></div><span>{item.promiseConfirmedAt ? commitmentStates[item.status] ?? "状态待核对" : "历史记录 · 待核对"}</span>
        </div>) : <p>暂无承诺记录。</p>}</div>
        <div className={styles.history}><h3>入账与冲正</h3>{ledger.creditEntries.length ? ledger.creditEntries.map(item => <div key={item.id} className={styles.historyRow}>
          <div><strong>{item.entryKind === "reversal" ? "冲正" : item.entryKind === "delivery_settlement" ? "兑现入账" : "历史调整"}</strong><small>{shortDate(item.occurredAt)} · {item.ruleVersion}{item.note && ` · ${item.note}`}</small></div><b>{item.delta > 0 ? "+" : ""}{item.delta}</b>
        </div>) : <p>暂无入账流水。</p>}</div>
      </> : <div className={styles.history}><h3>清算与冲正</h3>{ledger.resetEntries.length ? ledger.resetEntries.map(item => <div key={item.id} className={styles.historyRow}>
        <div><strong>{item.entryKind === "reset_clear" ? "清算" : item.entryKind === "zero_balance_complete" ? "零余额完成" : "迟到流水冲正"}</strong><small>{shortDate(item.createdAt)} · 清算前 {item.balanceBefore} · 清算后 {item.balanceAfter}</small></div><b>{item.clearedAmount}</b>
      </div>) : <p>暂无清算流水。</p>}</div>)}
    </>}
  </section>;
}
