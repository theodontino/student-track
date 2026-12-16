"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import styles from "./Academic.module.css";
import { useParams, useRouter } from "next/navigation";
import { Button, Dialog, EmptyState, ErrorState, Input, LoadingState, MetricCard, PageHeader, Section, StatusBanner } from "@/components/ui";
import { ClassGroupPanel } from "@/features/courses/ClassGroupPanel";
import { SessionDialog } from "@/features/courses/SessionDialog";
import { SessionConfigurationDialog } from "./SessionConfigurationDialog";
import { CheckpointAssessmentDialog } from "./CheckpointAssessmentDialog";
import { SemesterMaterialImport } from "./SemesterMaterialImport";
import { SessionMaterialDialog } from "./SessionMaterialDialog";
import { sessionDisplayLabel, usesAttendance, type SessionSemantics } from "@/lib/session-semantics";
import { downloadFile, requestJson } from "@/lib/api-client";
import type { FeedbackScriptLibraryResponse } from "@/lib/feedback-script-library";
import { getProductCapabilities } from "@/lib/product-edition";

interface Session extends SessionSemantics {
  id: string;
  code: string;
  date: string;
  semesterNumber: number;
  class: { id?: string; code: string; name: string | null } | null;
  groupLessonSession?: { groupLesson: { id: string; sequence: number; title: string } } | null;
  _count: { attendances: number };
}
interface SemesterClass { id: string; code: string; name: string | null; activeStudentCount: number; inactiveStudentCount: number; sessionCount: number; }
interface SemesterDetail { id: string; name: string; startDate: string; endDate: string; sessions: Session[]; classes: SemesterClass[]; sessionCount: number; checkpointCount: number; totalStudents: number; attendances: number; }
interface ProgressChoice { group: { id: string; name: string }; lesson: { id: string; sequence: number; title: string } | null; status: string; }
interface RecycleImpact { kind: "class" | "semester"; id: string; name: string; sessionCount: number; batchCount: number; factCount: number; intakeRunCount: number; planCount?: number; directPlanCount?: number; affectedPlanCount?: number; classCount?: number; }
interface FactsImpact { session: { id: string; code: string }; metricCount: number; attendanceCount: number; eventCount: number; teacherHandlingCount: number; intakeRunCount: number; draftCount: number; transcriptDraftCount: number; preserved: { communications: number; feedbackPlans: number; commonMaterial: boolean; groupLessonLink: boolean }; }
interface StepPresetPreview {
  semester: { id: string; name: string };
  session: { id: string; code: string; number: number; date: string; title: string };
  class: { id: string; code: string; name: string };
  materials: { knowledgePoints: string[]; classroomFocus: string[]; homework: string[] };
  students: Array<{ studentId: string; name: string }>;
}
interface StepTransferState {
  id: string;
  status: string;
  resultCode: string | null;
  revision: number;
}

function summarizeMaterial(value: string, fallback = "—") {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  return normalized.length > 80 ? `${normalized.slice(0, 80)}…` : normalized;
}

export default function SemesterDetailWorkspace() {
  const params = useParams();
  const router = useRouter();
  const [selectedClass, setSelectedClass] = useState("");
  const [selectedSession, setSelectedSession] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    function read() {
      const q = new URLSearchParams(location.search);
      setSelectedClass(q.get("classId") ?? "");
      setSelectedSession(q.get("sessionId") ?? "");
      setSearch(q.get("search") ?? "");
    }
    read();
    window.addEventListener("popstate",read);
    return () => window.removeEventListener("popstate",read);
  }, []);
  function filter(classId:string, keyword:string) {
    setSelectedClass(classId); setSearch(keyword); setSelectedSession("");
    const url = new URL(location.href);
    url.searchParams.delete("sessionId");
    url.searchParams.delete("sessionCode");
    url.searchParams.delete("class");
    if (classId) url.searchParams.set("classId",classId); else url.searchParams.delete("classId");
    if (keyword) url.searchParams.set("search",keyword); else url.searchParams.delete("search");
    history.replaceState(null, "", url);
    window.dispatchEvent(new Event("st-scope-change"));
  }
  const [semester, setSemester] = useState<SemesterDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [classDialogOpen, setClassDialogOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<SemesterClass | null>(null);
  const [classCode, setClassCode] = useState("");
  const [className, setClassName] = useState("");
  const [classError, setClassError] = useState("");
  const [savingClass, setSavingClass] = useState(false);
  const [exportingClassId, setExportingClassId] = useState<string | null>(null);
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [sessionDialogType, setSessionDialogType] = useState<"REGULAR" | "CHECKPOINT">("REGULAR");
  const [assessmentSessionId, setAssessmentSessionId] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [progressSession, setProgressSession] = useState<Session | null>(null);
  const [configurationSession, setConfigurationSession] = useState<Session | null>(null);
  const [materialSession, setMaterialSession] = useState<Session | null>(null);
  const [progressChoice, setProgressChoice] = useState("");
  const [progressLessons, setProgressLessons] = useState<Array<{ id: string; sequence: number; title: string }>>([]);
  const [progressGroupName, setProgressGroupName] = useState("");
  const [savingProgress, setSavingProgress] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "class" | "semester"; id: string; name: string } | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<RecycleImpact | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [factsTarget, setFactsTarget] = useState<Session | null>(null);
  const [factsImpact, setFactsImpact] = useState<FactsImpact | null>(null);
  const [clearingFacts, setClearingFacts] = useState(false);
  const [scriptLibrary, setScriptLibrary] = useState<FeedbackScriptLibraryResponse>({ library: null, recommendedLessonNumber: null });
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [libraryError, setLibraryError] = useState("");
  const directStepBridgeAvailable = getProductCapabilities().stepDirectBridge;
  const [stepSession, setStepSession] = useState<Session | null>(null);
  const [stepPreview, setStepPreview] = useState<StepPresetPreview | null>(null);
  const [stepTransfer, setStepTransfer] = useState<StepTransferState | null>(null);
  const [stepBridgeError, setStepBridgeError] = useState("");
  const [loadingStepPreview, setLoadingStepPreview] = useState(false);
  const [queueingStepPreset, setQueueingStepPreset] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setSemester(await requestJson<SemesterDetail>(`/api/semesters/${params.id}`)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "加载学期详情失败"); }
    finally { setLoading(false); }
  }, [params.id]);
  useEffect(() => { void load(); }, [load]);

  const loadScriptLibrary = useCallback(async () => {
    setLoadingLibrary(true);
    setLibraryError("");
    try {
      setScriptLibrary(await requestJson<FeedbackScriptLibraryResponse>(`/api/feedback/script-library?semesterId=${encodeURIComponent(String(params.id))}`));
    } catch (reason) {
      setLibraryError(reason instanceof Error ? reason.message : "读取学期公共材料失败");
    } finally {
      setLoadingLibrary(false);
    }
  }, [params.id]);
  useEffect(() => { void loadScriptLibrary(); }, [loadScriptLibrary]);

  useEffect(() => {
    if (!stepTransfer || stepTransfer.status !== "pending_send") return;
    const timer = window.setInterval(() => {
      void requestJson<{ transfer: StepTransferState }>(`/api/step-bridge/transfers/${encodeURIComponent(stepTransfer.id)}`)
        .then(({ transfer }) => setStepTransfer(transfer))
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [stepTransfer]);

  useEffect(() => {
    if (!semester || window.location.hash !== "#semester-common-materials") return;
    window.requestAnimationFrame(() => document.getElementById("semester-common-materials")?.scrollIntoView());
  }, [semester]);

  function openClassDialog(klass?: SemesterClass) {
    setEditingClass(klass ?? null);
    setClassCode(klass?.code ?? "");
    setClassName(klass?.name ?? "");
    setClassError("");
    setClassDialogOpen(true);
  }

  async function saveClass(event: React.FormEvent) {
    event.preventDefault();
    setSavingClass(true);
    setClassError("");
    try {
      await requestJson<SemesterClass>(editingClass ? `/api/classes/${editingClass.id}` : `/api/semesters/${semester?.id ?? params.id}/classes`, {
        method: editingClass ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: classCode, name: className || null }),
      });
      setClassDialogOpen(false);
      await load();
    } catch (reason) {
      setClassError(reason instanceof Error ? reason.message : "保存班级失败");
    } finally {
      setSavingClass(false);
    }
  }

  async function exportStepRoster(klass: SemesterClass) {
    setExportingClassId(klass.id);
    setError("");
    try { await downloadFile(`/api/classes/${encodeURIComponent(klass.id)}/step-roster`, `${klass.code}.step-roster.json`); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "导出 STEP 花名册失败"); }
    finally { setExportingClassId(null); }
  }

  async function openProgress(session: Session) {
    setSessionError("");
    try {
      const [{ progress }, { groups }] = await Promise.all([
        requestJson<{ progress: ProgressChoice | null }>(`/api/sessions/${encodeURIComponent(session.id)}/group-progress`),
        requestJson<{ groups: Array<{ id: string; lessons: Array<{ id: string; sequence: number; title: string }> }> }>(`/api/semesters/${encodeURIComponent(semester?.id ?? "")}/class-groups`),
      ]);
      if (!progress) { setSessionError("该班级不属于班级组，无需调整共同进度。"); return; }
      setProgressSession(session); setProgressGroupName(progress.group.name); setProgressLessons(groups.find((group) => group.id === progress.group.id)?.lessons ?? []); setProgressChoice(progress.lesson?.id ?? "");
    } catch (reason) { setSessionError(reason instanceof Error ? reason.message : "读取共同进度失败"); }
  }

  async function openStepPreview(session: Session) {
    setStepSession(session);
    setStepPreview(null);
    setStepTransfer(null);
    setStepBridgeError("");
    setLoadingStepPreview(true);
    try {
      setStepPreview(await requestJson<StepPresetPreview>(`/api/step-bridge/sessions/${encodeURIComponent(session.id)}/preset`));
    } catch (reason) {
      setStepBridgeError(reason instanceof Error ? reason.message : "读取 STEP 课次预览失败");
    } finally {
      setLoadingStepPreview(false);
    }
  }

  async function queueStepPreset() {
    if (!stepSession) return;
    setQueueingStepPreset(true);
    setStepBridgeError("");
    try {
      const result = await requestJson<{ transfer: StepTransferState }>(`/api/step-bridge/sessions/${encodeURIComponent(stepSession.id)}/preset`, { method: "POST" });
      setStepTransfer(result.transfer);
    } catch (reason) {
      setStepBridgeError(reason instanceof Error ? reason.message : "准备 STEP 课次发送失败");
    } finally {
      setQueueingStepPreset(false);
    }
  }

  async function saveProgress(event: React.FormEvent) {
    event.preventDefault();
    if (!progressSession) return;
    setSavingProgress(true); setSessionError("");
    try {
      await requestJson(`/api/sessions/${encodeURIComponent(progressSession.id)}/group-progress`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groupLessonId: progressChoice || null }) });
      setProgressSession(null); await load();
    } catch (reason) { setSessionError(reason instanceof Error ? reason.message : "调整共同进度失败"); }
    finally { setSavingProgress(false); }
  }

  async function prepareDelete(kind: "class" | "semester", id: string, name: string) {
    setSessionError(""); setDeleteTarget({ kind, id, name }); setDeleteImpact(null);
    try { setDeleteImpact(await requestJson<RecycleImpact>(`/api/recycle-bin/impact?kind=${kind}&id=${encodeURIComponent(id)}`)); }
    catch (reason) { setSessionError(reason instanceof Error ? reason.message : "读取删除影响失败"); setDeleteTarget(null); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await requestJson(`/api/${deleteTarget.kind === "semester" ? "semesters" : "classes"}/${encodeURIComponent(deleteTarget.id)}`, { method: "DELETE" });
      if (deleteTarget.kind === "semester") { router.push("/semesters"); return; }
      setDeleteTarget(null); await load();
    } catch (reason) { setSessionError(reason instanceof Error ? reason.message : "移入回收站失败"); }
    finally { setDeleting(false); }
  }

  async function prepareClearFacts(session: Session) {
    setSessionError(""); setFactsTarget(session); setFactsImpact(null);
    try { setFactsImpact(await requestJson<FactsImpact>(`/api/sessions/${encodeURIComponent(session.id)}/facts`)); }
    catch (reason) { setSessionError(reason instanceof Error ? reason.message : "读取课次事实失败"); setFactsTarget(null); }
  }

  async function confirmClearFacts() {
    if (!factsTarget) return;
    setClearingFacts(true);
    try {
      await requestJson(`/api/sessions/${encodeURIComponent(factsTarget.id)}/facts`, { method: "DELETE" });
      setFactsTarget(null); await load();
    } catch (reason) { setSessionError(reason instanceof Error ? reason.message : "清空课次事实失败"); }
    finally { setClearingFacts(false); }
  }

  if (loading) return <LoadingState label="正在加载学期详情…" />;
  if (error) return <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />;
  if (!semester) return <EmptyState title="学期不存在" />;

  const currentClass = semester.classes.find(item=>item.id===selectedClass);
  const visibleSessions = semester.sessions.filter(item=>
    (!currentClass || item.class?.id===currentClass.id) && (!selectedSession || item.id===selectedSession) &&
    [item.date,item.code,sessionDisplayLabel(item),item.class?.name,item.class?.code].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const scope = new URLSearchParams({ semesterId:semester.id,...(currentClass ? {classId: currentClass.id} : {}) });
  return <div className={styles.workspace}>
    <nav className={styles.breadcrumb}><Link href="/semesters">学期 / 课次</Link> ／ <Link href={"/dashboard/classes?"+scope}>班级仪表 ↗</Link></nav>
    <PageHeader
      title={semester.name}
      description={`${semester.startDate} → ${semester.endDate}`}
      actions={<div className="semester-detail-actions"><Button variant="danger" onClick={() => void prepareDelete("semester", semester.id, semester.name)}>删除学期</Button><Button variant="secondary" onClick={() => router.push(`/students?semesterId=${encodeURIComponent(semester.id)}`)}>导入花名册</Button><Button onClick={() => openClassDialog()}>新建班级</Button></div>}
    />
    <div className="semester-metrics"><MetricCard label="授课次数" value={semester.sessionCount} detail={`另有 ${semester.checkpointCount ?? 0} 个检查点，不计为授课`} tone="brand" /><MetricCard label="学生总数" value={semester.totalStudents} tone="success" /><MetricCard label="考勤记录总数" value={semester.attendances} tone="warning" /></div>
    <nav className={styles.index}>
      <a href="#term-sessions">课次时间线</a><a href="#term-roster">班级管理</a>
      <a href="#term-progress">共同进度</a><a href="#semester-common-materials">公共材料</a>
    </nav>
    {configurationSession && <SessionConfigurationDialog key={configurationSession.id} session={configurationSession} onClose={() => setConfigurationSession(null)} onSaved={() => { setConfigurationSession(null); void load(); }} />}
    {assessmentSessionId && <CheckpointAssessmentDialog key={assessmentSessionId} sessionId={assessmentSessionId} onClose={() => setAssessmentSessionId("")} />}
    <div id="term-sessions"><Section title="课次列表" description="正常课使用稳定授课编号；考试等检查点只记录证据，不占授课次数。" actions={<div className="semester-detail-actions"><Button variant="secondary" onClick={() => { setSessionError(""); setSessionDialogType("CHECKPOINT"); setSessionDialogOpen(true); }} disabled={semester.classes.length === 0}>新建检查点</Button><Button onClick={() => { setSessionError(""); setSessionDialogType("REGULAR"); setSessionDialogOpen(true); }} disabled={semester.classes.length === 0}>新建课次</Button></div>}>
      {sessionError && !sessionDialogOpen && !progressSession && <StatusBanner tone="danger">{sessionError}</StatusBanner>}
      <div className={styles.toolbar}>
        <select aria-label="按班级筛选课次" value={currentClass?.id ?? ""} onChange={e=>filter(e.target.value,search)}>
          <option value="">全部班级</option>
          {semester.classes.map(c=><option key={c.id} value={c.id}>{c.name || c.code}</option>)}
        </select>
        <label><input type="search" aria-label="查找课次" value={search} onChange={e=>filter(selectedClass,e.target.value)} placeholder="日期、课次、教学节点"/></label>
        {(selectedSession || search || selectedClass) && <button onClick={()=>filter("","")}>查看全部</button>}
        <span>{visibleSessions.length} 个节点</span>
      </div>
      {!visibleSessions.length ? <EmptyState title={semester.sessions.length ? "当前筛选无匹配课次" : "暂无课次记录"} /> : <div className="semester-session-table-wrap"><table className="semester-session-table">
        <thead><tr><th>课次编码</th><th>日期</th><th>教学节点</th><th>班级</th><th>班级组进度</th><th>考勤人数</th><th>操作</th></tr></thead>
        <tbody>{visibleSessions.map((session) => <tr key={session.id}>
          <td><Link href={"/questions?"+new URLSearchParams({semesterId:semester.id,sessionId:session.id,...(session.class?.id ? {classId:session.class.id} : {})})}>{session.code} ↗</Link>
            <small><Link href={"/teaching?"+new URLSearchParams({view:"prep",semesterId:semester.id,sessionId:session.id,...(session.class?.id ? {classId:session.class.id} : {})})}>备课</Link> · <Link href={"/feedback?"+new URLSearchParams({semesterId:semester.id,sessionCode:session.code,...(session.class?.id ? {classId:session.class.id} : {})})}>课后</Link></small></td><td>{session.date}</td><td>{sessionDisplayLabel(session)}<small>{session.type === "CHECKPOINT" ? "检查点 · " : ""}时间线 {session.semesterNumber}</small></td>
          <td>{session.class ? (session.class.name ?? session.class.code) : "全校"}</td>
          <td>{session.type === "CHECKPOINT" ? "不参与" : session.groupLessonSession?.groupLesson ? `第 ${session.groupLessonSession.groupLesson.sequence} 讲 · ${session.groupLessonSession.groupLesson.title}` : "独立课次"}</td>
          <td>{usesAttendance(session) ? session._count.attendances : "N/A"}</td>
          <td><div className="semester-detail-actions">
            {session.type === "CHECKPOINT" ? <Button variant="secondary" uiSize="sm" onClick={() => setAssessmentSessionId(session.id)}>录入原始成绩</Button> : <>
              {directStepBridgeAvailable && <Button variant="ghost" uiSize="sm" onClick={() => void openStepPreview(session)} disabled={!session.class}>发送到 STEP</Button>}
              <Button variant="ghost" uiSize="sm" onClick={() => void openProgress(session)} disabled={!session.class}>调整共同进度</Button>
              <Button variant="ghost" uiSize="sm" onClick={() => setMaterialSession(session)}>本课材料</Button>
            </>}
            <Button variant="ghost" uiSize="sm" onClick={() => setConfigurationSession(session)}>显示与指标</Button>
            <Button variant="danger" uiSize="sm" onClick={() => void prepareClearFacts(session)}>清空事实</Button>
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    </Section></div>
    <div id="term-roster"><Section title="班级列表" description="班级编号只在本学期内唯一；不同学期可以复用同一编号。">
      {semester.classes.length === 0 ? <EmptyState title="暂无班级" description="先创建班级或从学生页导入本学期花名册。" action={<Button onClick={() => openClassDialog()}>新建班级</Button>} /> : <div className="semester-session-table-wrap"><table className="semester-session-table"><thead><tr><th>班级编号</th><th>班级名称</th><th>在读人数</th><th>非活跃人数</th><th>课次数</th><th>操作</th></tr></thead><tbody>{semester.classes.map((klass) => <tr key={klass.id}><td>{klass.code}</td><td><Link href={"/classes?"+new URLSearchParams({view:"overview", semesterId:semester.id,classId:klass.id})}>{klass.name ?? klass.code} ↗</Link></td><td>{klass.activeStudentCount}</td><td>{klass.inactiveStudentCount}</td><td>{klass.sessionCount}</td><td><Button variant="ghost" uiSize="sm" onClick={() => openClassDialog(klass)}>编辑</Button>{" "}<Button variant="ghost" uiSize="sm" onClick={() => void exportStepRoster(klass)} disabled={exportingClassId !== null}>{exportingClassId === klass.id ? "导出中…" : "导出到 STEP"}</Button>{" "}<Button variant="danger" uiSize="sm" onClick={() => void prepareDelete("class", klass.id, klass.name ?? klass.code)}>删除</Button></td></tr>)}</tbody></table></div>}
    </Section></div>
    <div id="semester-common-materials" className="semester-common-materials">
      <Section
        title="学期公共材料"
        description="可分批追加材料，同号课次由教师决定保留或替换。新共同讲次按同号材料建立待确认草稿；已有讲次和历史反馈不会自动覆盖。"
      >
        {libraryError && <StatusBanner tone="danger">{libraryError}<Button variant="ghost" onClick={() => void loadScriptLibrary()}>重试</Button></StatusBanner>}
        {loadingLibrary ? <LoadingState label="正在读取学期公共材料…" /> : <SemesterMaterialImport key={semester.id} semesterId={semester.id} initialLibrary={scriptLibrary} onLibraryChange={setScriptLibrary} compact />}
        {scriptLibrary.library && <>
          {scriptLibrary.library.warnings.length > 0 && <StatusBanner tone="warning"><strong>导入警告</strong><ul>{scriptLibrary.library.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></StatusBanner>}
          <div className="semester-session-table-wrap"><table className="semester-session-table semester-material-table"><thead><tr><th>课次</th><th>课程主题</th><th>群反馈摘要</th><th>统一测评摘要</th><th>私反馈模板摘要</th></tr></thead><tbody>{scriptLibrary.library.entries.map((entry) => <tr key={entry.lessonNumber}><td>第 {entry.lessonNumber} 课</td><td><strong>{entry.topic || entry.material?.lessonTitle || "—"}</strong>{entry.note && <small>备注：{summarizeMaterial(entry.note)}</small>}</td><td>{summarizeMaterial(entry.groupFeedback)}</td><td>{summarizeMaterial(entry.material?.assessmentBriefRaw ?? "")}</td><td><span>全对：{summarizeMaterial(entry.perfectPrivateFeedback)}</span><small>有错误：{summarizeMaterial(entry.errorPrivateFeedback)}</small></td></tr>)}</tbody></table></div>
        </>}
      </Section>
    </div>
    <div id="term-progress"><ClassGroupPanel semesterId={semester.id} classes={semester.classes} sessions={semester.sessions.filter((session) => session.type !== "CHECKPOINT")} /></div>
    {materialSession && <SessionMaterialDialog key={materialSession.id} session={materialSession} library={scriptLibrary} onClose={() => setMaterialSession(null)} />}
    <Dialog open={classDialogOpen} title={editingClass ? "编辑班级" : "新建班级"} onClose={() => { if (!savingClass) setClassDialogOpen(false); }}>
      <form onSubmit={saveClass} className="dialog-form">{classError && <StatusBanner tone="danger">{classError}</StatusBanner>}<label>班级编号<Input required value={classCode} onChange={(event) => setClassCode(event.target.value)} /></label><label>班级名称<Input value={className} onChange={(event) => setClassName(event.target.value)} /></label><div className="dialog-form__actions"><Button variant="secondary" onClick={() => setClassDialogOpen(false)} disabled={savingClass}>取消</Button><Button type="submit" disabled={savingClass}>{savingClass ? "保存中…" : "保存班级"}</Button></div></form>
    </Dialog>
    <SessionDialog open={sessionDialogOpen} initialType={sessionDialogType} semesterId={semester.id} classes={semester.classes} onClose={() => setSessionDialogOpen(false)} onSaved={async (session) => { await load(); if (session.type === "CHECKPOINT" && session.id) setAssessmentSessionId(session.id); }} />
    <Dialog open={Boolean(stepSession)} title="发送课次到 STEP" onClose={() => { if (!queueingStepPreset) setStepSession(null); }}>
      <div className="dialog-form">
        {stepBridgeError && <StatusBanner tone="danger">{stepBridgeError}</StatusBanner>}
        {loadingStepPreview ? <LoadingState label="正在准备课次预览…" /> : stepPreview && <>
          <p><strong>{stepPreview.session.title}</strong></p>
          <p className="dialog-form__hint">{stepPreview.semester.name} · {stepPreview.class.name || stepPreview.class.code} · 稳定授课编号 #{stepPreview.session.number} · {stepPreview.session.date} · {stepPreview.students.length} 名在读学生</p>
          <div className="semester-material-overview">
            <div><span>知识点</span><strong>{stepPreview.materials.knowledgePoints.length}</strong></div>
            <div><span>课堂重点</span><strong>{stepPreview.materials.classroomFocus.length}</strong></div>
            <div><span>课后任务</span><strong>{stepPreview.materials.homework.length}</strong></div>
          </div>
          {!stepTransfer && <StatusBanner tone="info">发送后，请在 iPhone 的 STEP 中打开“接收下一节课”。两端会保存同一个班级与稳定授课编号 #{stepPreview.session.number}，完成课堂后按这个编号检索；手动发送回 Student Track 后仍需教师复核确认。调整时间线或插入检查点不会改变绑定。</StatusBanner>}
          {stepTransfer?.status === "pending_send" && <StatusBanner tone="warning">已进入发送队列，正在等待 STEP 前台接收。你可以关闭此窗口，发送状态会保留。</StatusBanner>}
          {stepTransfer?.status === "sent" && <StatusBanner tone="success">STEP 已收到这节课，可以在 iPhone 上开始课堂。</StatusBanner>}
          {stepTransfer?.status === "needs_attention" && <StatusBanner tone="danger">本次发送需要处理，请检查 STEP 直连状态后重试。</StatusBanner>}
        </>}
        <div className="dialog-form__actions">
          <Button variant="secondary" onClick={() => setStepSession(null)} disabled={queueingStepPreset}>关闭</Button>
          {!stepTransfer && <Button onClick={() => void queueStepPreset()} disabled={!stepPreview || queueingStepPreset}>{queueingStepPreset ? "准备发送中…" : "确认发送到 STEP"}</Button>}
        </div>
      </div>
    </Dialog>
    <Dialog open={Boolean(progressSession)} title="调整班级组共同进度" onClose={() => { if (!savingProgress) setProgressSession(null); }}><form className="dialog-form" onSubmit={saveProgress}>{sessionError && <StatusBanner tone="danger">{sessionError}</StatusBanner>}<p className="dialog-form__hint">{progressGroupName} · {progressSession?.class?.name ?? progressSession?.class?.code} · {progressSession?.code}</p><label>对应共同课<select value={progressChoice} onChange={(event) => setProgressChoice(event.target.value)}><option value="">设为独立课次</option>{progressLessons.map((lesson) => <option key={lesson.id} value={lesson.id}>第 {lesson.sequence} 讲 · {lesson.title}</option>)}</select></label><p className="dialog-form__hint">调整只改变共同进度关系，不移动或合并本课的评分、考勤和事件。</p><div className="dialog-form__actions"><Button variant="secondary" onClick={() => setProgressSession(null)}>取消</Button><Button type="submit" disabled={savingProgress}>{savingProgress ? "保存中…" : "保存调整"}</Button></div></form></Dialog>
    <Dialog open={Boolean(deleteTarget)} title={`删除${deleteTarget?.kind === "semester" ? "学期" : "班级"}`} onClose={() => { if (!deleting) setDeleteTarget(null); }}><div className="dialog-form">{sessionError && <StatusBanner tone="danger">{sessionError}</StatusBanner>}{!deleteImpact ? <LoadingState label="正在统计影响…" /> : <><StatusBanner tone="warning">删除后 30 天内可以恢复；期间该范围不可用。运行中的生成会先暂停。</StatusBanner><p><strong>{deleteTarget?.name}</strong>：{deleteImpact.classCount !== undefined ? `${deleteImpact.classCount} 个班级、` : ""}{deleteImpact.sessionCount} 个课次、{deleteImpact.affectedPlanCount ?? deleteImpact.planCount ?? deleteImpact.directPlanCount ?? 0} 份受影响计划。</p>{deleteImpact.batchCount > 0 && <StatusBanner tone="danger">其中 {deleteImpact.batchCount} 份多班计划会连同所有班级结果整体停用；到期时整份清除。</StatusBanner>}<p className="dialog-form__hint">原始 ID 与关联数据在恢复期内保留。恢复后，原本手动归档的计划仍保持归档。</p></>}<div className="dialog-form__actions"><Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>取消</Button><Button variant="danger" onClick={() => void confirmDelete()} disabled={deleting || !deleteImpact}>{deleting ? "正在移入…" : "移入回收站"}</Button></div></div></Dialog>
<Dialog open={Boolean(factsTarget)} title="清空课次已录入事实" onClose={() => { if (!clearingFacts) setFactsTarget(null); }}><div className="dialog-form">{sessionError && <StatusBanner tone="danger">{sessionError}</StatusBanner>}{!factsImpact ? <LoadingState label="正在统计事实…" /> : <><StatusBanner tone="danger">此操作会先创建并校验数据库备份，然后清空当前事实。计划快照与已经生成的反馈不会改变。</StatusBanner><p><strong>{factsImpact.session.code}</strong> 将清除：评分 {factsImpact.metricCount}、考勤 {factsImpact.attendanceCount}、事件 {factsImpact.eventCount}（其中教师处理 {factsImpact.teacherHandlingCount}）、录入运行 {factsImpact.intakeRunCount}，以及 {factsImpact.transcriptDraftCount ?? 0} 份逐字稿原文、分析历史与本课实际教学记录。</p><p className="dialog-form__hint">保留 {factsImpact.preserved.communications} 条沟通、{factsImpact.preserved.feedbackPlans} 份计划，以及公共材料和共同课关联。清空后可重新上传同一文件。</p></>}<div className="dialog-form__actions"><Button variant="secondary" onClick={() => setFactsTarget(null)} disabled={clearingFacts}>取消</Button><Button variant="danger" onClick={() => void confirmClearFacts()} disabled={clearingFacts || !factsImpact}>{clearingFacts ? "正在备份并清空…" : "确认清空事实"}</Button></div></div></Dialog>
  </div>;
}
