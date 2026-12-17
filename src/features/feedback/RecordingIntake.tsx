"use client";
import { useState } from "react";
import { requestJson } from "@/lib/api-client";
import { Button } from "@/components/ui";
import styles from "./transcript-analysis-panel.module.css";
type Recording = {
  id: string;
  status: string;
  receivedSegments: number;
  totalSegments: number;
  transcriptDraftId: string | null;
  processingErrorCode: string | null;
};
const labels: Record<string, string> = {
  receiving: "接收中",
  ready: "待转写",
  processing: "处理中",
  transcribed: "已转写，可交助教整理",
  review_pending: "待审核",
  completed: "已确认",
  failed: "处理失败",
};
export function RecordingIntake({
  sessionId,
  open,
  disabled,
}: {
  sessionId: string;
  open: (id: string) => void;
  disabled: boolean;
}) {
  const [rows, set] = useState<Recording[]>([]),
    [busy, wait] = useState(false),
    [message, say] = useState("");
  async function run(id?: string, transcribeOnly = true) {
    if (
      id &&
      !transcribeOnly &&
      !confirm(
        "将本课转写和班级姓名交给已配置的模型，数据可能离开本机。继续生成待审草稿？",
      )
    )
      return;
    wait(true);
    say("");
    try {
      if (id)
        await requestJson(
          "/api/recordings/" + encodeURIComponent(id) + "/process",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              transcribeOnly,
              teacherAcknowledgedExternalProcessing: !transcribeOnly,
            }),
          },
        );
    } catch (e) {
      say(e instanceof Error ? e.message : "录音处理失败");
    }
    try {
      const list = await requestJson<Recording[]>(
        "/api/sessions/" + encodeURIComponent(sessionId) + "/recordings",
      );
      set(list);
      if (!list.length) say("本课尚未收到录音");
    } catch {
      say("录音状态读取失败，请刷新");
    } finally {
      wait(false);
    }
  }
  return (
    <section className={styles.inputCard}>
      <Button disabled={busy || disabled} onClick={() => void run()}>
        查看 / 刷新 STEP 录音
      </Button>
      <p role="status">{busy ? "处理中，请稍候…" : message}</p>
      {rows.map((r, i) => (
        <div key={r.id}>
          <p>
            录音 {i + 1} · {r.receivedSegments}/{r.totalSegments} 片 ·{" "}
            {labels[r.status] ?? r.status}{" "}
            {r.processingErrorCode === "transcript_analysis_failed" &&
              "· 分析失败，转写已保留"}
          </p>
          {["ready", "failed", "processing"].includes(r.status) && (
            <Button disabled={busy || disabled} onClick={() => void run(r.id)}>
              仅本机转写
            </Button>
          )}
          {["ready", "failed", "transcribed"].includes(r.status) && (
            <Button
              disabled={busy || disabled}
              onClick={() => void run(r.id, false)}
            >
              {r.status === "transcribed"
                ? "用内置模型整理"
                : "本机转写并用内置模型整理"}
            </Button>
          )}
          {r.transcriptDraftId && (
            <Button
              disabled={busy || disabled}
              onClick={() => open(r.transcriptDraftId!)}
            >
              查看草稿
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}
