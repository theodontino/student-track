"use client";
import Link from "next/link";
import { useState } from "react";
import type { DashboardReports } from "@/services/b4-ui/dashboard-reports";
import styles from "./CommandReports.module.css";

const colors = ["#62baff", "#4ed2b0", "#deb577", "#af9ad8", "#83c9d4"];
export function LiveBoard({ data, semesterId }: { data: DashboardReports; semesterId: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [cycle, setCycle] = useState("");
  const [chosen, setChosen] = useState<string[]>(data.series.slice(0, 2).map((s) => s[0].classId));
  const current = data.renewal.find((c) => c.id === cycle) ?? data.renewal[0];
  const visible = data.series.filter((s) => chosen.includes(s[0].classId));
  const ticks = Math.max(1, ...visible.map((s) => s.length));
  const params = new URLSearchParams({ semesterId });
  const url = "/b4-workspace?" + params;
  const x = (i: number) => (ticks === 1 ? 412 : 54 + (i * 716) / (ticks - 1));
  const y = (p: { correct: number; submitted: number }) => 190 - (166 * p.correct) / p.submitted;
  return (
    <div className={styles.grid} data-grid-fixed="2x2">
      <section className={styles.card + " " + styles.trend}>
        <div className={styles.header}>
          <h2>班级独立作答趋势</h2>
          <Link href={"/questions?" + params}>最近八讲 · 独立正确 / 已交　2×1 ↗</Link>
        </div>
        {data.series.length ? (
          <>
            <div
              className={styles.plot}
              onMouseLeave={() => setHover(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setHover(
                  Math.max(0, Math.min(ticks - 1, Math.round(((e.clientX - rect.left) / rect.width) * (ticks - 1)))),
                );
              }}
            >
              {[0, 25, 50, 75, 100].map((n) => (
                <div key={n} className={styles.tick} style={{ bottom: n + "%" }}>
                  <span>{n}%</span>
                </div>
              ))}
              <svg
                viewBox="54 24 716 166"
                preserveAspectRatio="none"
                role="img"
                aria-label="各班最近八次有提交的课次，按距最近一次的顺序对齐"
              >
                <defs>
                  <linearGradient id="lesson-fill" x1="0" x2="0" y1="0" y2="1">
                    <stop stopColor="#51b9ff" stopOpacity=".2" />
                    <stop offset="1" stopColor="#51b9ff" stopOpacity=".015" />
                  </linearGradient>
                </defs>
                {visible.slice(0, 1).map((points) => (
                  <polygon
                    key="area"
                    fill="url(#lesson-fill)"
                    points={
                      x(ticks - points.length) +
                      ",190 " +
                      points.map((p, i) => x(ticks - points.length + i) + "," + y(p)).join(" ") +
                      " " +
                      x(ticks - 1) +
                      ",190"
                    }
                  />
                ))}
                {visible.map((points, line) => (
                  <polyline
                    key={points[0].classId}
                    fill="none"
                    strokeWidth="3"
                    vectorEffect="non-scaling-stroke"
                    stroke={colors[line % colors.length]}
                    points={points.map((p, i) => x(ticks - points.length + i) + "," + y(p)).join(" ")}
                  />
                ))}
              </svg>
              {visible.map((points, line) =>
                points.map((p, i) => {
                  const label =
                    p.name +
                    " · " +
                    p.date +
                    " · " +
                    p.code +
                    "　" +
                    p.correct +
                    "/" +
                    p.submitted +
                    " (" +
                    ((100 * p.correct) / p.submitted).toFixed(1) +
                    "%)";
                  return (
                    <Link
                      href={"/questions?" + new URLSearchParams({ semesterId, classId: p.classId, sessionId: p.id })}
                      prefetch={false}
                      onFocus={() => setHover(ticks - points.length + i)}
                      onBlur={() => setHover(null)}
                      key={p.id}
                      className={styles.point}
                      tabIndex={0}
                      aria-label={label}
                      style={{
                        bottom: (100 * p.correct) / p.submitted + "%",
                        left: (100 * (x(ticks - points.length + i) - 54)) / 716 + "%",
                        background: colors[line % colors.length],
                      }}
                    ></Link>
                  );
                }),
              )}
              {Array.from({ length: ticks }, (_, i) => (
                <small key={i} className={styles.axis} style={{ left: ((x(i) - 54) / 716) * 100 + "%" }}>
                  {i === ticks - 1 ? "最近" : "−" + (ticks - i - 1)}
                </small>
              ))}
              {hover !== null && hover < ticks && (
                <div className={styles.crosshair} style={{ left: ((x(hover) - 54) / 716) * 100 + "%" }}>
                  <div className={styles.comparison} style={hover >= ticks / 2 ? { right: 10 } : { left: 10 }}>
                    {visible.map((points, line) => {
                      const p = points[hover - ticks + points.length];
                      if (!p) return null;
                      return (
                        <div key={p.id}>
                          <strong style={{ color: colors[line % colors.length] }}>{p.name}</strong>　{p.date} ·{" "}
                          {p.code}
                          <br />
                          {p.correct} / {p.submitted}　{((100 * p.correct) / p.submitted).toFixed(1)}%
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <div className={styles.keys}>
              {data.series.map((points) => {
                const { classId, name } = points[0];
                const line = visible.indexOf(points);
                return (
                  <button
                    key={classId}
                    aria-pressed={line !== -1}
                    onClick={() =>
                      setChosen((ids) =>
                        line === -1 ? [...ids, classId] : ids.length > 1 ? ids.filter((id) => id !== classId) : ids,
                      )
                    }
                  >
                    <i style={{ background: line === -1 ? "#53647b" : colors[line % colors.length] }} />
                    {name}
                  </button>
                );
              })}
              <small>按各班课次对齐 · 末点为最近一讲</small>
            </div>
          </>
        ) : (
          <div className={styles.empty}>
            本学期暂无关联课次的已交作答
            <br />
            <Link href="/questions">查看试卷与作答 →</Link>
          </div>
        )}
      </section>
      <section className={styles.card}>
        <div className={styles.header}>
          <h2>{current ? current.name + " · 续班进度" : "续班进度"}</h2>
          {data.renewal.length > 1 ? (
            <select aria-label="续班周期" value={current.id} onChange={(e) => setCycle(e.target.value)}>
              {data.renewal.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : (
            <small>1×1</small>
          )}
        </div>
        {current ? (
          <>
            <div className={styles.percent}>
              {current.eligible ? ((current.paid / current.eligible) * 100).toFixed(1) + "%" : "—"}
            </div>
            <div className={styles.caption}>
              已核实成交 {current.paid} / {current.eligible} 人　目标 {current.target} 人
            </div>
            {!!current.eligible && (
              <div className={styles.gauge}>
                <span style={{ width: (100 * current.paid) / current.eligible + "%" }} />
                {current.target <= current.eligible && (
                  <i style={{ left: (100 * current.target) / current.eligible + "%" }} />
                )}
              </div>
            )}
            <p className={styles.balance}>
              {current.target > current.paid
                ? "距离目标还差 " + (current.target - current.paid) + " 人"
                : "已达到本期目标"}
            </p>
            <Link
              className={styles.detail}
              href={url + "&classId=" + encodeURIComponent(current.classId) + "#b5-renewal"}
            >
              查看续班详情 →
            </Link>
          </>
        ) : (
          <div className={styles.empty}>
            本学期暂无已确认的续班周期
            <br />
            <Link href={url + "#b5-renewal"}>核对续班名单 →</Link>
          </div>
        )}
      </section>
      <section className={styles.card}>
        <div className={styles.header}>
          <h2>题库能力覆盖</h2>
          <Link href="/questions/library">全库 {data.questionCount} 题　1×1 ↗</Link>
        </div>
        {data.tags.length ? (
          <div className={styles.bars}>
            {data.tags.map((t) => (
              <Link
                key={t.tag}
                prefetch={false}
                href={"/questions/library?" + new URLSearchParams({ capability: t.tag })}
                className={styles.row}
              >
                <span title={t.tag}>{t.tag}</span>
                <div className={styles.track}>
                  <span style={{ width: (100 * t.count) / data.questionCount + "%" }} />
                </div>
                <strong>{t.count}</strong>
              </Link>
            ))}
          </div>
        ) : (
          <div className={styles.empty}>
            暂无有效的能力标注
            <br />
            <Link href="/questions/library">进入题库维护 →</Link>
          </div>
        )}
        <p className={styles.caption}>
          按标签去重计题 · 已标注 {data.annotated} 题 · 含教师标注 {data.teacherAnnotated} 题
        </p>
      </section>
    </div>
  );
}
