"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, ChartNoAxesCombined, ChevronRight, Clock3, ScanText } from "lucide-react";
import { DIMENSION_STATUS_LABELS, FORMAL_DIMENSION_META, displayDimensionScore, type DimensionEntry } from "@/lib/b4-ui/catalog";
import type { ProfileResearch } from "@/services/evaluation/profile-summary";
import type { StudentDetail } from "./types";
import styles from "./StudentPop.module.css";

type ResearchDimension = ProfileResearch["dimensions"][number];
type Contribution = NonNullable<ResearchDimension["replay"]>["rows"][number];

export function formatNumber(value: number | null | undefined, digits = 1) {
  return value == null ? "未知" : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }).format(value);
}

function signed(value: number) {
  if (Math.abs(value) < 0.005) return "0";
  return (value > 0 ? "+" : "−") + formatNumber(Math.abs(value), 2);
}

export function shortDate(value: string | number | Date) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date(value).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).replaceAll("/", "-");
}

const sourceNames: Record<string, string> = {
  independent_correct: "独立答对", independent_wrong: "独立答错", prompted_correct: "提示后答对",
  prompted_wrong: "提示后答错", unknown: "作答情况未知", missing: "缺交",
};

function ContributionRow({ row, matrixHref, exams, magnitude }: {
  row: Contribution;
  magnitude: number;
  matrixHref: string | null;
  exams: NonNullable<NonNullable<StudentDetail["research"]>["school"]>["exams"];
}) {
  const event = row.assessment?.event;
  const response = row.assessment?.response;
  const communication = row.communication?.communication;
  const exam = exams.find(item => item.id === row.key);
  const headline = event?.description ?? communication?.summary ??
    (response ? sourceNames[response.classification] ?? "正式作答记录" :
      exam ? `${exam.subject} · ${exam.examType} · 名次 ${exam.rank}/${exam.participantCount}` : "已生效证据");
  const responseSemesterId = response?.session?.semesterId ?? response?.class?.semesterId;
  let sourceHref: string | null = null;
  if (matrixHref && response && responseSemesterId) {
    const params = new URLSearchParams(matrixHref.split("?")[1]);
    params.set("semesterId", responseSemesterId);
    if (response.classId) params.set("classId", response.classId);
    else params.delete("classId");
    if (response.sessionId) params.set("sessionId", response.sessionId);
    params.set("questionId", response.questionId);
    params.set("responseId", response.id);
    sourceHref = "/questions?" + params;
  }
  const eventScope = event && new URLSearchParams({
    tool: "fact-editor", semesterId: event.session.semesterId, sessionCode: event.session.code,
    ...(event.session.classId && { classId: event.session.classId }),
  });
  const kind = event?.type ?? (response ? "作答证据" : communication ? `家校沟通 · ${communication.target}` : exam ? "校内考试" : "评价证据");
  return (
    <details className={styles.contribution}>
      <summary><time>{shortDate(row.time)}</time><span><strong>{headline}</strong><small>{kind}</small></span>
        <span className={styles.contributionBar} aria-hidden="true"><i
          data-tone={row.contribution < 0 ? "negative" : "positive"} style={{ width: `${45 * Math.abs(row.contribution) / magnitude}%` }} />
        </span><b data-tone={row.contribution < 0 ? "negative" : "positive"}>{signed(row.contribution)}</b><ChevronRight size={13} /></summary>
      <div className={styles.contributionBody}>
        <div className={styles.contributionNumbers}>
          <span>原始评价 <b>{formatNumber(row.base, 2)}</b></span>
          <span>时点权重 <b>{formatNumber(row.weight, 4)}</b></span>
          {row.priorComparable && <span>7 日前贡献 <b>{row.priorContribution === null ? "当时未计入" : signed(row.priorContribution)}</b></span>}
          {row.assessment && <span>单事件倍率 <b>×{formatNumber(row.assessment.effectiveMultiplier ?? 1, 2)}</b></span>}
          {(row.assessment || row.communication) && <span>评价修订 <b>r{row.assessment?.revision ?? row.communication?.revision}</b></span>}
        </div>
        {row.assessment?.verification && <p>{row.assessment.verification}</p>}
        {row.assessment?.rationale && <p>评价理由 {row.assessment.rationale}</p>}
        {row.assessment?.effectiveReason && <p>调整依据 {row.assessment.effectiveReason}</p>}
        {event?.rawText && event.rawText !== event.description && <blockquote>{event.rawText}</blockquote>}
        {exam && <p>来源凭据 {exam.evidenceRef}</p>}
        {row.communication?.evidenceRef && <p>来源凭据 {row.communication.evidenceRef}</p>}
        {event?.recordingId && event.audioOffsetMs !== null && <p>课堂录音 {Math.floor(event.audioOffsetMs / 60000)} 分 {Math.floor(event.audioOffsetMs / 1000) % 60} 秒</p>}
        {eventScope && <Link className={styles.textLink} href={`/feedback/tools?${eventScope}`}>打开来源课次 <ArrowUpRight size={13} /></Link>}
        {sourceHref && <Link className={styles.textLink} href={sourceHref}>在作答矩阵查看原件 <ArrowUpRight size={13} /></Link>}
      </div>
    </details>
  );
}

function ScorePath({ score }: { score: ResearchDimension }) {
  const part = score.replay;
  if (!part) return null;
  const { curve, changes, minEpisodes, minSessions, minCoverage } = part;
  const level = score.key === "ability" || score.key === "relationship";
  const exam = score.key === "external";
  const weighted = level || exam;
  const requirements = [
    minEpisodes && part.count < minEpisodes ? `还差 ${minEpisodes - part.count} 条独立证据` : "",
    minSessions && part.sessions < minSessions ? `还差 ${minSessions - part.sessions} 个课次` : "",
    minCoverage && (part.coverage ?? 0) < minCoverage ? `需覆盖 ${formatNumber(minCoverage * 100)}% 观察机会` : "",
  ].filter(Boolean);
  if (score.status !== "published" || part.raw === null || score.score === null)
    return requirements.length > 0 ? <p className={styles.requirements}>{requirements.join(" · ")}</p> : null;
  const sum = part.positive + part.negative;
  const stage = exam ? "加权百分位" : level ? "校准水平" : "积累值";
  return <div className={styles.path}>
    <div className={styles.steps}>
      <span>加权净贡献<b>{signed(sum)}</b></span>
      <span>{stage}<b>{formatNumber(part.raw, 2)}</b></span>
      <span>有效分<b>{formatNumber(score.score, 2)}</b></span>
    </div>
    <p>{weighted
      ? (exam ? "按同口径考试名次加权" : "按观察权重校准，证据少时向中间值收缩") + `，再映射至 ${part.floor}–${curve.max} 分。`
      : part.raw < curve.low ? `积累值低于 ${curve.low}，按低段曲线换算。`
      : part.raw < curve.threshold ? `距增幅放缓还差 ${formatNumber(curve.threshold - part.raw, 2)} 积累值，之后逐渐接近 ${curve.max} 分。`
      : `积累达到 ${curve.threshold} 后增幅放缓，逐渐接近 ${curve.max} 分。`}</p>
    {changes && <details>
      <summary>7 日内贡献变化 · {signed(changes.added + changes.retained + changes.removed)}</summary>
      <div className={styles.delta}>
        <span>新计入 <b>{signed(changes.added)}</b></span>
        <span>持续计入 <b>{signed(changes.retained)}</b></span>
        <span>退出计算 <b>{signed(changes.removed)}</b></span>
      </div>
      <p>比较两个时点的全部证据。权重衰减、记录修订和观察窗口移动都可能改变净贡献，分差以正式换算为准。</p>
    </details>}
  </div>;
}

const dimensionMeaning = {
  initiative: "已观察到的自发学习行为",
  ability: "在确认窗口中观察到的理解、吸收、迁移与保持",
  compliance: "适用且明确的学习约定实际落实",
  external: "校内考试事实与同口径化学名次",
  internal: "机构实际学习成果",
  relationship: "经核实的学生与家长反馈及互动",
};

export function StudentProfileResearch({ student, dimension, onDimension, matrixHref, onSchool, onRetry }: {
  student: StudentDetail;
  dimension: DimensionEntry["key"];
  onDimension: (key: DimensionEntry["key"]) => void;
  matrixHref: string | null;
  onSchool: () => void;
  onRetry: () => void;
}) {
  const profile = student.research?.profile;
  const score = profile?.dimensions.find(item => item.key === dimension);
  const parts = score?.replay;
  const magnitude = Math.max(.01, ...(parts?.rows.map(row => Math.abs(row.contribution)) ?? []));
  const covered = profile?.dimensions.filter(row => row.status === "published" && row.score !== null).length ?? 0;
  const examCount = student.research?.school?.exams.filter(row => row.status === "confirmed").length;
  return (
    <section className={styles.panel} data-testid="student-six-dimensions" aria-label="当前六维评价">
      <header className={styles.panelHead}>
        <div><h2><ChartNoAxesCombined size={17} /> 六维评价</h2><p>跨学期累计 · 当前时点评价</p></div>
        <div className={styles.panelMeta}>{profile ? <><span>{profile.ruleVersion ? "当前覆盖" : "评分规则未启用"}</span><strong>{covered}<small> / 6 有效</small></strong></> : <span>{student.rosterStatus ? "读取失败" : "当前学期无归属"}</span>}</div>
      </header>
      {!profile && student.rosterStatus && <p className={styles.message} role="alert">六维评价读取失败。 <button className={styles.textLink} onClick={onRetry}>重试</button></p>}
      <div className={styles.dimensions}>
        {(["upper", "lower"] as const).map(group => <div key={group} className={styles.dimensionGroup}>
          <h3>{group === "upper" ? "上三维 · 学习过程" : "下三维 · 表现与关系"}</h3>
          {Object.entries(FORMAL_DIMENSION_META).filter(([, meta]) => meta.group === group).map(([key, meta]) => {
            const item = profile?.dimensions.find(row => row.key === key);
            const valid = item?.status === "published" && item.score !== null;
            return <button key={key} onClick={() => onDimension(key as DimensionEntry["key"])}
              aria-pressed={key === dimension} className={styles.dimensionRow}>
              <span className={styles.dimensionLabel}>{meta.label}<small>{item ? `${item.evidenceCount} 条证据` : "—"}</small></span>
              <span className={styles.dimensionTrack} aria-hidden="true">{valid && <i style={{ width: `${Math.min(100, Math.max(0, item.score ?? 0))}%` }} />}</span>
              <span className={styles.dimensionValue} data-valid={valid}>{!item ? "—" : valid ? displayDimensionScore(item) : DIMENSION_STATUS_LABELS[item.status]}</span>
            </button>;
          })}
        </div>)}
      </div>
      <div className={styles.dimensionDetail}>
        <header>
          <div><h3>{FORMAL_DIMENSION_META[dimension].label}</h3><p>{dimensionMeaning[dimension]}</p></div>
          {profile && <span className={styles.timestamp}><Clock3 size={13} /> {shortDate(profile.asOfMs)}</span>}
        </header>
        {score && profile?.ruleVersion && <div className={styles.dimensionStats}>
          <div><span>当前有效分</span><strong>{score.status === "published" ? formatNumber(score.score, 2) : DIMENSION_STATUS_LABELS[score.status]}</strong></div>
          <div title={score.priorScore == null ? undefined : `7 日前有效分 ${formatNumber(score.priorScore, 2)}`}><span>7 日分差</span><strong data-tone={score.difference == null ? undefined : score.difference < 0 ? "negative" : "positive"}>
            {score.difference == null ? "—" : <>{score.difference < 0 ? <ArrowDownRight size={15} /> : score.difference > 0 ? <ArrowUpRight size={15} /> : null}{signed(score.difference)}</>}
          </strong></div>
          <div><span>正向贡献</span><strong data-tone="positive">{parts ? signed(parts.positive) : "—"}</strong></div>
          <div><span>负向贡献</span><strong data-tone="negative">{parts ? signed(parts.negative) : "—"}</strong></div>
        </div>}
        {score && <ScorePath score={score} />}
        <p className={styles.explanation}><ScanText size={15} />{score?.explanation ?? (profile && !profile.ruleVersion
          ? "当前没有已启用的评分规则。可从本学期事实、作答与校内考试核对已有证据。"
          : !student.rosterStatus ? "本学期没有该学生的在册记录。" : "证据解释暂不可用。")}</p>
        {score && profile?.ruleVersion && score.difference === null && <p className={styles.quiet}>
          {profile.beforeReadFailed ? "旧时点评价读取失败。" : profile.beforeRuleVersion !== profile.ruleVersion ? "当日无同一规则版本下的可比评价。" : "两个时点都具有有效分时显示差值。"}
        </p>}
        {parts && <p className={styles.quiet}>
          衰减半衰期 {formatNumber(parts.halfLifeDays)} 天
          {parts.coveredOpportunities !== null ? ` · 观察覆盖 ${parts.coveredOpportunities}/${parts.opportunities ?? "未知"}` : ""}
          {parts.minEpisodes !== null ? ` · 最低证据 ${parts.minEpisodes} 条` : ""}
          {Boolean(score?.excludedCount) && ` · 待核对证据 ${score?.excludedCount} 条`}
        </p>}
        {profile?.ruleVersion && <details className={styles.ruleDetails}><summary>当前评分规则</summary><span>{profile.ruleVersion}</span>
          {parts && <p>总权重 {formatNumber(parts.weight, 3)}
            {dimension !== "external" && ` · 增益 ×${formatNumber(parts.gain, 3)}`}
            {(dimension === "ability" || dimension === "relationship") && ` · 收缩系数 ${formatNumber(parts.shrinkage, 3)}`}</p>}</details>}
        {dimension === "external" && <button className={styles.textLink} onClick={onSchool}>校内考试{typeof examCount === "number" ? ` · ${examCount} 条已确认` : ""} <ArrowUpRight size={13} /></button>}
      </div>
      {parts && parts.rows.length > 0 && <div className={styles.contributions}>
        <header><h3>影响记录</h3><span>最近 {parts.rows.length} / {parts.count} 条</span></header>
        {parts.rows.map(row => <ContributionRow key={row.key} row={row} magnitude={magnitude} matrixHref={matrixHref} exams={student.research?.school?.exams ?? []} />)}
      </div>}
    </section>
  );
}
