"use client";

import { WorkContext } from "@/features/feedback/WorkContext";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";

/* ─── Types ─── */

type UsbStatus = {
  adbAvailable: boolean;
  connected: boolean;
  devices: Array<{ serial: string; model: string }>;
  outboxDates: string[];
};

type LatestTransfer = {
  id: string;
  direction: string;
  channel: string;
  transferId: string;
  revision: number;
  status: string;
  resultCode: string | null;
  studentCount: number;
  draftId: string | null;
  draftStatus: string | null;
  createdAt: string;
  committedAt: string | null;
};

type Recording = {
  id: string;
  status: string;
  totalSegments: number;
  receivedSegments: number;
  totalBytes: number;
  durationMs: number;
  transcriptDraftId: string | null;
};

type InboxSession = {
  sessionId: string;
  sessionCode: string;
  date: string;
  lessonNumber: number | null;
  displayLabel: string | null;
  classCode: string | null;
  className: string | null;
  semesterName: string;
  channels: string[];
  latestTransfer: LatestTransfer | null;
  recording: Recording | null;
  elementEncounterCount: number;
  updatedAt: string;
};

type PullResult = {
  sessionsIngested: number;
  audioSegments: number;
  elementEncounters: number;
};

type RecordingSegment = {
  id: string;
  segmentIndex: number;
  startedOffsetMs: number;
  durationMs: number;
  sizeBytes: number;
  sha256: string;
};

type BundleRecording = {
  id: string;
  status: string;
  totalSegments: number;
  receivedSegments: number;
  totalBytes: number;
  segments: RecordingSegment[];
};

type ElementEncounter = {
  id: string;
  elementNumber: number;
  elementSymbol: string;
  studentNumber: string | null;
  studentName: string | null;
  knowledgePointName: string | null;
  audioOffsetMs: number | null;
  endedAudioOffsetMs: number | null;
};

type SessionBundle = {
  id: string;
  code: string;
  recordings: BundleRecording[];
  stepElementEncounters: ElementEncounter[];
};

type DetailEntry =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; bundle: SessionBundle };

type PushResult = {
  fileName: string;
  deviceModel: string;
};

/* ─── Helpers ─── */

const channelLabel: Record<string, string> = {
  android_usb: "Android USB",
  ios_nearby: "iOS 直连",
  manual_file: "文件导入",
};

const channelColor: Record<string, string> = {
  android_usb: "bg-emerald-100 text-emerald-800",
  ios_nearby: "bg-sky-100 text-sky-800",
  manual_file: "bg-violet-100 text-violet-800",
};

const transferStatusMap: Record<string, { label: string; cls: string }> = {
  committed: { label: "已入库", cls: "bg-teal-100 text-teal-800" },
  received_pending_action: { label: "待复核", cls: "bg-amber-100 text-amber-800" },
  needs_attention: { label: "需关注", cls: "bg-rose-100 text-rose-800" },
  sent: { label: "已下发预设", cls: "bg-slate-100 text-slate-700" },
};

const recordingStatusMap: Record<string, { label: string; cls: string }> = {
  complete: { label: "完成", cls: "bg-teal-100 text-teal-800" },
  in_progress: { label: "传输中", cls: "bg-amber-100 text-amber-800" },
  partial: { label: "部分", cls: "bg-slate-100 text-slate-700" },
  failed: { label: "失败", cls: "bg-rose-100 text-rose-800" },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatEncounterSpan(startMs: number | null, endMs: number | null): string {
  if (startMs == null) return "未标注时间轴";
  if (endMs == null) return `${formatClock(startMs)} 起`;
  const durationSeconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  return `${formatClock(startMs)} ~ ${formatClock(endMs)} · ${durationSeconds}秒`;
}

/* ─── Inline SVGs ─── */

function UsbIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v20M8 6l4-4 4 4" />
      <circle cx="7" cy="14" r="2" />
      <path d="M7 14H4v-2l-2 2 2 2v-2" />
      <rect x="16" y="10" width="4" height="4" rx="0.5" />
      <path d="M18 10V8" />
    </svg>
  );
}

function RefreshIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 2v6h-6" />
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M3 22v-6h6" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
    </svg>
  );
}

function DownloadIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3v12M8 11l4 4 4-4" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

function EmptyIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <rect x="8" y="16" width="48" height="36" rx="4" />
      <path d="M8 26h48" />
      <circle cx="32" cy="40" r="6" strokeDasharray="3 3" />
      <path d="M32 37v6M29 40h6" />
    </svg>
  );
}

/* ─── Sub-components ─── */

function StatusPill({ label, value, badgeCls }: { label: string; value: string; badgeCls?: string }) {
  return (
    <div className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-sm">
      <span className="text-slate-500 font-medium shrink-0">{label}</span>
      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${badgeCls ?? "bg-slate-100 text-slate-700"}`}>
        {value}
      </span>
    </div>
  );
}

function SpinnerIcon({ className }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className ?? ""}`} viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4z" />
    </svg>
  );
}

function SessionDetailPanel({ detail }: { detail: DetailEntry | undefined }) {
  if (!detail || detail.status === "loading") {
    return (
      <div className="flex items-center gap-2 py-3 text-sm text-slate-500">
        <SpinnerIcon className="h-4 w-4 text-teal-600" />
        加载详情中…
      </div>
    );
  }
  if (detail.status === "error") {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
        读取详情失败：{detail.message}
      </div>
    );
  }

  const { bundle } = detail;
  const encounters = bundle.stepElementEncounters;
  const segments = bundle.recordings[0]?.segments ?? [];

  return (
    <div className="space-y-4 py-1">
      {/* 元素卡辅导时间轴 */}
      <div>
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          元素卡辅导时间轴
          <span className="ml-1.5 font-normal normal-case text-slate-400">{encounters.length} 条</span>
        </h4>
        {encounters.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-3 text-sm text-slate-400">
            本课次暂无元素卡辅导记录
          </p>
        ) : (
          <ul className="space-y-1.5">
            {encounters.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
              >
                <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
                  #{e.elementNumber} {e.elementSymbol}
                </span>
                <span className="font-medium text-slate-700">{e.studentName || e.studentNumber || "未匹配学生"}</span>
                {e.knowledgePointName && (
                  <span className="text-xs text-slate-500">知识点 · {e.knowledgePointName}</span>
                )}
                <span className="ml-auto font-mono text-xs text-slate-500">
                  {formatEncounterSpan(e.audioOffsetMs, e.endedAudioOffsetMs)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 分段录音清单 */}
      <div>
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          分段录音清单
          {segments.length > 0 && (
            <span className="ml-1.5 font-normal normal-case text-slate-400">{segments.length} 段</span>
          )}
        </h4>
        {segments.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-3 text-sm text-slate-400">
            本课次暂无分段录音
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {segments.map((seg) => (
              <span
                key={seg.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600"
                title={seg.sha256}
              >
                <span className="font-semibold text-slate-700">第 {seg.segmentIndex} 段</span>
                <span className="font-mono">{formatClock(seg.startedOffsetMs)}</span>
                <span className="text-slate-400">+{formatClock(seg.durationMs)}</span>
                <span>{formatBytes(seg.sizeBytes)}</span>
                <span className="font-mono text-slate-400">{seg.sha256.slice(0, 8)}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SessionCard({
  session,
  expanded,
  onToggleExpand,
  detail,
  usbConnected,
  pushing,
  onPushPreset,
}: {
  session: InboxSession;
  expanded: boolean;
  onToggleExpand: () => void;
  detail: DetailEntry | undefined;
  usbConnected: boolean;
  pushing: boolean;
  onPushPreset: () => void;
}) {
  const ts = session.latestTransfer;
  const rec = session.recording;

  const tsInfo = ts ? transferStatusMap[ts.status] ?? { label: ts.status, cls: "bg-slate-100 text-slate-700" } : null;
  const recInfo = rec ? recordingStatusMap[rec.status] ?? { label: rec.status, cls: "bg-slate-100 text-slate-700" } : null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm hover:shadow-md transition-shadow">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-semibold text-slate-800">{session.date}</span>
            {session.lessonNumber != null && (
              <span className="text-sm font-medium text-teal-700">第 {session.lessonNumber} 课</span>
            )}
            {session.displayLabel && (
              <span className="text-sm text-slate-500">· {session.displayLabel}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            {session.classCode && <span className="font-mono text-xs bg-slate-100 rounded px-1.5 py-0.5">{session.classCode}</span>}
            {session.className && <span>{session.className}</span>}
            <span className="text-slate-400">·</span>
            <span>{session.semesterName}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {session.channels.map((ch) => (
            <span
              key={ch}
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${channelColor[ch] ?? "bg-slate-100 text-slate-700"}`}
            >
              {channelLabel[ch] ?? ch}
            </span>
          ))}
        </div>
      </div>

      {/* Status pills */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 px-5 py-3">
        {/* 课堂数据 */}
        <StatusPill
          label="课堂数据"
          value={ts ? `${tsInfo!.label} · ${ts.studentCount} 人` : "未接收"}
          badgeCls={tsInfo?.cls}
        />
        {/* 课次录音 */}
        <StatusPill
          label="课次录音"
          value={
            rec
              ? `${rec.receivedSegments}/${rec.totalSegments} 段 · ${Math.round(rec.durationMs / 60000)} 分钟`
              : "无录音"
          }
          badgeCls={recInfo?.cls}
        />
        {/* 元素卡 */}
        <StatusPill
          label="元素卡"
          value={`${session.elementEncounterCount} 条记录`}
          badgeCls={session.elementEncounterCount > 0 ? "bg-teal-50 text-teal-700" : "bg-slate-100 text-slate-500"}
        />
      </div>

      {/* Extra recording detail */}
      {rec && rec.totalBytes > 0 && (
        <div className="px-5 pb-2 text-xs text-slate-400">
          录音体积 {formatBytes(rec.totalBytes)}
          {rec.transcriptDraftId && <span className="ml-2">· 转写草稿已生成</span>}
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap gap-2 border-t border-slate-100 px-5 py-3">
        {ts?.draftId && (
          <Link
            href={`/review?draftId=${ts.draftId}`}
            className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-teal-800 transition-colors"
          >
            进入复核入库
          </Link>
        )}
        <Link
          href={`/quick-score?session=${session.sessionCode}`}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
        >
          查看课次评分
        </Link>
        <Link
          href={`/entry?session=${session.sessionCode}`}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
        >
          查看转写与录入
        </Link>
        <button
          onClick={onPushPreset}
          disabled={!usbConnected || pushing}
          title={usbConnected ? "将本课次预置推送到已连接的 Android STEP 设备" : "未检测到已连接的 Android 设备"}
          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-sm font-medium text-emerald-700 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
        >
          {pushing ? (
            <>
              <SpinnerIcon className="h-3.5 w-3.5" />
              推送中…
            </>
          ) : (
            "推送预设到手机"
          )}
        </button>
        <button
          onClick={onToggleExpand}
          className="ml-auto inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700 transition-colors"
        >
          {expanded ? "收起详情" : "展开详情"}
          <svg
            className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>

      {/* Expandable detail panel */}
      {expanded && (
        <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-4">
          <SessionDetailPanel detail={detail} />
        </div>
      )}
    </div>
  );
}

/* ─── Main Page ─── */

export default function StepInboxPage() {
  const [usbStatus, setUsbStatus] = useState<UsbStatus | null>(null);
  const [sessions, setSessions] = useState<InboxSession[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [pullResult, setPullResult] = useState<PullResult | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [details, setDetails] = useState<Record<string, DetailEntry>>({});
  const [pushingId, setPushingId] = useState<string | null>(null);
  const [pushResult, setPushResult] = useState<PushResult | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  const fetchInbox = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const res = await fetch("/api/step-bridge/inbox");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setUsbStatus(data.usbStatus ?? null);
      setSessions(data.sessions ?? []);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : "获取数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInbox();
  }, [fetchInbox]);

  const loadDetail = useCallback(async (sessionId: string) => {
    setDetails((prev) => {
      const current = prev[sessionId];
      if (current && (current.status === "loading" || current.status === "ready")) return prev;
      return { ...prev, [sessionId]: { status: "loading" } };
    });
    try {
      const res = await fetch(`/api/step-bridge/inbox/${encodeURIComponent(sessionId)}`);
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? body?.message ?? `HTTP ${res.status}`);
      setDetails((prev) => ({ ...prev, [sessionId]: { status: "ready", bundle: body.bundle as SessionBundle } }));
    } catch (err) {
      setDetails((prev) => ({
        ...prev,
        [sessionId]: { status: "error", message: err instanceof Error ? err.message : "读取详情失败" },
      }));
    }
  }, []);

  const toggleExpand = useCallback(
    (sessionId: string) => {
      const willExpand = !expandedIds[sessionId];
      setExpandedIds((prev) => ({ ...prev, [sessionId]: willExpand }));
      if (willExpand) void loadDetail(sessionId);
    },
    [expandedIds, loadDetail],
  );

  const handlePushPreset = async (sessionId: string) => {
    setPushingId(sessionId);
    setPushResult(null);
    setPushError(null);
    try {
      const res = await fetch("/api/step-bridge/usb/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? body?.message ?? `HTTP ${res.status}`);
      setPushResult({ fileName: body.fileName, deviceModel: body.device?.model ?? "手机" });
      await fetchInbox();
    } catch (err) {
      setPushError(err instanceof Error ? err.message : "推送失败");
    } finally {
      setPushingId(null);
    }
  };

  const handlePull = async () => {
    setPulling(true);
    setPullResult(null);
    setPullError(null);
    try {
      const res = await fetch("/api/step-bridge/usb/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: selectedDate || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? data?.message ?? `HTTP ${res.status}`);
      const pulledSessions: Array<{ audioSegmentsIngested?: number; encountersIngested?: number }> = data?.sessions ?? [];
      const result: PullResult = {
        sessionsIngested: data?.sessionCount ?? pulledSessions.length,
        audioSegments: pulledSessions.reduce((acc, s) => acc + (s.audioSegmentsIngested ?? 0), 0),
        elementEncounters: pulledSessions.reduce((acc, s) => acc + (s.encountersIngested ?? 0), 0),
      };
      setPullResult(result);
      setExpandedIds({});
      setDetails({});
      await fetchInbox();
    } catch (err) {
      setPullError(err instanceof Error ? err.message : "拉取失败");
    } finally {
      setPulling(false);
    }
  };

  const connected = usbStatus?.connected ?? false;

  return (
    <div className="step-inbox st-workspace-tool">
    <WorkContext mode="inbox" scopeOverride={{}}/>
      {/* Page header */}
      <header className="border-b border-slate-200 bg-white">
        <div className="py-3">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            STEP 课次接收台
          </h1>
          <p className="mt-1 text-sm text-slate-500 leading-relaxed">
            按课次聚合 iOS 附近直连与 Android USB 回传的课堂数据、分段录音与元素卡记录
          </p>
        </div>
      </header>

      <main className="space-y-3">
        {/* ─── USB Status Card ─── */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            {/* Left: status */}
            <div className="flex items-center gap-3">
              <UsbIcon className={`h-6 w-6 ${connected ? "text-teal-700" : "text-slate-400"}`} />
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-block h-2.5 w-2.5 rounded-full ${
                      connected ? "bg-emerald-500" : usbStatus?.adbAvailable ? "bg-amber-400" : "bg-slate-300"
                    }`}
                  />
                  <span className="text-sm font-semibold text-slate-800">
                    {connected ? "USB 已连接" : usbStatus?.adbAvailable ? "ADB 就绪 · 未检测到设备" : "ADB 不可用"}
                  </span>
                </div>
                {usbStatus && usbStatus.devices.length > 0 && (
                  <p className="mt-0.5 text-xs text-slate-500">
                    {usbStatus.devices.map((d) => `${d.model} (${d.serial})`).join("、")}
                  </p>
                )}
              </div>
            </div>

            {/* Right: actions */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Date selector */}
              {usbStatus && usbStatus.outboxDates.length > 0 && (
                <select
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                >
                  <option value="">全部日期</option>
                  {usbStatus.outboxDates.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              )}

              {/* Refresh */}
              <button
                onClick={fetchInbox}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                <RefreshIcon className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                刷新状态
              </button>

              {/* Pull */}
              <button
                onClick={handlePull}
                disabled={pulling}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 transition-colors"
              >
                <DownloadIcon className="h-4 w-4" />
                {pulling ? "拉取中…" : "一键拉取并入库"}
              </button>
            </div>
          </div>

          {/* Pull result banner */}
          {pullResult && (
            <div className="mx-5 mb-4 rounded-lg bg-teal-50 border border-teal-200 px-4 py-3 text-sm text-teal-800">
              <span className="font-semibold">拉取完成：</span>
              入库 {pullResult.sessionsIngested} 个课次 · 音频 {pullResult.audioSegments} 段 · 元素卡 {pullResult.elementEncounters} 条
            </div>
          )}
          {pullError && (
            <div className="mx-5 mb-4 rounded-lg bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800">
              <span className="font-semibold">拉取失败：</span>
              {pullError}
            </div>
          )}

          {/* Push preset result banners */}
          {pushResult && (
            <div className="mx-5 mb-4 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800">
              <span className="font-semibold">推送成功：</span>
              已推送 {pushResult.fileName} 到 {pushResult.deviceModel}
            </div>
          )}
          {pushError && (
            <div className="mx-5 mb-4 rounded-lg bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800">
              <span className="font-semibold">推送失败：</span>
              {pushError}
            </div>
          )}
        </section>

        {/* ─── Fetch error ─── */}
        {fetchError && (
          <div className="rounded-lg bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800">
            加载失败：{fetchError}
          </div>
        )}

        {/* ─── Loading skeleton ─── */}
        {loading && sessions.length === 0 && (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-40 animate-pulse rounded-xl bg-slate-200" />
            ))}
          </div>
        )}

        {/* ─── Session list ─── */}
        {!loading && sessions.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-lg font-semibold text-slate-800">
              已接收课次
              <span className="ml-2 text-sm font-normal text-slate-400">共 {sessions.length} 条</span>
            </h2>
            <div className="space-y-4">
              {sessions.map((s) => (
                <SessionCard
                  key={s.sessionId}
                  session={s}
                  expanded={expandedIds[s.sessionId] ?? false}
                  onToggleExpand={() => toggleExpand(s.sessionId)}
                  detail={details[s.sessionId]}
                  usbConnected={connected}
                  pushing={pushingId === s.sessionId}
                  onPushPreset={() => void handlePushPreset(s.sessionId)}
                />
              ))}
            </div>
          </section>
        )}

        {/* ─── Empty state ─── */}
        {!loading && sessions.length === 0 && !fetchError && (
          <section className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white py-16 px-6 text-center">
            <EmptyIcon className="h-16 w-16 text-slate-300 mb-4" />
            <h3 className="text-lg font-semibold text-slate-700">暂无课次数据</h3>
            <p className="mt-2 max-w-md text-sm text-slate-500 leading-relaxed">
              请通过以下方式将课堂数据回传至接收台：
            </p>
            <ul className="mt-4 space-y-2 text-sm text-slate-600 text-left">
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 rounded-full bg-sky-500 shrink-0" />
                <span><strong>iOS 附近直连</strong> — 在 iPad 端打开 STEP 应用，确保同一网络后点击「发送课次」</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                <span><strong>Android USB 回传</strong> — 通过 USB 连接 Android 设备，点击上方「一键拉取并入库」按钮</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 rounded-full bg-violet-500 shrink-0" />
                <span><strong>文件导入</strong> — 将 JSON 数据文件拖放至导入入口</span>
              </li>
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
