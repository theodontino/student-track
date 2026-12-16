"use client";

import Link from "next/link";
import { DIMENSION_STATUS_LABELS, displayDimensionScore } from "@/lib/b4-ui/catalog";
import type { StudentDetail } from "./types";
import styles from "./ProfileDimensions.module.css";

type Profile = StudentDetail["profile"];

export function ProfileDimensions({ profile, compact = false }: { profile: Profile; compact?: boolean }) {
  const count = profile?.dimensions.filter(d => d.status === "published").length ?? 0;
  return <section className={styles.profile} data-compact={compact} aria-label="当前六维评价">
    <header>
      <h2>六维评价</h2>
      {profile && <span>{profile.ruleVersion ? `有效 ${count} / 6 · 规则 ${profile.ruleVersion}` : "评分规则未启用"}</span>}
    </header>
    {!profile ? <p role="alert">六维评价读取失败，请刷新重试。</p> : <>
      <div className={styles.groups}>
        {(["upper", "lower"] as const).map(group => <div key={group} className={styles.group} data-group={group}>
          <h3>{group === "upper" ? "上三维" : "下三维"}</h3>
          {profile.dimensions.filter(d => d.group === group).map(d => {
            const valid = d.status === "published" && d.score !== null;
            return <div key={d.key} className={styles.entry}>
              <div className={styles.metric}>
                <span>{d.label}</span>
                <span className={styles.track} data-valid={valid} aria-hidden>
                  {valid && <span style={{ width: d.score + "%" }} />}
                </span>
                <strong data-valid={valid}>{valid ? displayDimensionScore(d) : DIMENSION_STATUS_LABELS[d.status]}</strong>
                {!compact && <small>{d.evidenceCount} 条证据</small>}
              </div>
              {!compact && d.explanation && <p>{d.explanation}</p>}
              {!compact && d.decayRecovery && <p>自然恢复，未增加正向证据</p>}
            </div>;
          })}
        </div>)}
      </div>
      {!compact && <p>{profile.ruleVersion
        ? "当前画像汇总跨学期有效证据。切换学期只改变名册和下方课次记录。"
        : "当前没有已启用的评分规则。已保存的课次成绩和考勤保留在下方，不换算为六维分数。"}</p>}
    </>}
  </section>;
}

export function StudentPerformanceOverview({ student }: { student: StudentDetail }) {
  const summary = student.semesterSummary;
  if (!student.rosterStatus || !summary) return <p className="student-chart-card">本学期没有该学生的在册记录。</p>;
  const params = new URLSearchParams({semesterId: summary.semester.id, studentId: student.id, panel: "students"});
  if (student.classId) params.set("classId", student.classId);
  return <div data-testid="student-six-dimensions">
    <ProfileDimensions profile={student.profile} />
    <div className={styles.facts}>
      <span>{summary.semester.name} · 课次评价 {summary.ratedSessionCount} 次</span>
      <span>考勤记录 {summary.attendanceRecordedCount} 次</span>
      <span>事件 {student.events.length}{student._pagination?.eventHasMore ? "+" : ""} 条</span>
      <Link href={"/b4-workspace?" + params + "#rc-profile"}>查看观察、作答与评价证据 →</Link>
    </div>
  </div>;
}
