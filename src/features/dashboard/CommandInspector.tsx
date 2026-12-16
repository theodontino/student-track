"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AppIcon } from "@/components/AppIcon";
import { UsersRound, LibraryBig, ListChecks, Eye, Tags, BadgeCheck, CircleAlert, ClipboardList, MessageSquareText, ClipboardCheck, Clock3 } from "lucide-react";
import { MetricCard } from "@/components/ui";
import { useCommand } from "./CommandContext";

const resourceIcons = [UsersRound, LibraryBig, ListChecks, Eye, Tags, BadgeCheck];
const alertIcons = [CircleAlert, ClipboardList, MessageSquareText, ClipboardCheck, Clock3];

export function CommandInspector({ work, teaching, semester }: { work: string; teaching: string; semester: string }) {
  const { board, metrics, alerts, workspaceState, semesterId, outlinerItems } = useCommand();
  const [open, setOpen] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const feed = workspaceState?.outlinerFeed;
  const cards = metrics?.components.filter((v) => v.kind === "metric_card") ?? [];
  const metric = (id: string) => cards.find((c) => c.id === "mc-" + id);
  const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) + "%" : null);
  const cycle = board?.renewal[0];
  const overview = "/questions" + semester;
  const library = "/questions/library" + semester;
  const student = "/dashboard/students" + semester;
  const resources = [
    {
      name: "在读人数",
      value: metric("active_students")?.value,
      detail: "本学期在籍学生去重",
      icon: "students",
      url: "/students" + semester,
    },
    {
      name: "题库资产",
      value: board?.questionCount,
      detail: board ? `全库题目数，近 30 天新增 ${board.newQuestions} 题` : "修订版本不重复计题",
      icon: "entry",
      url: library,
    },
    {
      name: "有效作答",
      value: metric("valid_attempts")?.value,
      detail: metric("valid_attempts")?.hint || "本学期有效作答记录",
      icon: "check",
      url: "/questions" + semester,
    },
    {
      name: "巡堂标记",
      value: board?.marks,
      detail: "本学期已关联学生的巡堂标记，不含发卡和回收",
      icon: "eye",
      url: "/step-inbox",
    },
    {
      name: "标注覆盖",
      value: board && pct(board.annotated, board.questionCount),
      detail: "含有效标注的题目 / 全库题目。教师核实另计",
      icon: "tag",
      url: library,
    },
    {
      name: "观察覆盖",
      value: metric("observation_coverage")?.value,
      detail: metric("observation_coverage")?.hint || "课堂观察覆盖率",
      icon: "report",
      url: overview,
    },
    {
      name: "独立正确率",
      value: metric("independent_correct_rate")?.value,
      detail: "独立正确 / 已交，按人、班、课次和题目取末次",
      icon: "score",
      url: overview,
    },
    {
      name: "教师核实",
      value: board && pct(board.verified, board.questionCount),
      detail: "当前版本通过题库教师先备知识与图意核验的题目 / 全库题目",
      icon: "check",
      url: library,
    },
    {
      name: "任务完成",
      value: board && pct(board.completed, board.completed + board.pending),
      detail: board ? `本学期教师任务，已完成 ${board.completed}，待办 ${board.pending}` : "暂无任务数据",
      icon: "check",
      url: student,
    },
    {
      name: "续班进度",
      value: cycle && pct(cycle.paid, cycle.eligible),
      detail: cycle
        ? `${cycle.name} · 核实成交 ${cycle.paid} / ${cycle.eligible}，目标 ${cycle.target}`
        : "暂无已确认周期",
      icon: "history",
      url: work.replace("/teaching?", "/clients?view=renewal&"),
    },
    {
      name: "Agent 用量",
      value: null,
      detail: "暂无可核实的跨宿主 Token 和实际支出",
      icon: "agent",
      url: "/system/integrations",
    },
  ];
  const flags = [
    {
      name: "关注",
      count: alerts?.studentRisks.length,
      icon: "alert",
      url: student,
      detail: "本学期学习警告与持续关注，考勤提醒另计",
      rows: alerts?.studentRisks.map((r) => r.studentName + " · " + (r.signals[0]?.label || r.className)),
    },
    {
      name: "待办",
      count: board?.pending,
      icon: "entry",
      url: student,
      detail: "本学期待处理的教师任务，在学生仪表中查看对应期限与处理记录。",
    },
    {
      name: "反馈",
      count: board?.feedback,
      icon: "feedback",
      url: "/feedback" + teaching,
      detail: "本学期未归档计划中尚未批准、未导出的学生反馈条目，不代表实际发送情况。",
    },
    {
      name: "审批",
      count: feed?.approvals.length,
      icon: "check",
      url: "/approvals",
      detail: "全局简表中的审批批次，需教师本人核对后操作。",
      rows: feed?.approvals.map((v) => v.title + " · " + v.meta),
    },
    {
      name: "逾期",
      count: feed ? outlinerItems.service_commitments.filter((i) => i.overdue).length : undefined,
      icon: "history",
      url: work.replace("/teaching?", "/clients?view=service&"),
      detail: "全局简表中已到期仍未完成的服务承诺。",
      rows: outlinerItems.service_commitments.filter((i) => i.overdue).map((i) => i.title + " · " + i.meta),
    },
  ];
  const selected = flags.find((f) => f.name === open);
  useEffect(() => {
    if (open) {
      dialog.current?.showModal();
      setNotice("");
    }
  }, [open]);
  useEffect(() => {
    dialog.current?.close();
  }, [semesterId]);
  async function copy() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(
        `请在 Student Track 核查「${selected.name}」的来源和仍需处理的事项，列明依据并提出建议。仅供教师审核，不写入、不发送。\n${selected.detail}\n入口 ${selected.url}`,
      );
      setNotice("已复制核查任务，未发送");
    } catch {
      setNotice("复制失败，请检查剪贴板权限");
    }
  }
  return (
    <>
      <div className="command-resources">
        {[...resources.slice(0, 5), resources[7]].map((r,i) => { const Icon = resourceIcons[i]; return (
          <button
            key={r.name}
            title={r.name + " · " + r.detail}
            aria-label={r.name + " " + (r.value ?? "未知")}
            onClick={() => setOpen(r.name)}
          >
            <Icon aria-hidden/>
            <b>{r.value ?? "—"}</b>
            <small>{r.name}</small>
          </button>
        ); })}
      </div>
      <div className="command-flags">
        {flags.map((f,i) => { const Icon = alertIcons[i]; return (
          <button
            key={f.name}
            title={f.detail}
            data-level={f.count ? (f.name === "审批" || f.name === "逾期" ? "high" : "mid") : "none"}
            onClick={() => setOpen(f.name)}
          >
            <Icon aria-hidden/>
            <span>
              {f.name} {f.count ?? "—"}
            </span>
          </button>
        ); })}
      </div>
      <dialog
        ref={dialog}
        className="command-inspector"
        aria-label={selected ? selected.name + "详情" : "教学资源"}
        onClose={() => setOpen("")}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div>
          <header>
            <strong>{selected ? selected.name + " · " + (selected.count ?? "未知") : "教学资源与统计口径"}</strong>
            <button aria-label="关闭详情" onClick={() => dialog.current?.close()}>
              <AppIcon name="close" />
            </button>
          </header>
          {selected ? (
            <section>
              <p>{selected.detail}</p>
              {selected.rows?.map((row, i) => (
                <p className="command-fact" key={i}>
                  {row}
                </p>
              ))}
              <div className="command-actions">
                <Link href={selected.url} onClick={() => dialog.current?.close()}>
                  查看与处理 ↗
                </Link>
                <button onClick={copy}>复制核查任务</button>
                <span role="status">{notice}</span>
              </div>
            </section>
          ) : (
            <section className="command-catalog">
              {resources.map((r) => (
                <Link
                  key={r.name}
                  data-highlight={r.name === open}
                  href={r.url}
                  onClick={() => dialog.current?.close()}
                >
                  <MetricCard label={r.name + " ↗"} value={r.value ?? "未知"} detail={r.detail} />
                </Link>
              ))}
            </section>
          )}
        </div>
      </dialog>
    </>
  );
}
