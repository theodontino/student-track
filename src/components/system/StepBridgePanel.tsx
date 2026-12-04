"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Section, StatusBanner } from "@/components/ui";
import { requestJson } from "@/lib/api-client";

interface StepBridgeStatus {
  hostAvailable: boolean;
  receiveEnabled: boolean;
  capabilities: {
    nearbyDirect: { ios: boolean; android: boolean };
    fileImport: { android: boolean; formats: readonly string[] };
    inboundContent: { classroomFacts: boolean; audio: boolean; avatars: boolean };
    outboundContent: { avatars: boolean };
    ownership: {
      audioArchiveAndProcessing: "student-track";
      studentPhotoArchive: "student-track";
      collectionAndTransport: "step";
    };
  };
  host: null | {
    phase: "idle" | "ready" | "pairing" | "error";
    paired: boolean;
    pairingCode?: string;
    localNetwork: "unknown" | "ready" | "denied";
    errorCode?: string;
  };
  inbox: {
    pendingCount: number;
    latest: null | {
      id: string;
      revision: number;
      draftId: string | null;
      status: "received_pending_action" | "committed" | "needs_attention";
      resultCode: string | null;
      studentCount: number;
      updatedAt: string;
      session: {
        id: string;
        code: string;
        semesterId: string;
        semesterNumber: number;
        lessonNumber?: number | null;
        displayLabel?: string | null;
        classId: string | null;
        class: { code: string; name: string | null } | null;
      };
    };
  };
  media: {
    recordingsReady: number;
    recordingsReviewPending: number;
    recordingsFailed: number;
    pendingPhotos: number;
  };
}

type ControlAction =
  | { action: "start_pairing" }
  | { action: "cancel_pairing" }
  | { action: "forget_pairing" }
  | { action: "set_receive"; enabled: boolean };

export default function StepBridgePanel() {
  const [status, setStatus] = useState<StepBridgeStatus | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await requestJson<StepBridgeStatus>("/api/step-bridge/status", { cache: "no-store" }));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取 STEP 直连状态失败");
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 2_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function control(action: ControlAction) {
    setWorking(true);
    setError("");
    try {
      setStatus(await requestJson<StepBridgeStatus>("/api/step-bridge/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新 STEP 直连状态失败");
    } finally {
      setWorking(false);
    }
  }

  const host = status?.host;
  const latestInbound = status?.inbox.latest;
  const reviewHref = latestInbound?.draftId && latestInbound.session.classId
    ? `/review?semesterId=${encodeURIComponent(latestInbound.session.semesterId)}&classId=${encodeURIComponent(latestInbound.session.classId)}&sessionCode=${encodeURIComponent(latestInbound.session.code)}&draftId=${encodeURIComponent(latestInbound.draftId)}`
    : "/review";
  const stateLabel = !status?.hostAvailable
    ? "未运行"
    : host?.phase === "error"
      ? "需处理"
      : host?.phase === "pairing"
        ? "配对中"
        : host?.paired
          ? "已配对"
          : "待配对";
  const stateTone = !status?.hostAvailable || host?.phase === "error" ? "warning" : host?.paired ? "success" : "info";
  const capabilitySummary = status?.capabilities
    ? [
        status.capabilities.nearbyDirect.ios ? "iPhone 可附近直连课堂事实" : null,
        status.capabilities.inboundContent.audio ? "课次录音进入 ST 建档和处理" : null,
        status.capabilities.inboundContent.avatars && status.capabilities.outboundContent.avatars
          ? "学生照片可在 STEP 与 ST 间增量交换，主档由 ST 管理"
          : null,
        status.capabilities.fileImport.android ? "Android 通过 STEP V1/V2 文件导入" : null,
      ].filter((item): item is string => Boolean(item)).join("；")
    : "";

  return <Section
    className="local-tools-panel"
    title="STEP 直连"
    description="macOS Full 与 iPhone STEP 在附近网络中直接交换；不会经过云端，也不会后台同步。"
    actions={<Badge tone={stateTone}>{stateLabel}</Badge>}
  >
    <div className="local-tools-panel__body">
      {error && <StatusBanner tone="danger">{error}</StatusBanner>}
      {!status?.hostAvailable && <StatusBanner tone="warning">直连宿主没有运行。正式 Full 启动器会同时启动它；普通网页功能不受影响，仍可使用人工文件桥。</StatusBanner>}
      {host?.localNetwork === "denied" && <StatusBanner tone="danger">macOS 没有允许局域网访问。请在系统设置中允许 Student Track 后重试。</StatusBanner>}
      {host?.phase === "error" && <StatusBanner tone="danger">直连宿主需要处理（{host.errorCode ?? "unknown"}）。人工文件桥仍然可用。</StatusBanner>}
      {host?.phase === "pairing" && host.pairingCode && <StatusBanner tone="info">在 iPhone STEP 中输入六位码：<strong className="step-bridge-pairing-code">{host.pairingCode}</strong></StatusBanner>}
      {status?.inbox.pendingCount ? <StatusBanner tone="info">
        已收到 {status.inbox.pendingCount} 节 STEP 课堂，正在等待教师复核。
        <Link className="step-bridge-review-link" href={reviewHref}>打开最新待复核课堂</Link>
      </StatusBanner> : latestInbound?.status === "needs_attention" ? <StatusBanner tone="warning">
        最近一节 STEP 课堂需要处理（{latestInbound.resultCode ?? "unknown"}）。
      </StatusBanner> : latestInbound?.status === "committed" ? <StatusBanner tone="success">
        最近一节 STEP 课堂已确认写入：{latestInbound.session.displayLabel || `授课 #${latestInbound.session.lessonNumber ?? latestInbound.session.semesterNumber}`}。
      </StatusBanner> : null}
      {status && (status.media.recordingsReady || status.media.recordingsReviewPending || status.media.recordingsFailed || status.media.pendingPhotos) ? <StatusBanner tone={status.media.recordingsFailed ? "warning" : "info"}>
        媒体待办：{status.media.recordingsReady} 份录音待处理，{status.media.recordingsReviewPending} 份录音分析待复核，{status.media.pendingPhotos} 张学生照片待复核
        {status.media.recordingsFailed ? `，${status.media.recordingsFailed} 份录音可重试` : ""}。
      </StatusBanner> : null}
      <div className="local-tool-grid">
        <article className={`local-tool-card ${host?.paired ? "is-available" : "is-warning"}`}>
          <header><div className="local-tool-card__identity"><span aria-hidden="true">STEP</span><div><h3>设备配对</h3><p>首次输入六位码；之后使用钥匙串中的本机配对密钥。</p></div></div></header>
          <div className="dialog-form__actions">
            {!host?.paired && host?.phase !== "pairing" && <Button onClick={() => void control({ action: "start_pairing" })} disabled={!status?.hostAvailable || working}>开始配对</Button>}
            {host?.phase === "pairing" && <Button variant="secondary" onClick={() => void control({ action: "cancel_pairing" })} disabled={working}>取消配对</Button>}
            {host?.paired && <Button variant="danger" onClick={() => void control({ action: "forget_pairing" })} disabled={working}>忘记设备</Button>}
          </div>
        </article>
        <article className={`local-tool-card ${status?.receiveEnabled ? "is-available" : "is-warning"}`}>
          <header><div className="local-tool-card__identity"><span aria-hidden="true">IN</span><div><h3>接收 STEP 课堂</h3><p>只在你明确打开时接收课堂事实、课次录音和新拍照片；教学信息与学生照片都要复核后采用。</p></div></div></header>
          <Button onClick={() => void control({ action: "set_receive", enabled: !status?.receiveEnabled })} disabled={!host?.paired || working}>{status?.receiveEnabled ? "停止接收" : "开始接收"}</Button>
        </article>
      </div>
      {capabilitySummary && <StatusBanner tone="info">当前范围：{capabilitySummary}。</StatusBanner>}
      <p className="local-tools-panel__checked-at">手动花名册 JSON 和 STEP V1/V2 文本始终保留为兜底。</p>
    </div>
  </Section>;
}
