"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { DashboardData } from "./types";
import styles from "./CommandReports.module.css";

type Session = { date: string; type: string };
type Point = { date: string; regular: number; checkpoint: number };

export function CommandReports({ data }: { data: DashboardData | null }) {
  const [trend, setTrend] = useState<{ points: Point[]; error: boolean } | null>(null);
  const semesterId = data?.semester?.id;
  useEffect(() => {
    if (!semesterId) return;
    const controller = new AbortController();
    fetch(`/api/sessions?semesterId=${encodeURIComponent(semesterId)}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("读取失败");
        return response.json() as Promise<Session[]>;
      })
      .then((sessions) => {
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const grouped = new Map<string, Point>();
        for (const session of sessions) {
          const date = session.date.slice(0, 10);
          if (date > today || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !["REGULAR", "CHECKPOINT"].includes(session.type))
            continue;
          const point = grouped.get(date) ?? { date, regular: 0, checkpoint: 0 };
          if (session.type === "REGULAR") point.regular++;
          else point.checkpoint++;
          grouped.set(date, point);
        }
        setTrend({
          points: [...grouped.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-8),
          error: false,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setTrend({ points: [], error: true });
      });
    return () => {
      controller.abort();
      setTrend(null);
    };
  }, [semesterId]);

  const points = trend?.points ?? [];
  const max = Math.max(1, ...points.flatMap((point) => [point.regular, point.checkpoint]));
  const x = (index: number) => (points.length === 1 ? 300 : 45 + (index * 510) / (points.length - 1));
  const y = (value: number) => 170 - (value / max) * 135;
  const polyline = (key: "regular" | "checkpoint") =>
    points.map((point, index) => `${x(index)},${y(point[key])}`).join(" ");
  const riskCount = (data?.warningCount ?? 0) + (data?.attentionCount ?? 0);
  const percent = data && data.totalStudents > 0 ? Math.round((riskCount / data.totalStudents) * 100) : null;
  const classes = [...(data?.classOverview ?? [])].sort((a, b) => b.studentCount - a.studentCount);
  const classMax = Math.max(1, ...classes.map((item) => item.studentCount));
  const query = semesterId ? `?semesterId=${encodeURIComponent(semesterId)}` : "";

  return (
    <div className={styles.grid}>
      <section className={`${styles.card} ${styles.trend}`}>
        <div className={styles.header}>
          <div>
            <h2>教学节点趋势</h2>
            <p>最近 8 个有记录的日期 · 截至今日的排课</p>
          </div>
          <Link href={semesterId ? `/semesters/${encodeURIComponent(semesterId)}` : "/semesters"}>查看课次 →</Link>
        </div>
        <div className={styles.legend}>
          <span>
            <i className={styles.blue} />
            正常课
          </span>
          <span>
            <i className={styles.mint} />
            检查点
          </span>
        </div>
        {points.length ? (
          <svg
            className={styles.chart}
            viewBox="0 0 600 210"
            role="img"
            aria-label={`课次趋势：${points.map((point) => `${point.date} 正常课 ${point.regular}，检查点 ${point.checkpoint}`).join("；")}`}
          >
            {[0, 1, 2, 3].map((step) => (
              <g key={step}>
                <line x1="45" x2="555" y1={35 + step * 45} y2={35 + step * 45} className={styles.gridLine} />
                <text x="35" y={39 + step * 45} textAnchor="end">
                  {Number(((max * (3 - step)) / 3).toFixed(1))}
                </text>
              </g>
            ))}
            <polyline points={polyline("regular")} className={styles.lineBlue} />
            <polyline points={polyline("checkpoint")} className={styles.lineMint} />
            {points.map((point, index) => (
              <g key={point.date}>
                <circle cx={x(index)} cy={y(point.regular)} r="3" className={styles.dotBlue} />
                <circle cx={x(index)} cy={y(point.checkpoint)} r="3" className={styles.dotMint} />
                <text x={x(index)} y="195" textAnchor="middle">
                  {point.date.slice(5)}
                </text>
              </g>
            ))}
          </svg>
        ) : (
          <div className={styles.empty}>
            {!semesterId
              ? "暂无学期数据"
              : !trend
                ? "正在读取课次…"
                : trend.error
                  ? "课次读取失败，请稍后重试"
                  : "暂无课次记录"}
          </div>
        )}
      </section>
      <section className={styles.card}>
        <div className={styles.header}>
          <div>
            <h2>需要关注的学生</h2>
            <p>警告与持续关注人数 / 有课堂记录的学生</p>
          </div>
          <Link href={`/dashboard/students${query}`}>查看学生 →</Link>
        </div>
        <div className={styles.percent}>{percent === null ? "—" : `${percent}%`}</div>
        <div className={styles.track}>
          <span style={{ width: `${percent ?? 0}%` }} />
        </div>
        <p className={styles.caption}>
          {percent === null ? "暂无可统计的学生记录" : `${riskCount} / ${data?.totalStudents} 人 · 考勤提醒单独统计`}
        </p>
      </section>
      <section className={styles.card}>
        <div className={styles.header}>
          <div>
            <h2>班级记录分布</h2>
            <p>按最近参与课次归属 · 有课堂记录的学生数</p>
          </div>
          <Link href={`/dashboard/classes${query}`}>查看班级 →</Link>
        </div>
        <div className={styles.bars}>
          {classes.length ? (
            classes.map((item) => (
              <div className={styles.row} key={item.classId}>
                <span title={item.name}>{item.name}</span>
                <div className={styles.track}>
                  <span style={{ width: `${(item.studentCount / classMax) * 100}%` }} />
                </div>
                <strong>{item.studentCount}</strong>
              </div>
            ))
          ) : (
            <div className={styles.empty}>暂无班级记录</div>
          )}
        </div>
      </section>
    </div>
  );
}
