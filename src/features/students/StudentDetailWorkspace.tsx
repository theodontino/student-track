"use client";

import Link from "next/link";
import { Activity, ArrowUpRight, BookOpen, CalendarCheck, Coins, GraduationCap, ListChecks, MoreHorizontal, Pencil, WalletCards } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingState, StatusBanner } from "@/components/ui";
import type { DimensionEntry } from "@/lib/b4-ui/catalog";
import { StudentRecords } from "./StudentRecords";
import { StudentTrendChart } from "./StudentTrendChart";
import { StudentCheckpointEvidence } from "./StudentCheckpointEvidence";
import { StudentTeachingMemory } from "./StudentTeachingMemory";
import CommunicationPreferencePanel from "./CommunicationPreferencePanel";
import { useStudentDetailWorkspace } from "./useStudentDetailWorkspace";
import { formatNumber, shortDate, StudentProfileResearch } from "./StudentProfileResearch";
import { StudentLedger, StudentSchoolFacts } from "./StudentRelations";
import { StudentPhoto } from "./StudentPhoto";
import { LearningPortrait, StudentResponseResearch } from "./StudentResponseResearch";
import type { StudentPanel } from "./StudentsWorkspace";
import type { StudentDetail, StudentListItem } from "./types";
import styles from "./StudentPop.module.css";

interface Props {
  id: string;
  semesterId: string;
  panel: StudentPanel;
  dimension: DimensionEntry["key"];
  chooseView: (panel: StudentPanel, dimension?: DimensionEntry["key"]) => void;
  onActions: (student: StudentListItem) => void;
  onEdit: (student: StudentListItem) => void;
  onTransfer: (student: StudentListItem) => void;
  onStatus: (student: StudentListItem) => void;
  onDelete: (student: StudentListItem) => void;
  busyStudent: string;
}

const studentViews = [
  { id: "profile", title: "画像", icon: Activity },
  { id: "work", title: "学习与作答", icon: BookOpen },
  { id: "records", title: "记录与干预", icon: ListChecks },
  { id: "school", title: "校内考试", icon: GraduationCap },
] as const;

export default function StudentDetailWorkspace({
  id, semesterId, panel, dimension, chooseView, onActions, onEdit, onTransfer, onStatus, onDelete, busyStudent,
}: Props) {
  const workspace = useStudentDetailWorkspace(id, semesterId);
  const { student, loading, loadError, fetchStudent } = workspace;
  if (loading && !student) return <LoadingState label="正在加载学生档案…" />;
  if (loadError && !student) return <ErrorState message={loadError} action={<Button onClick={() => void fetchStudent()}>重试</Button>} />;
  if (!student) return <EmptyState title="学生不存在" description="链接可能已经失效，可以从名册选择其他学生。" />;

  const summary = student.semesterSummary;
  const scope = new URLSearchParams({ studentId: student.id, semesterId });
  if (student.classId) scope.set("classId", student.classId);
  const matrixHref = student.classId && semesterId ? "/questions?" + scope.toString() : null;
  const formalAccess = student.rosterStatus && semesterId;
  const formalHref = "/teaching?view=interventions&" + scope;
  const school = student.research?.school?.identities.find(row => {
    const today = student.research?.profile?.asOfMs ?? Date.now();
    const date = shortDate(today);
    return row.effectiveFrom <= date && row.effectiveThrough >= date;
  });
  const credit = student.research?.credit;
  const element = student.research?.element;
  const resourceValue = (resource: object | null | undefined, value: number | null | undefined) =>
    resource ? formatNumber(value) : formalAccess ? "读取失败" : "—";

  return (
    <article className={styles.detail} aria-label={`${student.name}的学生档案`}>
      {loadError && <StatusBanner tone="danger">{loadError} <button onClick={() => void fetchStudent()}>重试</button></StatusBanner>}
      <header className={styles.identity} onContextMenu={e=>{e.preventDefault();onActions(student)}}>
        <StudentPhoto name={student.name} id={student.id} />
        <div className={styles.identityMain}>
          <div className={styles.studentTitle}><h2>{student.name}</h2>
            <span data-status={student.rosterStatus ?? "none"}>{student.rosterStatus === "ACTIVE" ? "在读" : student.rosterStatus === "INACTIVE" ? "非活跃" : "当前学期未入册"}</span>
          </div>
          <p>{student.class || "未加入本学期班级"} <span>·</span> {student.studentId || "学号未填写"}
            {school && <><span>·</span> {school.school.name} {school.grade} {school.administrativeClass}</>}</p>
          {student.labels.length > 0 && <div className={styles.labels}>{student.labels.map(label => <span key={label.id}>{label.name}</span>)}</div>}
        </div>
        <div className={styles.profileActions}>
          <button type="button" className={styles.secondary} onClick={()=>onActions(student)}>委派</button>
          <button type="button" className={styles.secondary} onClick={() => onEdit(student)} disabled={!semesterId}><Pencil size={14} /> 编辑资料</button>
          <details className={styles.actionMenu}>
            <summary aria-label="更多学生操作" title="更多学生操作"><MoreHorizontal size={19} /></summary>
            <div>
              {student.statusEffectiveAt && <small>状态生效 {shortDate(student.statusEffectiveAt)}</small>}
              {student.classId && <button onClick={() => onTransfer(student)}>转班</button>}
              {student.rosterStatus && <button disabled={busyStudent === id} onClick={() => onStatus(student)}>{student.rosterStatus === "ACTIVE" ? "设为非活跃" : "恢复在读"}</button>}
              {formalAccess && <Link href={formalHref}>观察与干预</Link>}
              <button onClick={() => onDelete(student)} data-tone="negative">删除学生</button>
            </div>
          </details>
        </div>
      </header>

      <div className={styles.resources} aria-label="个人资源">
        <button aria-pressed={panel === "element"} onClick={() => chooseView("element")}>
          <Coins size={21} /><div><span>元素分</span><strong>{element && element.availableBalance == null ? "余额未知" : resourceValue(element, element?.availableBalance)}</strong></div>
          <small>{element?.availableBalance != null ? `累计 ${formatNumber(element.cumulativeEarned)} · 已清算 ${formatNumber(element.historicalCleared)}`
            : element?.legacyNet ? `历史奖励净额 ${formatNumber(element.legacyNet)}` : "个人元素账本"}</small><ArrowUpRight size={15} />
        </button>
        <button aria-pressed={panel === "credit"} onClick={() => chooseView("credit")}>
          <WalletCards size={21} /><div><span>Credit</span><strong>{resourceValue(credit, credit?.current)}</strong></div>
          <small>{credit?.overdueDebt == null ? "教师承诺与兑现" : `到期债务 ${formatNumber(credit.overdueDebt)} · 已兑现 ${credit.fulfilledCount}`}</small><ArrowUpRight size={15} />
        </button>
      </div>

      <nav className={styles.views} aria-label="学生研究视角">
        {studentViews.map(({ id, title, icon: Icon }) =>
          <button key={id} type="button" aria-current={panel === id ? "page" : undefined} onClick={() => chooseView(id)}><Icon size={15} />{title}</button>
        )}
        {matrixHref && <Link className={styles.matrixLink} href={matrixHref}>作答矩阵 <ArrowUpRight size={15} /></Link>}
      </nav>

      {panel === "profile" && <div className={styles.overview}>
        <StudentProfileResearch student={student} dimension={dimension} onDimension={key => chooseView("profile", key)}
          onSchool={() => chooseView("school")} matrixHref={matrixHref} onRetry={() => void fetchStudent()} />
        <div className={styles.workspacePanels}>
          {formalAccess && <LearningPortrait semesterId={semesterId} studentId={id} matrixHref={"/questions?"+scope} />}
          <StudentFacts student={student} chooseView={chooseView} matrixHref={matrixHref} />
        </div>
      </div>}
      {panel === "work" && <div className={styles.workspacePanels}>
        <div className={styles.workIntro}><div><h3>本学期学习证据</h3><p>课次与检查点保留原来的评分口径。逐题核对可查看初答、提示与改答。</p></div>
          {matrixHref && <Link className={styles.secondary} href={matrixHref}>研究本学生作答 <ArrowUpRight size={15} /></Link>}
        </div>
        {matrixHref && <StudentResponseResearch studentId={student.id} semesterId={semesterId} matrixHref={matrixHref} />}
        <StudentTrendChart metrics={student.sessionMetrics} />
        <StudentCheckpointEvidence studentId={student.id} metrics={student.sessionMetrics} />
      </div>}
      {panel === "records" && <div className={styles.workspacePanels}>
        <StudentRecords student={student} activePanel={workspace.activePanel} setActivePanel={workspace.setActivePanel}
          eventHasMore={workspace.eventHasMore} commHasMore={workspace.commHasMore}
          loadingMore={workspace.loadingMore} recordsError={workspace.recordsError}
          loadMoreEvents={workspace.loadMoreEvents} loadMoreCommunications={workspace.loadMoreCommunications} />
        <StudentTeachingMemory studentId={student.id} semesterId={semesterId || undefined} />
        <CommunicationPreferencePanel studentId={student.id} />
      </div>}
      {panel === "school" && <>
        {formalAccess && <Link className={styles.textLink} href={"/system/rules?view=evidence&"+scope}>登记校内考试 <ArrowUpRight size={14}/></Link>}
        <StudentSchoolFacts student={student} onRetry={() => void fetchStudent()} />
      </>}
      {(panel === "element" || panel === "credit") && <StudentLedger kind={panel} student={student} semesterId={semesterId} />}
      <span className={styles.scope}>{summary?.semester.name ?? "当前所选学期"}</span>
    </article>
  );
}

function StudentFacts({ student, chooseView, matrixHref }: {
  student: StudentDetail;
  chooseView: (panel: StudentPanel) => void;
  matrixHref: string | null;
}) {
  const summary = student.semesterSummary;
  const recent = [
    ...student.events.map(row => ({ id: row.id, date: row.session.date, type: row.type, text: row.description, panel: "records" as const })),
    ...student.communications.map(row => ({ id: row.id, date: row.session.date, type: "家校沟通", text: row.summary, panel: "records" as const })),
    ...student.sessionMetrics.map(row => ({
      id: row.id, date: row.date, type: row.session?.type === "CHECKPOINT" ? "检查点" : "课次评价",
      text: [row.session?.displayLabel || (row.session?.lessonNumber ? `授课 #${row.session.lessonNumber}` : row.session?.code), row.rawScore != null && row.maxScore != null ? `卷面 ${row.rawScore}/${row.maxScore}` : null].filter(Boolean).join(" · ") || "查看本课评价",
      panel: "work" as const,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  return <section className={styles.panel} aria-label="学期事实">
    <header className={styles.panelHead}><div><h2><CalendarCheck size={17} /> 学期事实</h2><p>{summary?.semester.name ?? (student.rosterStatus ? "本学期" : "学生未加入本学期名单")}</p></div></header>
    <div className={styles.factNumbers}>
      <div><strong>{summary?.ratedSessionCount ?? student.sessionMetrics.length}</strong><span>课次评价</span></div>
      <div><strong>{student.events.length}{student._pagination?.eventHasMore ? "+" : ""}</strong><span>事件记录</span></div>
      <div><strong>{summary?.presentCount ?? student.attendances.filter(row => row.present).length}<small> / {summary?.attendanceRecordedCount ?? student.attendances.length}</small></strong><span>出勤 / 已记录</span></div>
    </div>
    <header className={styles.factHead}><h3>近期证据</h3><button className={styles.textLink} onClick={() => chooseView("records")}>全部记录 <ArrowUpRight size={13} /></button></header>
    {!recent.length && <p className={styles.message}>本学期暂无课次评价、事件或沟通记录。</p>}
    {recent.map(row => <button key={row.id} className={styles.factRow} onClick={() => chooseView(row.panel)}>
      <time>{row.date.slice(5, 10)}</time><span><small>{row.type}</small><strong>{row.text}</strong></span><ArrowUpRight size={13} />
    </button>)}
    {matrixHref && <Link className={styles.factMatrix} href={matrixHref}><BookOpen size={16} /><span><strong>逐题作答</strong><small>查看初答、提示依赖和作答原件</small></span><ArrowUpRight size={15} /></Link>}
  </section>;
}
