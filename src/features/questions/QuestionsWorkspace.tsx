"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  ErrorState,
  FilterBar,
  LoadingState,
  Select,
  StatusBanner,
  Tabs,
} from "@/components/ui";
import { ClipboardPlus } from "lucide-react";
import { MatrixClassificationSchema } from "@/lib/contracts/question-bank";
import QuestionAreaHeader from "./QuestionAreaHeader";
import styles from "./QuestionArea.module.css";
import { requestJson } from "@/lib/api-client";
import type { FixedReportKind } from "@/lib/contracts/fixed-reports";
import type { SessionSummary, StudentSummary } from "@/features/teaching-context/types";
import { useClasses, useSemesters } from "@/features/teaching-context/use-options";
import { Beta2FixedReportsPanel } from "./Beta2FixedReportsPanel";
import { QuestionEvidenceDrawer } from "./QuestionEvidenceDrawer";
import { QuestionMatrixTable } from "./QuestionMatrixTable";
import {
  CLASSIFICATION_META,
  type DenominatorMode,
  type QuestionResponseMatrixResult,
  type QuestionVersionMode,
  type ResponseClassification,
} from "./types";

interface QuestionOption {
  questionId: string;
  currentVersion: { stemText: string } | null;
  appearances: Array<{ materialTitle: string; questionNo: string }>;
}

interface SelectionCreatedResponse {
  selectionId: string;
  denominatorMode: DenominatorMode;
  dataFingerprint: string;
  selectedStudentIds: string[];
  selectedQuestionIds: string[];
}

type WorkspaceTab = "question_matrix" | FixedReportKind | "saved_views";
type MatrixFilter = "" | ResponseClassification | "not_assigned" | "not_collected" | "ungraded";
const tabs = [
  { value: "question_matrix", label: "逐题作答矩阵" },
  { value: "student_longitudinal", label: "学生历次表现" },
  { value: "class_capability_comparison", label: "班级与能力对比" },
  { value: "observation_coverage", label: "课堂观察覆盖" },
  { value: "question_usage_history", label: "题目使用史" },
  { value: "saved_views", label: "收藏视图" },
] as const;

export default function QuestionsWorkspace({ initialQuery }: { initialQuery: string }) {
  const [params] = useState(() => new URLSearchParams(initialQuery));
  const semesters = useSemesters();
  const [selectedSemester, setSemesterId] = useState<string | null>(() => params.get("semesterId"));
  const [classId, setClassId] = useState(() => params.get("classId") ?? "");
  const [studentId, setStudentId] = useState(() => params.get("studentId") ?? "");
  const [sessionId, setSessionId] = useState(() => params.get("sessionId") ?? "");
  const [sessions, setSessions] = useState<Array<SessionSummary & { semesterId: string }>>([]);
  const focusedSession = sessions.find((session) => session.id === sessionId);
  // A link to a historical session or student must never default into a different semester.
  const semesterId = selectedSemester ?? focusedSession?.semesterId ?? (sessionId || studentId || classId ? "" : semesters[0]?.id ?? "");
  const classes = useClasses(semesterId);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [keyword, setKeyword] = useState(() => params.get("q") ?? "");
  const [offset, setOffset] = useState(() => {
    const value = Number(params.get("offset"));
    return Number.isSafeInteger(value) && value > 0 && value % 200 === 0 ? value : 0;
  });
  const [total, setTotal] = useState(0);
  const [searchError, setSearchError] = useState(false);
  const [questionOptions, setQuestionOptions] = useState<QuestionOption[]>([]);

  const [questionId, setQuestionId] = useState(() => params.get("questionId") ?? "");
  const [classification, setClassification] = useState<MatrixFilter>(() => MatrixClassificationSchema.safeParse(params.get("classification")).data ?? "");
  const [versionMode, setVersionMode] = useState<QuestionVersionMode>(() => params.get("questionVersionMode") === "latest" ? "latest" : "all");
  const [denominatorMode, setDenominatorMode] = useState<DenominatorMode>(() => params.get("denominator") === "assigned" ? "assigned" : "submitted");

  const [matrixResponse, setMatrixResponse] = useState<{ query: string; matrix?: QuestionResponseMatrixResult; error?: string }>();

  const [drawerQuestionId, setDrawerQuestionId] = useState<string | null>(() => params.get("responseId") ? params.get("questionId") : null);
  const [drawerResponseId, setDrawerResponseId] = useState<string | null>(() => params.get("responseId"));
  const [drawerStudentId, setDrawerStudentId] = useState<string | null>(() => params.get("studentId"));

  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionResult, setSelectionResult] = useState<SelectionCreatedResponse | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const [copied, setCopied] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionScope, setSelectionScope] = useState<{ query: string; studentIds: string[]; questionIds: string[] }>();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => tabs.find((tab) => tab.value === params.get("tab"))?.value ?? "question_matrix");

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ limit: "200", offset: String(offset), searchText: keyword.trim() });
      void requestJson<{ items: QuestionOption[]; total: number }>(`/api/questions?${query}`)
        .then((res) => { if (active) { setQuestionOptions(res.items ?? []); setTotal(res.total); setSearchError(false); } })
        .catch(() => { if (active) setSearchError(true); });
    }, keyword ? 250 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [keyword, offset]);

  // Read unscoped session options when only a session ID was supplied. Once found,
  // its own semester determines both the visible scope and the student links.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = semesterId ? `?semesterId=${encodeURIComponent(semesterId)}` : "";
    if (semesterId) {
      void requestJson<StudentSummary[]>(`/api/students${query}`, { signal })
        .then((rows) => { if (!signal.aborted) setStudents(rows); })
        .catch(() => { if (!signal.aborted) setStudents([]); });
    } else setStudents([]);
    void requestJson<Array<SessionSummary & { semesterId: string }>>(`/api/sessions${query}`, { signal })
      .then((rows) => { if (!signal.aborted) setSessions(rows); })
      .catch(() => { if (!signal.aborted) setSessions([]); });
    return () => controller.abort();
  }, [semesterId]);

  const navigationQuery = useMemo(() => {
    const next = new URLSearchParams();
    if (semesterId || selectedSemester !== null) next.set("semesterId", semesterId);
    for (const [key, value] of Object.entries({ classId, sessionId, studentId, questionId, classification, q: keyword })) {
      if (value) next.set(key, value);
    }
    if (offset) next.set("offset", String(offset));
    if (versionMode !== "all") next.set("questionVersionMode", versionMode);
    if (denominatorMode !== "submitted") next.set("denominator", denominatorMode);
    if (activeTab !== "question_matrix") next.set("tab", activeTab);
    return next.toString();
  }, [activeTab, classId, classification, denominatorMode, keyword, offset, questionId, selectedSemester, semesterId, sessionId, studentId, versionMode]);
  const matrixHref = `/questions${navigationQuery ? `?${navigationQuery}` : ""}`;
  const libraryHref = `/questions/library${navigationQuery ? `?${new URLSearchParams({ matrix: navigationQuery })}` : ""}`;

  useEffect(() => {
    const url = new URL(matrixHref, window.location.origin);
    if (drawerResponseId && drawerQuestionId && drawerQuestionId === questionId) url.searchParams.set("responseId", drawerResponseId);
    if (url.href !== window.location.href) {
      window.history.replaceState(null, "", url);
      window.dispatchEvent(new Event("st-scope-change"));
    }
  }, [drawerQuestionId, drawerResponseId, matrixHref, questionId]);

  const queryString = useMemo(() => {
    const sp = new URLSearchParams();
    if (semesterId) sp.set("semesterId", semesterId);
    if (classId) sp.set("classIds", classId);
    if (sessionId) sp.set("sessionIds", sessionId);
    if (studentId) sp.set("studentIds", studentId);
    if (questionId) sp.set("questionIds", questionId);
    if (classification) sp.set("classifications", classification);
    if (versionMode !== "all") sp.set("questionVersionMode", versionMode);
    return sp.toString();
  }, [semesterId, classId, sessionId, studentId, questionId, classification, versionMode]);

  const matrix = matrixResponse?.query === queryString ? matrixResponse.matrix : undefined;
  const selectedStudentIds = selectionScope?.query === queryString ? selectionScope.studentIds : [];
  const selectedQuestionIds = selectionScope?.query === queryString ? selectionScope.questionIds : [];
  function toggleSelection(key: "studentIds" | "questionIds", id: string) {
    const current = { studentIds: selectedStudentIds, questionIds: selectedQuestionIds };
    setSelectionScope({ query: queryString, ...current, [key]: current[key].includes(id) ? current[key].filter((item) => item !== id) : [...current[key], id] });
    setSelectionResult(null);
    setSelectionError("");
  }
  const error = matrixResponse?.query === queryString ? matrixResponse.error : undefined;
  const loading = !matrix && !error;
  const requestId = useRef(0);
  const loadMatrix = useCallback(async () => {
    const id = ++requestId.current;
    setSelectionResult(null);
    setSelectionScope(undefined);
    setMatrixResponse(undefined);
    setSelectionError("");
    try {
      const url = queryString ? `/api/questions/matrix?${queryString}` : "/api/questions/matrix";
      const data = await requestJson<QuestionResponseMatrixResult>(url);
      if (id === requestId.current) setMatrixResponse({ query: queryString, matrix: data });
    } catch (err) {
      if (id === requestId.current) setMatrixResponse({ query: queryString, error: err instanceof Error ? err.message : "加载逐题作答表失败" });
    }
  }, [queryString]);

  useEffect(() => {
    void loadMatrix();
    return () => { requestId.current += 1; };
  }, [loadMatrix]);

  async function handleCreateSelection() {
    if (!matrix) return;
    const id = requestId.current;
    setSelectionBusy(true);
    setSelectionError("");
    setCopied(false);
    try {
      const created = await requestJson<SelectionCreatedResponse>("/api/questions/selections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportKind: "question_response_matrix",
          denominatorMode,
          filters: {
            semesterId: semesterId || undefined,
            classIds: classId ? [classId] : [],
            sessionIds: sessionId ? [sessionId] : [],
            studentIds: studentId ? [studentId] : [],
            questionIds: questionId ? [questionId] : [],
            classifications: classification ? [classification] : [],
            questionVersionMode: versionMode,
          },
          selectedStudentIds: selecting && selectedStudentIds.length ? selectedStudentIds : [...new Set(matrix.rows.map((r) => r.studentId))],
          selectedQuestionIds: selecting && selectedQuestionIds.length ? selectedQuestionIds : matrix.columns.map((c) => c.questionId),
        }),
      });
      if (id === requestId.current) setSelectionResult(created);
    } catch (err) {
      if (id === requestId.current) setSelectionError(err instanceof Error ? err.message : "生成选区引用失败");
    } finally {
      setSelectionBusy(false);
    }
  }

  async function handleCopySelection(asTask = false) {
    if (!selectionResult) return;
    try {
      await navigator.clipboard.writeText(asTask
        ? "请读取 ST 选区 " + selectionResult.selectionId + "，核对授权、口径与版本，仅分析所选学生和题目。区分知识缺口与提示依赖，给出有证据的下一讲候选练习。不修改正式记录。"
        : selectionResult.selectionId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setSelectionError("剪贴板写入失败，请手动复制上方引用编号");
    }
  }

  function resetFilters() {
    setSessionId("");
    setClassId("");
    setStudentId("");
    setQuestionId("");
    setOffset(0);
    setKeyword("");
    setSearchError(false);
    setClassification("");
    setVersionMode("all");
    setSelectionResult(null);
  }

  return (
    <div className={styles.area} data-view="matrix">
      <QuestionAreaHeader view="matrix" matrixHref={matrixHref} libraryHref={libraryHref} actions={
          <div className={styles.buttonRow}>
            <Select
              value={denominatorMode}
              disabled={selectionBusy}
              onChange={(e) => { setDenominatorMode(e.target.value as DenominatorMode); setSelectionResult(null); }}
              aria-label="引用统计口径"
            >
              <option value="submitted">引用口径：按已交</option>
              <option value="assigned">引用口径：按已布置</option>
            </Select>
            <button type="button" className={styles.primary} onClick={handleCreateSelection} disabled={activeTab !== "question_matrix" || selectionBusy || loading || !matrix?.rows.length || !matrix.columns.length}>
              <ClipboardPlus size={15} aria-hidden="true" />{selectionBusy ? "生成中…" : "生成选区引用"}
            </button>
          </div>
        }
      />
      <div className={styles.matrixStack}>
      <Tabs
        label="固定报表视图"
        value={activeTab}
        onChange={(value) => setActiveTab(value as WorkspaceTab)}
        items={tabs.map((tab) => ({ ...tab }))}
      />

      {selectionResult && (
        <StatusBanner tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>已生成受控选区引用：</span>
              <code className="rounded bg-[var(--color-surface)] px-2 py-0.5 font-mono font-semibold text-[var(--color-brand-700)]">
                {selectionResult.selectionId}
              </code>
              <Badge tone="neutral">
                {selectionResult.selectedStudentIds.length} 人 × {selectionResult.selectedQuestionIds.length} 题
              </Badge>
              <span className="text-xs text-[var(--color-muted)]">
                可直接复制并贴给外部 Agent（如 Claude / Codex / OpenClaw）结合当前筛选条件与口径继续讨论。
              </span>
            </div>
            <Button variant="secondary" uiSize="sm" onClick={()=>handleCopySelection()}>
              复制引用
            </Button>
            <Button uiSize="sm" onClick={()=>handleCopySelection(true)}>复制分析任务</Button>
            {copied && <span role="status">已复制</span>}
            <a href={"/teaching?"+new URLSearchParams({view:"prep",selectionId:selectionResult.selectionId,...(semesterId?{semesterId}:{}),...(classId?{classId}:{})})}>用于备课 ↗</a>
          </div>
        </StatusBanner>
      )}
      {selectionError && <StatusBanner tone="danger">{selectionError}</StatusBanner>}

      <div className={styles.matrixPanel}>
        <FilterBar className="flex flex-wrap items-center gap-2">
          <Select value={semesterId} onChange={(e) => { setSemesterId(e.target.value); setClassId(""); setStudentId(""); setSessionId(""); }} aria-label="学期范围">
            <option value="">全部学期</option>
            {semesterId && !semesters.some((item) => item.id === semesterId) && <option value={semesterId}>已指定学期</option>}
            {semesters.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>

          <Select value={classId} onChange={(e) => {setClassId(e.target.value);setSessionId("");setStudentId("");}} aria-label="按班级筛选">
            <option value="">全部班级</option>
            {classId && !classes.some((item) => item.id === classId) && <option value={classId}>已指定班级</option>}
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name ?? c.code}</option>)}
          </Select>

          <Select value={sessionId} onChange={(e) => setSessionId(e.target.value)} aria-label="按课次筛选">
            <option value="">全部课次</option>
            {sessionId && !sessions.some((session) => session.id === sessionId) && <option value={sessionId}>已指定课次</option>}
            {sessions.filter((session) => session.id && (!classId || session.classId === classId || session.id === sessionId)).map((session) => <option key={session.id} value={session.id}>{session.displayLabel || session.code}</option>)}
          </Select>

          <Select value={studentId} onChange={(e) => setStudentId(e.target.value)} aria-label="按学生筛选">
            <option value="">全部学生</option>
            {studentId && !students.some((item) => item.id === studentId) && <option value={studentId}>已指定学生</option>}
            {students.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </Select>

          <input type="search" aria-label="搜索题库" placeholder="搜索题干、答案、解析或来源"
            className={styles.field}
            value={keyword} onChange={(event) => {
              setOffset(0);
              setTotal(0);
              setKeyword(event.target.value);
              setQuestionOptions([]);
              setSearchError(false);
              setQuestionId("");
            }} />
          {searchError && <span role="alert">题目加载失败，请重新搜索</span>}
          <Select value={questionId} onChange={(e) => setQuestionId(e.target.value)} aria-label="按题目筛选">
            <option value="">{keyword.trim() ? `选择匹配题目（共 ${total} 条）` : "全部题目"}</option>
            {questionId && !questionOptions.some((item) => item.questionId === questionId) && <option value={questionId}>已指定题目</option>}
            {questionOptions.map((q) => {
              const app = q.appearances[0];
              const label = app ? `第 ${app.questionNo} 题 · ${app.materialTitle}` : (q.currentVersion?.stemText?.slice(0, 24) ?? q.questionId);
              return <option key={q.questionId} value={q.questionId}>{label}{app ? ` · ${q.currentVersion?.stemText.slice(0, 28) ?? ""}` : ""}</option>;
            })}
          </Select>

          {total > 200 && (
            <div className="flex items-center gap-1 text-xs">
              <Button variant="ghost" uiSize="sm" disabled={!offset} onClick={() => {
                setQuestionId(""); setQuestionOptions([]); setOffset(offset - 200);
              }}>上一页</Button>
              {offset / 200 + 1} / {Math.ceil(total / 200)}
              <Button variant="ghost" uiSize="sm" disabled={offset + 200 >= total} onClick={() => {
                setQuestionId(""); setQuestionOptions([]); setOffset(offset + 200);
              }}>下一页</Button>
            </div>
          )}
          <Button variant="ghost" uiSize="sm" disabled={!questionId} onClick={() => {
            setDrawerResponseId(null);
            setDrawerStudentId(null);
            setDrawerQuestionId(questionId);
          }}>查看题目</Button>
          <Select
            value={classification}
            onChange={(e) => setClassification(e.target.value as MatrixFilter)}
            aria-label="按作答状态筛选"
          >
            <option value="">全部作答状态</option>
            <option value="not_assigned">未布置</option>
            <option value="not_collected">未采集</option>
            <option value="ungraded">未评分</option>
            {(Object.keys(CLASSIFICATION_META) as ResponseClassification[]).map((key) => (
              <option key={key} value={key}>{CLASSIFICATION_META[key].label}</option>
            ))}
          </Select>

          <Select value={versionMode} onChange={(e) => setVersionMode(e.target.value as QuestionVersionMode)} aria-label="版本口径">
            <option value="all">版本：全部作答版本</option>
            <option value="latest">版本：仅最新题面作答</option>
          </Select>

          <Button variant="ghost" uiSize="sm" onClick={resetFilters}>重置筛选</Button>
          <Button variant="secondary" uiSize="sm" onClick={() => void loadMatrix()}>刷新</Button>
        </FilterBar>
      </div>

      {activeTab === "question_matrix" ? (
        <>
          {loading && <LoadingState label="正在加载逐题作答矩阵…" />}
          {!loading && error && <ErrorState message={error} action={<Button onClick={() => void loadMatrix()}>重试</Button>} />}
          {!loading && !error && matrix && (
            <QuestionMatrixTable
              matrix={matrix}
              selecting={selecting}
              selectionBusy={selectionBusy}
              selectedStudentIds={selectedStudentIds}
              selectedQuestionIds={selectedQuestionIds}
              onToggleSelecting={() => {
                setSelecting((active) => !active);
                setSelectionScope(undefined);
                setSelectionResult(null);
                setSelectionError("");
              }}
              onToggleStudent={(id) => toggleSelection("studentIds", id)}
              onToggleQuestion={(id) => toggleSelection("questionIds", id)}
              studentHref={(row) => {
                const studentQuery = new URLSearchParams({ returnTo: matrixHref });
                const rowSemester = sessions.find((session) => session.id === row.sessionId)?.semesterId ?? semesterId;
                if (rowSemester) studentQuery.set("semesterId", rowSemester);
                return `/students/${encodeURIComponent(row.studentId)}?${studentQuery}`;
              }}
              onSelectCell={(qId, sId, responseId) => {
                setDrawerResponseId(responseId ?? null);
                setDrawerQuestionId(qId);
                setDrawerStudentId(sId);
              }}
            />
          )}

          <QuestionEvidenceDrawer
            questionId={drawerQuestionId}
            focusedResponseId={drawerResponseId}
            focusedStudentId={drawerStudentId}
            sessions={sessions}
            activeSelectionRef={selectionResult?.selectionId ?? null}
            onClose={() => {
              setDrawerQuestionId(null);
              setDrawerStudentId(null);
            }}
          />
        </>
      ) : (
        <Beta2FixedReportsPanel
          mode={activeTab}
          semesterId={semesterId}
          classId={classId}
          studentId={studentId}
          questionId={questionId}
          denominatorMode={denominatorMode}
        />
      )}
      </div>
    </div>
  );
}
