"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronDown, ChevronRight, ContactRound, Plus, Search, Upload } from "lucide-react";
import { Button, ConfirmDialog, ErrorState, LoadingState, StatusBanner } from "@/components/ui";
import { FORMAL_DIMENSION_META, DIMENSION_STATUS_LABELS, displayDimensionScore, type DimensionEntry } from "@/lib/b4-ui/catalog";
import { SemesterContextSelector } from "@/features/teaching-context/SemesterContextSelector";
import { StudentEditorDialog } from "./StudentEditorDialog";
import { StudentImportDialog } from "./StudentImportDialog";
import { StudentTransferDialog } from "./StudentTransferDialog";
import StudentDetailWorkspace from "./StudentDetailWorkspace";
import { useCommand } from "@/features/dashboard/CommandContext";
import { useStudentsWorkspace } from "./useStudentsWorkspace";
import type { StudentListItem } from "./types";
import styles from "./StudentPop.module.css";

const panels = ["profile", "work", "records", "school", "element", "credit"] as const;
export type StudentPanel = typeof panels[number];

function questionReturn(value: string | null) {
  if (!value?.match(/^\/questions(?:\?|$)/)) return null;
  const url = new URL(value, "https://student-track.local");
  return url.pathname === "/questions" ? url.pathname + url.search : null;
}

export default function StudentsWorkspace() {
  const params = useParams<{ id?: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const workspace = useStudentsWorkspace();
  const [target,setTarget] = useState<StudentListItem>();
  const [notice,setNotice] = useState("");
  const [actions,setActions] = useState<HTMLDialogElement|null>(null);
  function showActions(student:StudentListItem) {
    setTarget(student);
    setNotice("");
    actions?.showModal();
  }
  const actionScope = new URLSearchParams({semesterId:workspace.selectedSemesterId,studentId:target?.id ?? ""});
  if(target?.classId)actionScope.set("classId",target.classId);
  const visibleScope = workspace.loadedSemesterId === workspace.selectedSemesterId;
  const studentId = params.id ?? (visibleScope ? workspace.filteredStudents[0]?.id : undefined);
  const { setProfileScope } = useCommand();
  const activeClass = visibleScope ? workspace.students.find(row => row.id === studentId)?.classId : null;
  useEffect(() => {
    if (!studentId || !workspace.selectedSemesterId || !visibleScope) return;
    setProfileScope({ studentId, classId: activeClass ?? "", semesterId: workspace.selectedSemesterId });
    return () => setProfileScope(null);
  }, [activeClass, setProfileScope, studentId, visibleScope, workspace.selectedSemesterId]);
  const activePanel = panels.find(panel => panel === searchParams.get("panel")) ?? "profile";
  const dimension = (Object.keys(FORMAL_DIMENSION_META) as DimensionEntry["key"][])
    .find(key => key === searchParams.get("dimension")) ?? "initiative";
  const returnTo = questionReturn(searchParams.get("returnTo"));
  const rosterBody = useRef<HTMLDivElement>(null);
  const classGroups = workspace.classGroups;
  useEffect(() => {
    const roster = rosterBody.current;
    const selected = roster?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!roster || !selected) return;
    const visible = roster.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.top < visible.top || row.bottom > visible.bottom) {
      roster.scrollTop += row.top - visible.top - (visible.height - row.height) / 2;
    }
  }, [studentId, visibleScope, classGroups, workspace.collapsedClasses]);


  function profilePath(id: string, panel = activePanel, key = dimension) {
    const next = new URLSearchParams(searchParams);
    if (workspace.selectedSemesterId) next.set("semesterId", workspace.selectedSemesterId);
    if (id !== studentId) {
      const nextClassId = workspace.students.find(student => student.id === id)?.classId;
      if (next.has("classId") && nextClassId) next.set("classId", nextClassId);
      else next.delete("classId");
      next.delete("class");
      next.delete("sessionCode");
      next.delete("sessionId");
    }
    if (panel === "profile") next.delete("panel");
    else next.set("panel", panel);
    if (key === "initiative") next.delete("dimension");
    else next.set("dimension", key);
    const query = next.toString();
    return `/students/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
  }

  function chooseView(panel: StudentPanel, key?: DimensionEntry["key"]) {
    if (studentId) router.replace(profilePath(studentId, panel, key), { scroll: false });
  }

  function removeStudent() {
    const deletedId = workspace.deleteTarget?.id;
    void workspace.confirmDelete().then(deleted => {
      if (deleted && params.id === deletedId) {
        const next = new URLSearchParams(searchParams);
        if (workspace.selectedSemesterId) next.set("semesterId", workspace.selectedSemesterId);
        router.replace(`/students?${next}`, { scroll: false });
      }
    });
  }

  return (
    <div className={styles.page}>
      <aside className={styles.roster} aria-label="学生名册">
        <header className={styles.rosterHeader}>
          <div className={styles.rosterTitle}><ContactRound size={19} /><h1>学生档案</h1></div>
          <div className={styles.rosterActions}>
            <button title="导入花名册" aria-label="导入花名册" onClick={workspace.openImport} disabled={!workspace.selectedSemesterId}><Upload size={15} /></button>
            <button title="添加学生" aria-label="添加学生" onClick={workspace.openCreate} disabled={!workspace.selectedSemesterId}><Plus size={17} /></button>
          </div>
        </header>
        <div className={styles.filters}>
          <SemesterContextSelector value={workspace.selectedSemesterId} onChange={workspace.setSemesterId} compact />
          <label className={styles.search}><Search size={15} /><input
            type="search" aria-label="搜索学生" placeholder="搜索姓名、学号、班级或标签"
            value={workspace.search} onChange={event => workspace.setSearch(event.target.value)}
          /></label>
          <div className={styles.filterRow}>
            <select value={workspace.rosterFilter} aria-label="学生花名册状态" onChange={event => workspace.setRosterFilter(event.target.value as typeof workspace.rosterFilter)}>
              <option value="all">全部状态</option><option value="active">在读</option><option value="inactive">非活跃</option>
            </select>
            <select value={workspace.sort} aria-label="学生排序方式" onChange={event => workspace.setSort(event.target.value as typeof workspace.sort)}>
              <option value="name">按姓名</option>
              {Object.entries(FORMAL_DIMENSION_META).map(([key, { label }]) => <optgroup key={key} label={label}>
                <option value={key + "-desc"}>{label} · 高到低</option>
                <option value={key + "-asc"}>{label} · 低到高</option>
              </optgroup>)}
            </select>
          </div>
        </div>
        <div className={styles.rosterBody} ref={rosterBody}>
          {workspace.loadError && <StatusBanner tone="danger">{workspace.loadError} <button onClick={() => void workspace.fetchStudents()}>重试</button></StatusBanner>}
          {(!workspace.hydrated || !visibleScope) && !workspace.loadError && <LoadingState label="正在加载名册…" />}
          {visibleScope && !workspace.loading && !workspace.filteredStudents.length && <p className={styles.rosterEmpty}>
            {workspace.students.length ? "没有匹配的学生" : "还没有添加学生"}
          </p>}
          {visibleScope && [...workspace.classGroups.entries()].map(([name, students]) => {
            const collapsed = workspace.collapsedClasses.has(name);
            return <section key={name} className={styles.group}>
              <button className={styles.groupToggle} onClick={() => workspace.toggleClass(name)} aria-expanded={!collapsed}>{collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}<span>{name || "未分班"}</span><small>{students.length}</small></button>
              {!collapsed && students.map(student => {
                const metric = student.profile?.dimensions.find(row => row.key === workspace.sort.split("-")[0]);
                const summary = student.semesterSummary;
                return <Link key={student.id} href={profilePath(student.id)} scroll={false} prefetch={false}
                  aria-label={`打开${student.name}的学生档案`} aria-current={studentId === student.id ? "page" : undefined}
                  onContextMenu={event=>{event.preventDefault();showActions(student)}}
                  className={styles.rosterStudent}>
                  <span className={styles.initial} aria-hidden="true">{student.name[0]}</span>
                  <span className={styles.rosterIdentity}><strong>{student.name}</strong><small>{student.studentId || "学号未填写"}{student.rosterStatus === "INACTIVE" ? " · 非活跃" : ""}</small></span>
                  <span data-testid={`student-profile-${student.id}`} className={styles.rosterNumber}>
                    {metric ? metric.status === "published" ? displayDimensionScore(metric) : DIMENSION_STATUS_LABELS[metric.status]
                      : workspace.sort !== "name" ? workspace.loading ? "…" : "读取失败"
                      : summary?.ratedSessionCount ? `${summary.ratedSessionCount} 课` : ""}
                  </span>
                </Link>;
              })}
            </section>;
          })}
        </div>
        {visibleScope && <footer className={styles.rosterFooter}>{workspace.filteredStudents.length} / {workspace.students.length} 名学生</footer>}
      </aside>

      <div className={styles.main}>
        {returnTo && <Link className={styles.returnLink} href={returnTo}><ArrowLeft size={14} /> 返回作答矩阵</Link>}
        {studentId && workspace.hydrated
          ? <StudentDetailWorkspace key={`${studentId}:${workspace.selectedSemesterId}:${workspace.rosterVersion}`}
              id={studentId} semesterId={workspace.selectedSemesterId} panel={activePanel} dimension={dimension}
              chooseView={chooseView} onEdit={workspace.openEdit} onTransfer={workspace.openTransfer}
              busyStudent={workspace.statusUpdatingId} onActions={showActions}
              onStatus={(student) => void workspace.setRosterStatus(student, student.rosterStatus === "ACTIVE" ? "inactive" : "active")}
              onDelete={student => { workspace.setDeleteError(""); workspace.setDeleteTarget(student); }}
            />
          : workspace.loadError
            ? <ErrorState message={workspace.loadError} action={<Button onClick={() => void workspace.fetchStudents()}>重试</Button>} />
            : !workspace.hydrated || workspace.loading
              ? <LoadingState label="正在加载学生档案…" />
              : <div className={styles.empty}><ContactRound size={25} /><h2>当前没有可查看的学生</h2><p>可以调整筛选，或在当前学期导入名册。</p></div>}
      </div>
      <dialog className={styles.photoDialog} ref={setActions} aria-label="学生快捷操作">
        {target && <>
          <header><h3>{target.name} · 快捷操作</h3><button onClick={()=>actions?.close()}>关闭</button></header>
          <section onClick={e=>{if(e.target instanceof Element && e.target.closest("a"))actions?.close()}}>
            <Link className={styles.textLink} href={profilePath(target.id)}>学生档案</Link>
            <Link className={styles.textLink} href={"/questions?"+actionScope}>作答矩阵</Link>
            <Link className={styles.textLink} href={"/tasks?"+actionScope}>委派任务</Link>
            <Link className={styles.textLink} href={"/teaching?view=interventions&"+actionScope}>个体干预</Link>
            <Link className={styles.textLink} href={"/clients?view=service&"+actionScope}>服务承诺</Link>
          </section>
          <p>复制给外部 Agent · 仅生成候选，需教师审核</p>
          <section>{["专项练习","重点观察","学习谈话","个体干预计划","家校沟通","元素奖励","学情分析"].map(label=>
            <button className={styles.secondary} key={label} onClick={async()=>{
              try{
                await navigator.clipboard.writeText("请根据 Student Track 的可核实证据提出"+label+"建议，仅提供候选和依据，等待教师审核，不执行或发送。范围 "+actionScope);
                setNotice("已复制"+label+"任务，未发送");
              } catch {setNotice("无法复制，请检查剪贴板权限")}
            }}>{label}</button>)}</section>
          <p role="status">{notice}</p>
        </>}
      </dialog>
      <StudentEditorDialog workspace={workspace} />
      <StudentImportDialog workspace={workspace} />
      <StudentTransferDialog workspace={workspace} />
      <ConfirmDialog
        open={Boolean(workspace.deleteTarget)}
        title="删除学生"
        description={<>{workspace.deleteError && <StatusBanner tone="danger">{workspace.deleteError}</StatusBanner>}<p>确定删除 {workspace.deleteTarget?.name}？将同时删除该学生的所有评分、事件和沟通记录。</p></>}
        confirmLabel="删除学生" danger busy={workspace.deleting} onConfirm={removeStudent}
        onClose={() => { if (!workspace.deleting) workspace.setDeleteTarget(null); }}
      />
    </div>
  );
}
