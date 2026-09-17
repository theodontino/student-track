"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import type { AiWorkflowController } from "@/features/ai-workflow";
import type { DraftRecordView, DraftStructuredResult, ScoreDimension, TeacherIntervention } from "@/lib/types";
import { useSessionWorkspace } from "@/lib/use-session-workspace";
import { useTeachingContext } from "@/features/teaching-context/use-teaching-context";
import { isReviewWorkspaceState, type ReviewFilterStatus, type ReviewWorkspaceState } from "./workspace-state";

export function useReviewWorkspace(workflow: AiWorkflowController, initialDraftId?: string) {
  const workflowRef = useRef(workflow);
  useEffect(() => { workflowRef.current = workflow; }, [workflow]);
  const { context, hydrated: contextHydrated } = useTeachingContext();
  const { semesterId } = context;
  const [drafts, setDrafts] = useState<DraftRecordView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionMessage, setActionMessage] = useState<{ tone: "success" | "warning" | "danger"; text: string } | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<ReviewFilterStatus>("pending");
  const [filterClass, setFilterClass] = useState("");
  const [classes, setClasses] = useState<Array<{ id: string; label: string }>>([]);
  const [edits, setEdits] = useState<Record<string, DraftStructuredResult>>({});
  const [focusedDraftId, setFocusedDraftId] = useState(initialDraftId ?? "");
  const openedFocusedDraftRef = useRef("");
  const workspaceValue = useMemo<ReviewWorkspaceState>(() => ({ edits, expandedId, filterStatus, filterClass }), [edits, expandedId, filterClass, filterStatus]);
  useSessionWorkspace({
    key: "entry-review",
    value: workspaceValue,
    validate: isReviewWorkspaceState,
    restore: (saved) => {
      if (!saved) return;
      setEdits(saved.edits);
      if (initialDraftId) return;
      setExpandedId(saved.expandedId);
      setFilterStatus(saved.filterStatus);
      setFilterClass(saved.filterClass);
    },
  });

  const fetchDrafts = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const params = new URLSearchParams({ status: filterStatus });
      if (focusedDraftId) params.set("draftId", focusedDraftId);
      if (semesterId) params.set("semesterId", semesterId);
      if (filterClass) params.set("classId", filterClass);
      const nextDrafts = await requestJson<DraftRecordView[]>(`/api/review?${params}`);
      setDrafts(nextDrafts);
      if (focusedDraftId && openedFocusedDraftRef.current !== focusedDraftId) {
        openedFocusedDraftRef.current = focusedDraftId;
        const focused = nextDrafts.find((draft) => draft.id === focusedDraftId);
        if (!focused) {
          setActionMessage({ tone: "warning", text: "这份 STEP 草案已经处理、被新版替代，或不在当前教学范围内。已保留复核中心入口。" });
        } else {
          setEdits((current) => current[focused.id]
            ? current
            : { ...current, [focused.id]: structuredClone(focused.parsedResult) });
          setExpandedId(focused.id);
          workflowRef.current.start("复核 STEP 课堂草案", "已按共享课次定位到待复核课堂。");
          workflowRef.current.transition("reviewing", "请核对学生评分、考勤和关键事件。");
        }
      }
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : "获取草稿列表失败");
    } finally {
      setLoading(false);
    }
  }, [filterClass, filterStatus, focusedDraftId, semesterId]);

  useEffect(() => {
    if (!contextHydrated) return;
    if (!semesterId) {
      setClasses([]);
      return;
    }
    requestJson<Array<{ id: string; name: string | null; code: string }>>(`/api/semesters/${encodeURIComponent(semesterId)}/classes`)
      .then((items) => {
        const next = items.map((item) => ({ id: item.id, label: item.name ?? item.code }));
        setClasses(next);
        setFilterClass((current) => current && !next.some((item) => item.id === current) ? "" : current);
      })
      .catch(() => setClasses([]));
  }, [contextHydrated, semesterId]);

  useEffect(() => {
    if (!contextHydrated) return;
    void fetchDrafts();
  }, [contextHydrated, fetchDrafts]);

  function toggleDraft(draft: DraftRecordView) {
    if (expandedId === draft.id) {
      setExpandedId(null);
      return;
    }
    setEdits((current) => current[draft.id] ? current : { ...current, [draft.id]: structuredClone(draft.parsedResult) });
    setExpandedId(draft.id);
    workflow.start("复核课堂草案", "正在准备结构化草案…");
    workflow.transition("reviewing", "请核对学生评分、考勤和关键事件。");
  }

  function updateStudent(draftId: string, studentIndex: number, update: (student: DraftStructuredResult["students"][number]) => DraftStructuredResult["students"][number]) {
    setEdits((current) => {
      const draft = current[draftId];
      if (!draft?.students[studentIndex]) return current;
      const students = [...draft.students];
      students[studentIndex] = update(students[studentIndex]);
      return { ...current, [draftId]: { ...draft, students } };
    });
  }

  function updateScore(draftId: string, studentIndex: number, dimension: ScoreDimension, value: number | null) {
    updateStudent(draftId, studentIndex, (student) => ({ ...student, scores: { ...student.scores, [dimension]: value } }));
  }

  function updateAttendance(draftId: string, studentIndex: number, present: boolean) {
    updateStudent(draftId, studentIndex, (student) => ({ ...student, present }));
  }

  function removeEvent(draftId: string, studentIndex: number, eventIndex: number) {
    updateStudent(draftId, studentIndex, (student) => ({ ...student, events: student.events.filter((_, index) => index !== eventIndex) }));
  }

  function updateTeacherInterventions(draftId: string, studentIndex: number, interventions: TeacherIntervention[]) {
    updateStudent(draftId, studentIndex, (student) => ({ ...student, teacherInterventions: interventions }));
  }

  async function handleAction(draftId: string, action: "confirm" | "reject") {
    setProcessingId(draftId);
    setActionMessage(null);
    workflow.start(action === "confirm" ? "确认课堂草案" : "放弃课堂草案", "正在检查草案状态…");
    if (action === "confirm") workflow.transition("saving", "正在写入学生评价、考勤和事件…");
    try {
      const data = await requestJson<{ warnings?: string[] }>("/api/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftId, action, ...(semesterId ? { semesterId } : {}), ...(action === "confirm" && edits[draftId] ? { edits: edits[draftId] } : {}) }),
      });
      setActionMessage(data.warnings?.length
        ? { tone: "warning", text: data.warnings.join("；") }
        : { tone: "success", text: action === "confirm" ? "草案已确认写入。" : "草案已放弃。" });
      if (action === "confirm") workflow.transition("completed", "课堂草案已确认并写入正式档案。");
      else workflow.cancel("课堂草案已放弃，未写入正式档案。");
      setExpandedId(null);
      setEdits((current) => { const next = { ...current }; delete next[draftId]; return next; });
      if (focusedDraftId === draftId) setFocusedDraftId("");
      else await fetchDrafts();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "操作失败";
      setActionMessage({ tone: "danger", text: message });
      workflow.fail(message, action === "confirm" ? "saving" : "reviewing");
    } finally {
      setProcessingId(null);
    }
  }

  return {
    drafts,
    loading,
    loadError,
    actionMessage,
    processingId,
    expandedId,
    filterStatus,
    setFilterStatus: (value: ReviewFilterStatus) => { setFocusedDraftId(""); setFilterStatus(value); },
    filterClass,
    setFilterClass: (value: string) => { setFocusedDraftId(""); setFilterClass(value); },
    classes,
    edits,
    fetchDrafts,
    toggleDraft,
    updateScore,
    updateAttendance,
    removeEvent,
    updateTeacherInterventions,
    handleAction,
  };
}
