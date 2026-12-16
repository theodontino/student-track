"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTeachingContext } from "@/features/teaching-context/use-teaching-context";
import { useClassOptionsResource } from "@/features/teaching-context/use-options";
import { ApiError, requestJson } from "@/lib/api-client";
import { filterStudents, groupStudentsByClass, sortStudents, type StudentSort } from "./student-list-utils";
import type {
  StudentFormState,
  StudentImportResult,
  StudentListItem,
} from "./types";

const EMPTY_FORM: StudentFormState = {
  name: "",
  classCode: "",
  studentId: "",
  gender: "未知",
  labelNames: [],
};

export function useStudentsWorkspace() {
  const { context, hydrated, setContext } = useTeachingContext();
  const routeSemesterId = useSearchParams().get("semesterId");
  const [urlSemesterId, setUrlSemesterId] = useState<string | null>(null);
  useEffect(() => {
    if (!hydrated) return;
    function syncSemester() {
      setUrlSemesterId(new URLSearchParams(window.location.search).get("semesterId") ?? "");
    }
    // The shared classroom scope writes through history.replaceState. Those
    // writes can preserve the App Router state without updating its params.
    syncSemester();
    window.addEventListener("st-scope-change", syncSemester);
    window.addEventListener("popstate", syncSemester);
    return () => {
      window.removeEventListener("st-scope-change", syncSemester);
      window.removeEventListener("popstate", syncSemester);
    };
  }, [hydrated, routeSemesterId]);
  const selectedSemesterId = urlSemesterId ?? context.semesterId;
  const setSemesterId = useCallback((semesterId: string) => {
    setContext({ semesterId, classId: "", className: "", sessionCode: "" });
  }, [setContext]);
  const classOptions = useClassOptionsResource(selectedSemesterId);
  const semesterClasses = classOptions.items;
  const [students, setStudents] = useState<StudentListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [collapsedClasses, setCollapsedClasses] = useState<Set<string>>(new Set());
  const [showStudentDialog, setShowStudentDialog] = useState(false);
  const [editingStudent, setEditingStudent] = useState<StudentListItem | null>(null);
  const [form, setForm] = useState<StudentFormState>(EMPTY_FORM);
  const [labelInput, setLabelInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<StudentImportResult | null>(null);
  const [importAnalysis, setImportAnalysis] = useState<StudentImportResult | null>(null);
  const [importSubject, setImportSubjectState] = useState("");
  const [importTeacher, setImportTeacherState] = useState("");
  const [importSearch, setImportSearch] = useState("");
  const [selectedImportClassCodes, setSelectedImportClassCodes] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<StudentListItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [sort, setSort] = useState<StudentSort>("name");
  const [rosterFilter, setRosterFilter] = useState<"all" | "active" | "inactive">("all");
  const [statusUpdatingId, setStatusUpdatingId] = useState("");
  const [transferTarget, setTransferTarget] = useState<StudentListItem | null>(null);
  const [transferClassId, setTransferClassId] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState("");
  const [loadedSemesterId, setLoadedSemesterId] = useState<string | null>(null);
  const [rosterVersion, setRosterVersion] = useState(0);

  const includeDimensions = sort !== "name";
  const rosterRequest = useRef(0);
  const fetchStudents = useCallback(async () => {
    const sequence = ++rosterRequest.current;
    setLoading(true);
    setLoadError("");
    try {
      const query = new URLSearchParams({ semesterSummary: "true" });
      if (includeDimensions) query.set("dimensions", "true");
      if (selectedSemesterId) query.set("semesterId", selectedSemesterId);
      const data = await requestJson<StudentListItem[]>(`/api/students?${query}`);
      if (sequence !== rosterRequest.current) return null;
      setStudents(data);
      setLoadedSemesterId(selectedSemesterId);
      const resolvedSemesterId = data.find((student) => student.semesterSummary)?.semesterSummary?.semester.id;
      if (!selectedSemesterId) {
        if (resolvedSemesterId) setSemesterId(resolvedSemesterId);
        else {
          const semesters = await requestJson<Array<{ id: string }>>("/api/semesters");
          if (sequence === rosterRequest.current && semesters[0]?.id) setSemesterId(semesters[0].id);
        }
      }
      return data;
    } catch (reason) {
      if (sequence !== rosterRequest.current) return null;
      setLoadError(reason instanceof Error ? reason.message : "获取学生列表失败");
      return null;
    } finally {
      if (sequence === rosterRequest.current) setLoading(false);
    }
  }, [includeDimensions, selectedSemesterId, setSemesterId]);

  useEffect(() => {
    if (hydrated) void fetchStudents();
  }, [fetchStudents, hydrated]);

  const filteredStudents = useMemo(
    () => sortStudents(filterStudents(students.filter((student) => (
      rosterFilter === "all"
      || (rosterFilter === "active" && student.rosterStatus === "ACTIVE")
      || (rosterFilter === "inactive" && student.rosterStatus === "INACTIVE")
    )), search), sort),
    [rosterFilter, search, sort, students],
  );
  const classGroups = useMemo(
    () => groupStudentsByClass(filteredStudents),
    [filteredStudents],
  );
  // A transfer target belongs to the semester that was visible when the
  // dialog opened. Do not let a quick semester switch submit it against a
  // newly loaded class list.
  useEffect(() => {
    setTransferTarget(null);
    setTransferClassId("");
    setTransferError("");
  }, [selectedSemesterId]);

  function toggleClass(className: string) {
    setCollapsedClasses((current) => {
      const next = new Set(current);
      if (next.has(className)) next.delete(className);
      else next.add(className);
      return next;
    });
  }

  function openCreate() {
    setEditingStudent(null);
    setForm(EMPTY_FORM);
    setLabelInput("");
    setFormError("");
    setShowStudentDialog(true);
  }

  function openEdit(student: StudentListItem) {
    setEditingStudent(student);
    setForm({
      name: student.name,
      classCode: student.classCode || student.class,
      studentId: student.studentId,
      gender: student.gender,
      labelNames: student.labels.map((label) => label.name),
    });
    setLabelInput("");
    setFormError("");
    setShowStudentDialog(true);
  }

  function closeStudentDialog() {
    if (!submitting) setShowStudentDialog(false);
  }

  function addLabel(label = labelInput) {
    const normalized = label.trim();
    if (normalized && !form.labelNames.includes(normalized)) {
      setForm((current) => ({ ...current, labelNames: [...current.labelNames, normalized] }));
    }
    setLabelInput("");
  }

  function removeLabel(label: string) {
    setForm((current) => ({
      ...current,
      labelNames: current.labelNames.filter((item) => item !== label),
    }));
  }

  async function submitStudent() {
    if (!selectedSemesterId) {
      setFormError("请先选择学期");
      return;
    }
    setSubmitting(true);
    setFormError("");
    try {
      const url = editingStudent ? `/api/students/${editingStudent.id}` : "/api/students";
      const payload = editingStudent
        ? { name: form.name, studentId: form.studentId, gender: form.gender, labelNames: form.labelNames, semesterId: selectedSemesterId }
        : { ...form, semesterId: selectedSemesterId };
      await requestJson<StudentListItem>(url, {
        method: editingStudent ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setShowStudentDialog(false);
      setRosterVersion(version => version + 1);
      await fetchStudents();
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : "保存学生失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await requestJson<{ success: true }>(`/api/students/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setRosterVersion(version => version + 1);
      await fetchStudents();
      return true;
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : "删除学生失败");
      return false;
    } finally {
      setDeleting(false);
    }
  }

  async function setRosterStatus(student: StudentListItem, status: "active" | "inactive") {
    setStatusUpdatingId(student.id);
    setLoadError("");
    try {
      await requestJson(`/api/students/${student.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, semesterId: selectedSemesterId }),
      });
      setRosterVersion(version => version + 1);
      await fetchStudents();
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : "更新学生状态失败");
    } finally {
      setStatusUpdatingId("");
    }
  }

  function openTransfer(student: StudentListItem) {
    setTransferTarget(student);
    setTransferClassId("");
    setTransferError("");
  }

  function closeTransfer() {
    if (transferring) return;
    setTransferTarget(null);
    setTransferClassId("");
    setTransferError("");
  }

  async function submitTransfer() {
    if (!transferTarget) return;
    if (!selectedSemesterId) {
      setTransferError("请先选择学期");
      return;
    }
    if (!transferClassId) {
      setTransferError("请选择目标班级");
      return;
    }
    if (transferClassId === transferTarget.classId) {
      setTransferError("目标班级与当前班级相同");
      return;
    }
    setTransferring(true);
    setTransferError("");
    try {
      await requestJson(`/api/students/${transferTarget.id}/enrollment`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ semesterId: selectedSemesterId, classId: transferClassId }),
      });
      setTransferTarget(null);
      setTransferClassId("");
      setRosterVersion(version => version + 1);
      await fetchStudents();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        const refreshed = await fetchStudents();
        const current = refreshed?.find((student) => student.id === transferTarget.id) ?? null;
        setTransferTarget(current ?? transferTarget);
        setTransferClassId("");
        setTransferError(refreshed === null
          ? `${reason.message}。名单刷新失败，弹窗已保留；请稍后重试或取消。`
          : current
            ? `${reason.message}。名单已刷新，请按当前班级重新选择目标班级。`
            : `${reason.message}。名单已刷新，但该学生已不在当前名单；请取消后重新选择。`);
      } else {
        setTransferError(reason instanceof Error ? reason.message : "转班失败");
      }
    } finally {
      setTransferring(false);
    }
  }

  function openImport() {
    setImportFile(null);
    setImportResult(null);
    setImportAnalysis(null);
    setImportSubjectState("");
    setImportTeacherState("");
    setImportSearch("");
    setSelectedImportClassCodes(new Set());
    setShowImportDialog(true);
  }

  function closeImport() {
    if (importing) return;
    setShowImportDialog(false);
    setImportFile(null);
    setImportResult(null);
    setImportAnalysis(null);
  }

  const availableImportTeachers = useMemo(() => [...new Set((importAnalysis?.classes ?? [])
    .filter((item) => !importSubject || item.subject === importSubject)
    .map((item) => item.teacher))], [importAnalysis?.classes, importSubject]);

  const visibleImportClasses = useMemo(() => {
    const query = importSearch.trim().toLowerCase();
    return (importAnalysis?.classes ?? []).filter((item) => (
      (!importSubject || item.subject === importSubject)
      && (!importTeacher || item.teacher === importTeacher)
      && (!query || item.searchText.includes(query))
    ));
  }, [importAnalysis?.classes, importSearch, importSubject, importTeacher]);

  function restoreImportAnalysis() {
    setImportResult(importAnalysis);
  }

  function setImportSubject(value: string) {
    setImportSubjectState(value);
    setImportTeacherState("");
    restoreImportAnalysis();
  }

  function setImportTeacher(value: string) {
    setImportTeacherState(value);
    restoreImportAnalysis();
  }

  function toggleImportClass(classCode: string) {
    setSelectedImportClassCodes((current) => {
      const next = new Set(current);
      if (next.has(classCode)) next.delete(classCode);
      else next.add(classCode);
      return next;
    });
    restoreImportAnalysis();
  }

  async function selectImportFile(file: File | null) {
    setImportFile(file);
    setImportResult(null);
    setImportAnalysis(null);
    setImportSubjectState("");
    setImportTeacherState("");
    setImportSearch("");
    setSelectedImportClassCodes(new Set());
    if (!file || !selectedSemesterId) return;
    setImporting(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("semesterId", selectedSemesterId);
      formData.append("mode", "analyze");
      const analysis = await requestJson<StudentImportResult>("/api/students/import", { method: "POST", body: formData });
      setImportAnalysis(analysis);
      setImportResult(analysis);
      const classes = analysis.classes ?? [];
      const subjects = analysis.subjects ?? [];
      if (subjects.length === 1) setImportSubjectState(subjects[0]!);
      const teachers = [...new Set(classes.map((item) => item.teacher))];
      if (teachers.length === 1) setImportTeacherState(teachers[0]!);
      setSelectedImportClassCodes(new Set(analysis.defaultSelectedClassCodes ?? []));
    } catch (reason) {
      setImportResult({ error: reason instanceof Error ? reason.message : "分析花名册失败" });
    } finally {
      setImporting(false);
    }
  }

  async function importStudents() {
    if (!importFile || !selectedSemesterId) {
      setImportResult({ error: "请先选择学期和文件" });
      return;
    }
    setImporting(true);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append("file", importFile);
      formData.append("semesterId", selectedSemesterId);
      formData.append("selectedClassCodes", JSON.stringify([...selectedImportClassCodes]));
      if (importResult?.mode === "preview" && importResult.fingerprint) {
        formData.append("mode", "confirm");
        formData.append("previewFingerprint", importResult.fingerprint);
        if (importResult.previewStateFingerprint) formData.append("previewStateFingerprint", importResult.previewStateFingerprint);
        if (importResult.previewRowsFingerprint) formData.append("previewRowsFingerprint", importResult.previewRowsFingerprint);
        if (importResult.selectionKey) formData.append("previewSelectionKey", importResult.selectionKey);
        if (importResult.semesterId) formData.append("previewSemesterId", importResult.semesterId);
      } else formData.append("mode", "preview");
      const result = await requestJson<StudentImportResult>("/api/students/import", {
        method: "POST",
        body: formData,
      });
      setImportResult(result);
      if (result.mode === "committed") setImportFile(null);
      if (result.mode === "committed") {
        setRosterVersion(version => version + 1);
        await fetchStudents();
      }
    } catch (reason) {
      const details = reason instanceof ApiError && reason.details && typeof reason.details === "object"
        ? reason.details as StudentImportResult
        : null;
      setImportResult({
        ...(details ?? {}),
        error: reason instanceof Error ? reason.message : "导入失败",
      });
    } finally {
      setImporting(false);
    }
  }

  return {
    addLabel,
    classGroups,
    closeImport,
    closeStudentDialog,
    collapsedClasses,
    confirmDelete,
    deleteError,
    deleteTarget,
    deleting,
    editingStudent,
    fetchStudents,
    filteredStudents,
    form,
    formError,
    hydrated,
    importFile,
    importAnalysis,
    importSearch,
    importSubject,
    importTeacher,
    importResult,
    importing,
    importStudents,
    availableImportTeachers,
    visibleImportClasses,
    labelInput,
    loadError,
    loading,
    loadedSemesterId,
    rosterVersion,
    openCreate,
    openEdit,
    openImport,
    removeLabel,
    rosterFilter,
    search,
    setRosterFilter,
    setRosterStatus,
    sort,
    statusUpdatingId,
    semesterClasses,
    classOptions,
    openTransfer,
    closeTransfer,
    submitTransfer,
    transferTarget,
    transferClassId,
    setTransferClassId,
    transferError,
    transferring,
    setSort,
    selectedSemesterId,
    setDeleteError,
    setDeleteTarget,
    setForm,
    setImportFile,
    setImportResult,
    selectImportFile,
    selectedImportClassCodes,
    setImportSearch,
    setImportSubject,
    setImportTeacher,
    toggleImportClass,
    setLabelInput,
    setSearch,
    setSemesterId,
    showImportDialog,
    showStudentDialog,
    students,
    submitStudent,
    submitting,
    toggleClass,
  };
}
