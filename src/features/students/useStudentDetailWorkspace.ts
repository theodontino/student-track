"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import type { StudentDetail, StudentDetailPanel } from "./types";

const PAGE_SIZE = 20;

export function useStudentDetailWorkspace(id: string, selectedSemesterId: string) {
  const [student, setStudent] = useState<StudentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [recordsError, setRecordsError] = useState("");
  const [eventOffset, setEventOffset] = useState(0);
  const [commOffset, setCommOffset] = useState(0);
  const [eventHasMore, setEventHasMore] = useState(false);
  const [commHasMore, setCommHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState<"events" | "comms" | null>(null);
  const [activePanel, setActivePanel] = useState<StudentDetailPanel | null>(null);

  const detailQuery = useCallback((extra: Record<string, string>) => {
    const query = new URLSearchParams({ semesterSummary: "true", ...extra });
    if (selectedSemesterId) query.set("semesterId", selectedSemesterId);
    return query.toString();
  }, [selectedSemesterId]);

  const detailRequest = useRef(0);
  const fetchStudent = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++detailRequest.current;
    setLoading(true);
    setLoadError("");
    try {
      const data = await requestJson<StudentDetail>(`/api/students/${id}?${detailQuery({
        research: "true",
        eventLimit: String(PAGE_SIZE),
        eventOffset: "0",
        commLimit: String(PAGE_SIZE),
        commOffset: "0",
      })}`, { signal });
      if (signal?.aborted || sequence !== detailRequest.current) return;
      setStudent(data);
      setEventHasMore(data._pagination?.eventHasMore ?? false);
      setCommHasMore(data._pagination?.commHasMore ?? false);
      setEventOffset(0);
      setCommOffset(0);
      setRecordsError("");
    } catch (reason) {
      if (signal?.aborted || sequence !== detailRequest.current) return;
      setLoadError(reason instanceof Error ? reason.message : "获取学生详情失败");
    } finally {
      if (!signal?.aborted && sequence === detailRequest.current) setLoading(false);
    }
  }, [detailQuery, id]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchStudent(controller.signal);
    return () => controller.abort();
  }, [fetchStudent]);

  async function loadMoreEvents() {
    const nextOffset = eventOffset + PAGE_SIZE;
    setLoadingMore("events");
    setRecordsError("");
    try {
      const data = await requestJson<StudentDetail>(`/api/students/${id}?${detailQuery({
        eventLimit: String(PAGE_SIZE),
        eventOffset: String(nextOffset),
        commLimit: "0",
        commOffset: "0",
      })}`);
      setStudent((current) => current ? { ...current, events: [...current.events, ...data.events] } : current);
      setEventHasMore(data._pagination?.eventHasMore ?? false);
      setEventOffset(nextOffset);
    } catch (reason) {
      setRecordsError(reason instanceof Error ? reason.message : "加载事件失败");
    } finally {
      setLoadingMore(null);
    }
  }

  async function loadMoreCommunications() {
    const nextOffset = commOffset + PAGE_SIZE;
    setLoadingMore("comms");
    setRecordsError("");
    try {
      const data = await requestJson<StudentDetail>(`/api/students/${id}?${detailQuery({
        eventLimit: "0",
        eventOffset: "0",
        commLimit: String(PAGE_SIZE),
        commOffset: String(nextOffset),
      })}`);
      setStudent((current) => current ? { ...current, communications: [...current.communications, ...data.communications] } : current);
      setCommHasMore(data._pagination?.commHasMore ?? false);
      setCommOffset(nextOffset);
    } catch (reason) {
      setRecordsError(reason instanceof Error ? reason.message : "加载沟通记录失败");
    } finally {
      setLoadingMore(null);
    }
  }

  return {
    student,
    loading,
    loadError,
    recordsError,
    fetchStudent,
    activePanel,
    setActivePanel,
    eventHasMore,
    commHasMore,
    loadingMore,
    loadMoreEvents,
    loadMoreCommunications,
  };
}
