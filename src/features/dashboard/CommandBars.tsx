"use client";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { usePalette, type PaletteId } from "@/features/appearance";
import { Bot, BookOpenCheck, ClipboardList, MessagesSquare, ListChecks, CalendarDays, Moon, Sun, Scan, Settings2, SlidersHorizontal } from "lucide-react";
import { B4OutlinerPanel } from "@/features/b4-ui/B4OutlinerPanel";
import { restoreOutlinerPrefs, type OutlinerPrefs, type SavedOutlinerPrefs } from "@/lib/b4-ui/home-grid";
import { requestJson } from "@/lib/api-client";
import { CommandInspector } from "./CommandInspector";
import { useCommand } from "./CommandContext";

export function CommandOutliner() {
  const { workspaceState, outlinerItems, reload, feedError, updatePrefs } = useCommand();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  async function save(prefs: OutlinerPrefs) {
    setSaving(true);
    setError(false);
    try {
      const saved = await requestJson<{ outlinerPrefs: SavedOutlinerPrefs }>("/api/b4/workspace/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_outliner_prefs",
          prefs: { groupOrder: prefs.order, collapsedGroups: prefs.collapsed, hiddenGroups: prefs.hidden },
        }),
      });
      updatePrefs(saved.outlinerPrefs);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      {error && <p role="alert">简表偏好保存失败</p>}
      {feedError ? (
        <>
          <button onClick={reload}>简表读取失败，重试</button>
          <B4OutlinerPanel
            itemsByGroup={outlinerItems}
            disabled
            prefs={{ order: ["fixed_live_reports", "upcoming_lessons", "agent_tasks", "teacher_interventions", "service_commitments"],
              hidden: ["agent_tasks", "teacher_interventions", "service_commitments"], collapsed: [] }}
          />
        </>
      ) : (
        <B4OutlinerPanel
          itemsByGroup={outlinerItems}
          disabled={saving || !workspaceState}
          prefs={(workspaceState && restoreOutlinerPrefs(workspaceState.outlinerPrefs)) || undefined}
          onSave={save}
        />
      )}
    </>
  );
}

export function CommandBars({
  density,
  cycleDensity,
  openFinder,
  toggleFocus,
  focusMode,
}: {
  density: string;
  cycleDensity: () => void;
  openFinder: () => void;
  toggleFocus: () => void;
  focusMode: boolean;
}) {
  const { semesterId, semesters, alerts, workspaceState, scope, reload, feedError, failure, boardError } =
    useCommand();
  const home = usePathname() === "/";
  const { palette, setPalette } = usePalette();
  const [dark, remember] = useState<PaletteId>("balanced-nebula");
  const [copied, setCopied] = useState("");
  const params = new URLSearchParams();
  if (semesterId) params.set("semesterId", semesterId);
  const semester = params.size ? "?" + params : "";
  if (scope?.classId) params.set("classId", scope.classId);
  if (scope?.sessionCode) params.set("sessionCode", scope.sessionCode);
  if (scope?.className) params.set("class", scope.className);
  const teaching = params.size ? "?" + params : "";
  if (scope?.studentId) params.set("studentId", scope.studentId);
  const work = "/teaching?" + params;
  if (scope?.sessionId) params.set("sessionId", scope.sessionId);
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        "请根据以下 Student Track 范围核查教学进度，列出待处理事项及依据，仅生成建议，等待教师确认。\n" +
          params.toString(),
      );
      setCopied("任务已复制，未发送");
    } catch {
      setCopied("复制失败，请检查剪贴板权限");
    }
    window.setTimeout(() => setCopied(""), 3500);
  }
  const feed = workspaceState?.outlinerFeed;
  return (
    <>
      <header data-region="top-resource-alert-bar" className="command-top">
        <Link className="command-logo" href={"/" + semester} aria-label="Student Track 首页">
          <svg viewBox="0 0 40 40" aria-hidden>
            <path fill="currentColor" d="M19.9 1 36 10v20l-16.1 9L4 30V10Z"/>
            <path d="M25 11H15a4.5 4.5 0 0 0 0 9h9a4.5 4.5 0 0 1 0 9H14M22 11v13" fill="none" stroke="var(--st-panel)" strokeWidth="3.2" strokeLinecap="round"/>
            <circle cx="29" cy="11" r="1.9" fill="var(--st-panel)"/>
          </svg>
        </Link>
        <CommandInspector semester={semester} teaching={teaching} work={work} />
        <div className="command-term">
          {process.env.NEXT_PUBLIC_ST_PREVIEW === "1" && <small className="st-sample">合成演示</small>}
          {home && semesters.length ? (
            <select
              aria-label="切换工作区学期"
              value={semesterId}
              onChange={(e) => window.location.assign("/?semesterId=" + encodeURIComponent(e.target.value))}
            >
              <option value="" disabled>
                选择学期
              </option>
              {semesters.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          ) : (
            <Link title="返回首页切换学期" href={"/" + semester}>
              {semesters.find((s) => s.id === semesterId)?.name || "学期管理"}
            </Link>
          )}
          <button type="button" aria-label={palette === "classic" ? "切换深色" : "切换浅色"} title="切换深浅主题" onClick={() => {
            if (palette !== "classic") remember(palette);
            setPalette(palette === "classic" ? dark : "classic");
          }}>{palette === "classic" ? <Moon /> : <Sun />}</button>
          <Link href="/system/configuration" aria-label="系统设置">
            <Settings2 />
          </Link>
        </div>
      </header>
      <footer className="command-bottom" data-region="bottom-quick-bar">
        <Link href={"/tasks?delegate=1&"+params} title="委派任务与查看进度">
          <Bot />
          Agent
        </Link>
        <button title="复制当前作用域给 Agent" onClick={copy} disabled={!semesterId}>复制范围</button>
        <Link href={work + "&view=prep"}><BookOpenCheck/>智能备课</Link>
        <Link href={"/questions" + teaching}><ClipboardList/>试卷分析</Link>
        <Link href={"/feedback" + teaching}><MessagesSquare/>家长反馈</Link>
        <Link href={work + "&view=interventions"}><ListChecks/>落实审查</Link>
        <Link href={work}><CalendarDays/>教学安排</Link>
        <button className="command-mini" onClick={openFinder} title="搜索页面或工具" aria-label="快速打开业务页面">
          ⌘ K
        </button>
        <button
          className="command-mini"
          onClick={cycleDensity}
          title="切换显示密度"
          aria-label={"显示密度 · " + density}
        >
          <SlidersHorizontal />
          {density}
        </button>
        <button className="command-mini" onClick={toggleFocus} aria-pressed={focusMode}>
          <Scan />{focusMode ? "退出专注" : "专注"}
        </button>
        <button
          className="command-health"
          onClick={reload}
          title="刷新报表与简表"
          data-ready={!!alerts && !!feed && !boardError}
          role="status"
        >
          {copied ||
            (failure || feedError || boardError ? "读取异常 · 重试" : alerts && feed ? "本地服务正常" : "正在连接")}
        </button>
      </footer>
    </>
  );
}
