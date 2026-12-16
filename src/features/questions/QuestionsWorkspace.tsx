"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ErrorState,
  FilterBar,
  LoadingState,
  PageHeader,
  Select,
  StatusBanner,
  Tabs,
} from "@/components/ui";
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

export default function QuestionsWorkspace() {
  const semesters = useSemesters();
  const [selectedSemester, setSemesterId] = useState<string | null>(null);
  // null means no initial selection. The empty string is an explicit all-semesters filter.
  const semesterId = selectedSemester ?? semesters[0]?.id ?? "";
  const classes = useClasses(semesterId);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [keyword, setKeyword] = useState("");
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [searchError, setSearchError] = useState(false);
  const [questionOptions, setQuestionOptions] = useState<QuestionOption[]>([]);

  const [classId, setClassId] = useState("");
  const [studentId, setStudentId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [urlReady, setUrlReady] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSemesterId(params.get("semesterId"));
    setClassId(params.get("classId") || "");
    setSessionId(params.get("sessionId") || "");
    setStudentId(params.get("studentId")||"");
    setUrlReady(true);
  }, []);
  const [questionId, setQuestionId] = useState("");
  type MatrixFilter = "" | ResponseClassification | "not_assigned" | "not_collected" | "ungraded";
  const [classification, setClassification] = useState<MatrixFilter>("");
  const [versionMode, setVersionMode] = useState<QuestionVersionMode>("all");
  const [denominatorMode, setDenominatorMode] = useState<DenominatorMode>("submitted");

  const [matrix, setMatrix] = useState<QuestionResponseMatrixResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [drawerQuestionId, setDrawerQuestionId] = useState<string | null>(null);
  const [drawerResponseId, setDrawerResponseId] = useState<string | null>(null);
  const [drawerStudentId, setDrawerStudentId] = useState<string | null>(null);

  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionResult, setSelectionResult] = useState<SelectionCreatedResponse | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const [copied, setCopied] = useState(false);
  type WorkspaceTab = "question_matrix" | FixedReportKind | "saved_views";
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("question_matrix");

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

  useEffect(() => {
    setStudents([]);
    setSessions([]);
    if (!semesterId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void requestJson<StudentSummary[]>(`/api/students?semesterId=${encodeURIComponent(semesterId)}`, { signal })
      .then(rows => { if (!signal.aborted) setStudents(rows); })
      .catch(() => { if (!signal.aborted) setStudents([]); });
    void requestJson<SessionSummary[]>(`/api/sessions?semesterId=${encodeURIComponent(semesterId)}`, { signal })
      .then(rows => { if (!signal.aborted) setSessions(rows); })
      .catch(() => { if (!signal.aborted) setSessions([]); });
    return () => controller.abort();
  }, [semesterId]);

  useEffect(()=>{
    if(!urlReady)return;
    const url=new URL(window.location.href);
    for(const [key,value] of Object.entries({semesterId,classId,sessionId,studentId})){
      if(value)url.searchParams.set(key,value);
      else url.searchParams.delete(key);
    }
    url.searchParams.delete("class");
    url.searchParams.delete("sessionCode");
    if(url.href!==window.location.href){
      window.history.replaceState(window.history.state,"",url);
      window.dispatchEvent(new Event("st-scope-change"));
    }
  },[urlReady,semesterId,classId,studentId,sessionId]);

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

  const requestId = useRef(0);
  const loadMatrix = useCallback(async () => {
    const id = ++requestId.current;
    setSelectionResult(null);
    setMatrix(null);
    setSelectionError("");
    setLoading(true);
    setError("");
    try {
      const url = queryString ? `/api/questions/matrix?${queryString}` : "/api/questions/matrix";
      const data = await requestJson<QuestionResponseMatrixResult>(url);
      if (id === requestId.current) setMatrix(data);
    } catch (err) {
      if (id === requestId.current) setError(err instanceof Error ? err.message : "加载逐题作答表失败");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    if (urlReady) void loadMatrix();
  }, [loadMatrix, urlReady]);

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
          selectedStudentIds: [...new Set(matrix.rows.map((r) => r.studentId))],
          selectedQuestionIds: matrix.columns.map((c) => c.questionId),
        }),
      });
      if (id === requestId.current) setSelectionResult(created);
    } catch (err) {
      if (id === requestId.current) setSelectionError(err instanceof Error ? err.message : "生成选区引用失败");
    } finally {
      setSelectionBusy(false);
    }
  }

  async function handleCopySelection() {
    if (!selectionResult) return;
    try {
      await navigator.clipboard.writeText(selectionResult.selectionId);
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
    <div className="mx-auto w-full max-w-7xl space-y-4">
      <PageHeader
        title="题库与班级逐题作答表"
        description="无模型即可读取真实逐题数据：分离按已交与按已布置两种统计口径，点击格子下钻原题、版本标记与四层作答证据。"
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <a href="/questions/library" className="rounded-lg bg-teal-800 px-4 py-2 text-sm text-white">管理题库</a>
            <Select
              value={denominatorMode}
              onChange={(e) => setDenominatorMode(e.target.value as DenominatorMode)}
              aria-label="引用统计口径"
            >
              <option value="submitted">引用口径：按已交</option>
              <option value="assigned">引用口径：按已布置</option>
            </Select>
            <Button onClick={handleCreateSelection} disabled={selectionBusy || loading || !matrix?.rows.length || !matrix.columns.length}>
              {selectionBusy ? "生成中…" : "生成引用 (sel_)"}
            </Button>
          </div>
        )}
      />

      <Tabs
        label="固定报表视图"
        value={activeTab}
        onChange={(value) => setActiveTab(value as WorkspaceTab)}
        items={[
          { value: "question_matrix", label: "逐题作答矩阵" },
          { value: "student_longitudinal", label: "学生历次表现" },
          { value: "class_capability_comparison", label: "班级与能力对比" },
          { value: "observation_coverage", label: "课堂观察覆盖" },
          { value: "question_usage_history", label: "题目使用史" },
          { value: "saved_views", label: "收藏视图" },
        ]}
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
            <Button variant="secondary" uiSize="sm" onClick={handleCopySelection}>
              {copied ? "已复制" : "复制引用"}
            </Button>
          </div>
        </StatusBanner>
      )}
      {selectionError && <StatusBanner tone="danger">{selectionError}</StatusBanner>}

      <Card className="p-4">
        <FilterBar className="flex flex-wrap items-center gap-2">
          <Select value={semesterId} onChange={(e) => { setSemesterId(e.target.value); setClassId(""); setStudentId(""); setSessionId(""); }} aria-label="学期范围">
            <option value="">全部学期</option>
            {semesters.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>

          <Select value={classId} onChange={(e) => {setClassId(e.target.value);setSessionId("");setStudentId("");}} aria-label="按班级筛选">
            <option value="">全部班级</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name ?? c.code}</option>)}
          </Select>

          <Select value={sessionId} onChange={(e) => setSessionId(e.target.value)} aria-label="按课次筛选">
            <option value="">全部课次</option>
            {sessions.filter((session) => session.id && (!classId || session.classId === classId)).map((session) => <option key={session.id} value={session.id}>{session.displayLabel || session.code}</option>)}
          </Select>

          <Select value={studentId} onChange={(e) => setStudentId(e.target.value)} aria-label="按学生筛选">
            <option value="">全部学生</option>
            {students.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
          </Select>

          <input type="search" aria-label="搜索题库" placeholder="搜索题干、答案、解析或来源"
            className="rounded-md border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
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
      </Card>

      {activeTab === "question_matrix" ? (
        <>
          {loading && <LoadingState label="正在加载逐题作答矩阵…" />}
          {!loading && error && <ErrorState message={error} action={<Button onClick={() => void loadMatrix()}>重试</Button>} />}
          {!loading && !error && matrix && (
            <QuestionMatrixTable
              matrix={matrix}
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
  );
}
