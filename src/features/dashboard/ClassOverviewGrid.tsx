import Link from "next/link";
import { FORMAL_DIMENSION_META } from "@/lib/b4-ui/catalog";
import { Badge, EmptyState, Section } from "@/components/ui";
import type { ClassAlert, ClassOverview } from "./types";

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(date);
}

export default function ClassOverviewGrid({ classes, alerts, semesterId }: { semesterId?: string; classes: ClassOverview[]; alerts: ClassAlert[] }) {
  const alertMap = new Map<string, ClassAlert[]>();
  for (const alert of alerts) alertMap.set(alert.classId, [...(alertMap.get(alert.classId) ?? []), alert]);
  const originalOrder = new Map(classes.map((item, index) => [item.classId, index]));
  const sortedClasses = [...classes].sort((left, right) => {
    const leftAlerts = alertMap.get(left.classId) ?? [];
    const rightAlerts = alertMap.get(right.classId) ?? [];
    const severity = (items: ClassAlert[]) => items.some((alert) => alert.severity === "red") ? 2 : items.length > 0 ? 1 : 0;
    return severity(rightAlerts) - severity(leftAlerts) || (originalOrder.get(left.classId) ?? 0) - (originalOrder.get(right.classId) ?? 0);
  });

  return <Section title="班级状态" description="六维均值只统计本学期在读学生的当前有效分。覆盖人数按维度列出，课次预警单独计算。">
    {classes.length === 0 ? <EmptyState title="暂无班级状态记录" description="录入课次评价后显示班级概况。" /> :
      <div className="dashboard-class-grid">{sortedClasses.map(item => {
        const classAlerts = alertMap.get(item.classId) ?? [];
        const profile = item.profile;
        const query = new URLSearchParams({ semesterId: semesterId ?? "", classId: item.classId, panel: "classes" });
        return <article key={item.classId} className="dashboard-class-card">
          <header>
            <div><h3>{item.name}</h3><p>最近记录 {dateLabel(item.lastActivityAt)} · {item.studentCount} 人有课次评价</p></div>
            {classAlerts.length > 0 && <Badge tone={classAlerts.some(a => a.severity === "red") ? "danger" : "warning"}>
              课次 · {classAlerts.length} 项预警 · {classAlerts.map(a => a.dimension).join("、")}
            </Badge>}
          </header>
          {item.classId === "__school__" ? <p>未关联班级的课次不计入班级画像。</p> :
            !profile ? <p role="alert">六维评价读取失败，请刷新重试。</p> : <>
              <div className="dashboard-dimensions">{profile.dimensions.map(d => {
                const { label, group } = FORMAL_DIMENSION_META[d.key];
                return <div key={d.key} className="dashboard-dimension">
                  <span>{label} <small>{d.covered}/{d.eligible}</small></span>
                  <div className="dashboard-progress" aria-hidden>
                    {d.mean !== null && <span className={group === "upper" ? "dashboard-progress--a" : "dashboard-progress--b"} style={{ width: d.mean + "%" }} />}
                  </div>
                  <strong>{d.mean === null ? "未知" : d.mean < 0.05 ? "<0.1" : d.mean.toFixed(1)}</strong>
                </div>;
              })}</div>
              <Link className="text-xs underline" href={"/b4-workspace?" + query + "#b5-class-overview"}>
                {!profile.dimensions[0]?.eligible ? "无在读学生" : profile.ruleVersion ? "规则 " + profile.ruleVersion : "评分规则未启用"} · 查看班级详情 →
              </Link>
            </>}
        </article>;
      })}</div>}
  </Section>;
}
