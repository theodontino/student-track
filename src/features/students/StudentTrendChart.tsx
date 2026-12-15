"use client";

import { useState } from "react";
import { Select } from "@/components/ui";
import { metricDescriptors, metricEnabled, type MetricDimension } from "@/lib/session-semantics";
import type { StudentSessionInfo } from "./types";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface StudentTrendMetric {
  id: string;
  date: string;
  scoreA: number | null;
  scoreB: number | null;
  scoreC: number | null;
  scoreD: number | null;
  rawScore?: number | null;
  maxScore?: number | null;
  session?: StudentSessionInfo;
}

interface TrendPoint {
  date: string;
  sessionLabel: string;
  sessionType: "REGULAR" | "CHECKPOINT";
  session?: StudentSessionInfo;
  isCheckpoint: boolean;
  rawScore?: number | null;
  maxScore?: number | null;
  "学习&测验": number | null;
  "精神&纪律": number | null;
  "课后任务": number | null;
  "考勤": number | null;
  "检查点A": number | null;
}

function formatTrendScore(value: number | null, session: StudentSessionInfo | undefined, dimension: MetricDimension) {
  if (!metricEnabled(session, dimension)) return "N/A";
  return value === null ? "未录入" : value;
}

export function StudentTrendChart({
  metrics,
  compact = false,
  title = "本学期课次趋势",
}: {
  metrics: StudentTrendMetric[];
  compact?: boolean;
  title?: string;
}) {
  const [trendDays, setTrendDays] = useState(compact ? 0 : 30);
  const validTimes = metrics.map((metric) => new Date(metric.date).getTime()).filter(Number.isFinite);
  const trendEnd = validTimes.length ? Math.max(...validTimes) : Date.now();
  const trendData: TrendPoint[] = [...metrics]
    .filter((metric) => {
      if (trendDays === 0) return true;
      const timestamp = new Date(metric.date).getTime();
      return !Number.isFinite(timestamp) || (trendEnd - timestamp) / 86400000 <= trendDays;
    })
    .reverse()
    .map((metric) => {
      const isCheckpoint = metric.session?.type === "CHECKPOINT";
      return {
        date: metric.date.slice(5),
        sessionLabel: metric.session?.displayLabel?.trim() || (metric.session?.lessonNumber !== null && metric.session?.lessonNumber !== undefined ? `授课 #${metric.session.lessonNumber}` : metric.session?.code ?? metric.date),
        sessionType: isCheckpoint ? "CHECKPOINT" : "REGULAR",
        session: metric.session,
        isCheckpoint,
        rawScore: metric.rawScore,
        maxScore: metric.maxScore,
        // Checkpoint evidence is deliberately kept out of the ordinary
        // classroom lines. It is rendered as a separate, unconnected A dot.
        "学习&测验": isCheckpoint ? null : metric.scoreA,
        "精神&纪律": isCheckpoint ? null : metric.scoreB,
        "课后任务": isCheckpoint ? null : metric.scoreC,
        "考勤": isCheckpoint ? null : metric.scoreD,
        "检查点A": isCheckpoint ? metric.scoreA : null,
      };
    });

  return (
    <section className={`student-chart-card${compact ? " is-compact" : ""}`}>
      <header>
        <div><h2>{title}</h2><p>{compact ? "与学生明细使用同一评价趋势窗格。" : "时间范围以本学期最新一条评价为终点。"}</p></div>
        {!compact && <Select aria-label="趋势时间范围" value={trendDays} onChange={(event) => setTrendDays(Number(event.target.value))} className="student-trend-range">
          <option value={7}>近 7 天</option>
          <option value={30}>近 30 天</option>
          <option value={90}>近 90 天</option>
          <option value={0}>全部</option>
        </Select>}
      </header>
      {trendData.length > 0 ? (
        <ResponsiveContainer width="100%" height={compact ? 190 : 280}>
          <LineChart data={trendData} accessibilityLayer>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
            <XAxis dataKey="date" fontSize={11} padding={{ left: 10, right: 10 }} />
            <YAxis domain={[0, 5]} tickCount={6} fontSize={11} padding={{ top: 8, bottom: 8 }} />
            <Tooltip
              labelFormatter={(label, payload) => {
                const point = payload[0]?.payload as TrendPoint | undefined;
                return point ? `${point.date} · ${point.sessionLabel} · ${point.sessionType === "CHECKPOINT" ? "检查点证据" : "普通课"}` : label;
              }}
              formatter={(value, name, item) => {
                const point = item.payload as TrendPoint;
                const dataKey = String(item.dataKey ?? name);
                const isCheckpointPoint = dataKey === "检查点A";
                const dimension = isCheckpointPoint || dataKey === "学习&测验"
                  ? "A"
                  : dataKey === "精神&纪律" ? "B" : dataKey === "课后任务" ? "C" : "D";
                const descriptor = metricDescriptors(point.session)[dimension];
                const label = isCheckpointPoint ? `检查点 · ${descriptor}` : descriptor;
                const score = isCheckpointPoint ? point["检查点A"] : value as number | null;
                const raw = isCheckpointPoint && point.rawScore != null && point.maxScore != null ? ` · 原始 ${point.rawScore} / ${point.maxScore}` : "";
                return [`${formatTrendScore(score, point.session, dimension)}${raw}`, label];
              }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line type="monotone" connectNulls={false} dataKey="学习&测验" name="普通课 · 学习&测验" stroke="var(--chart-a)" strokeWidth={2} dot={{ r: 3 }} />
            <Line type="monotone" connectNulls={false} dataKey="精神&纪律" name="普通课 · 精神&纪律" stroke="var(--chart-b)" strokeWidth={2} dot={{ r: 3 }} />
            <Line type="monotone" connectNulls={false} dataKey="课后任务" name="普通课 · 课后任务" stroke="var(--chart-c)" strokeWidth={2} dot={{ r: 3 }} />
            <Line type="monotone" connectNulls={false} dataKey="考勤" name="普通课 · 考勤" stroke="var(--chart-d)" strokeWidth={2} dot={{ r: 3 }} strokeDasharray="5 5" />
            <Line dataKey="检查点A" isAnimationActive={false} name="检查点 · A" stroke="var(--chart-a)" strokeWidth={0} connectNulls={false} dot={{ r: 5, className: "student-checkpoint-dot", fill: "var(--chart-a)" }} activeDot={{ r: 6 }} legendType="circle" />
          </LineChart>
        </ResponsiveContainer>
      ) : <div className="student-chart-empty">本学期暂无课次评价</div>}
    </section>
  );
}
