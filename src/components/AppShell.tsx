"use client";


import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppIcon } from "@/components/AppIcon";
import { useWeComAccess } from "@/features/useWeComAccess";
import { getProductCapabilities, type ProductCapability } from "@/lib/product-edition";
import { CommandProvider, useCommand } from "@/features/dashboard/CommandContext";
import { CommandBars, CommandOutliner } from "@/features/dashboard/CommandBars";
import { LayoutDashboard, UsersRound, GraduationCap, Presentation, LibraryBig, MessagesSquare, Settings2, PanelRightOpen, PanelRightClose } from "lucide-react";
import "./CommandShell.css";
const icons = [LayoutDashboard, UsersRound, GraduationCap, Presentation, LibraryBig, MessagesSquare, Settings2];

type Item = [string, string, ProductCapability?];
const groups: { label: string; icon: string; items: Item[] }[] = [
  { label: "首页", icon: "dashboard", items: [["收藏报表", "/"], ["Agent 任务", "/tasks"], ["审批中心", "/approvals"]] },
  {
    label: "学生",
    icon: "students",
    items: [
      ["学生档案", "/students"],
      ["学生仪表", "/dashboard/students"],
    ],
  },
  {
    label: "班级",
    icon: "courses",
    items: [
      ["班级仪表", "/dashboard/classes"],
      ["学期 / 课次", "/semesters"],
      ["教学政策", "/classes?view=policy"],
      ["班级与课堂", "/classes?view=overview"],
    ],
  },
  {
    label: "教学",
    icon: "report",
    items: [
      ["教学安排", "/teaching"],
      ["干预与落实", "/teaching?view=interventions"],
      ["方法与 Skill", "/teaching?view=methods"],
      ["智能备课", "/teaching?view=prep"],
      ["STEP 接收台", "/step-inbox"],
      ["课后工作台", "/feedback"],
      ["手动评分", "/quick-score"],
      ["录音转写", "/diarize", "audioTranscription"],
      ["教学总结", "/daily-report"],
      ["教学报表", "/report"],
    ],
  },
  {
    label: "题库",
    icon: "entry",
    items: [
      ["浏览选题", "/questions/library"],
      ["试卷与作答", "/questions"],
    ],
  },
  {
    label: "客户",
    icon: "feedback",
    items: [
      ["服务与承诺", "/clients?view=service"],
      ["客户关系", "/clients?view=relationships"],
      ["续班经营", "/clients?view=renewal"],
    ],
  },
  {
    label: "设置",
    icon: "system",
    items: [
      ["系统中心", "/system/configuration"],
      ["规则实验室", "/system/rules"],
      ["数据导出", "/export"],
    ],
  },
];

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { semesterId, scope } = useCommand();
  const [density, setDensity] = useState("标准");
  const [focusMode, setFocusMode] = useState(false);
  const [search, setSearch] = useState("");
  const [closed, setClosed] = useState(false);
  const finder = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    try {
      setClosed(localStorage.getItem("st-outliner-closed") === "1");
      const d = localStorage.getItem("st-density");
      if (d && ["紧凑", "标准", "舒适"].includes(d)) setDensity(d);
    } catch {}
  }, []);
  function cycleDensity() {
    const d = density === "紧凑" ? "标准" : density === "标准" ? "舒适" : "紧凑";
    setDensity(d);
    try {
      localStorage.setItem("st-density", d);
    } catch {}
  }
  const [menu, setMenu] = useState("");
  const [mobile, setMobile] = useState(false);
  const [peek, setPeek] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { enabled } = useWeComAccess();
  const capabilities = getProductCapabilities();
  const activePath = path === "/clients" || path === "/classes" || path === "/teaching"
    ? path + (scope?.view ? "?view=" + scope.view : path === "/clients" ? "?view=service" : path === "/classes" ? "?view=overview" : "")
    : ["/review","/wecom","/history"].includes(path) ? "/clients?view=relationships" : path;
  const active = groups
    .flatMap((g) => g.items)
    .filter(
      ([, url]) =>
        activePath === url ||
        path.startsWith(url + "/") ||
        (path.startsWith("/system/") && url === "/system/configuration"),
    )
    .sort((a, b) => b[1].length - a[1].length)[0];
  function dismiss() {
    setMenu("");
    setMobile(false);
    setPeek(false);
    finder.current?.close();
  }
  useEffect(() => {
    dismiss();
    document.getElementById("main-content")?.scrollTo(0, 0);
  }, [path]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog[open],[aria-modal=true]")
      ) {
        e.preventDefault();
        setSearch("");
        finder.current?.showModal();
        finder.current?.querySelector("input")?.focus();
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (!menu && !mobile && !peek) setFocusMode(false);
        if (mobile) trigger.current?.focus();
        else rail.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
        dismiss();
      }
    }
    function outside(e: PointerEvent) {
      if (!rail.current?.contains(e.target as Node)) setMenu("");
    }
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    };
  }, [mobile, menu, peek]);
  function target(href: string) {
    const [url, query] = href.split("?");
    if (!semesterId || url.startsWith("/system") || ["/approvals","/export","/semesters","/step-inbox","/diarize"].includes(url)) return href;
    const params = new URLSearchParams(query);
    params.set("semesterId",semesterId);
    if (scope && ["/history","/feedback","/quick-score","/daily-report","/teaching","/clients","/classes","/tasks"].includes(url)) {
      if (scope.classId) params.set("classId",scope.classId);
      if (scope.className) params.set("class",scope.className);
      if (scope.sessionCode) params.set("sessionCode",scope.sessionCode);
      if (scope.sessionId) params.set("sessionId",scope.sessionId);
      if (scope.studentId && ["/teaching","/clients","/tasks"].includes(url)) params.set("studentId",scope.studentId);
    }
    return url+"?"+params;
  }
  function links(items: Item[]) {
    return items.map(([label, url, cap]) => {
      if (cap === "wecomIntegration" && capabilities[cap] && !enabled) return null;
      if (cap && !capabilities[cap])
        return (
          <span className="app-nav__disabled" aria-disabled="true" key={url}>
            {label} <small>Full 版功能</small>
          </span>
        );
      return (
        <Link
          key={url}
          prefetch={false}
          href={target(url)}
          aria-current={active?.[1] === url ? "page" : undefined}
          onClick={dismiss}
        >
          {label}
        </Link>
      );
    });
  }
  return (
    <div
      data-density={density}
      data-workspace={path.split("/")[1] || "home"}
      className={`command-shell ${focusMode ? "is-focus" : ""} ${closed ? "is-closed" : ""} ${peek ? "is-peeking" : ""} ${path === "/" ? "is-home" : ""}`}
    >
      <a className="app-skip-link" href="#main-content">
        跳到主要内容
      </a>
      <div className="app-mobile-bar">
        <button ref={trigger} aria-label="打开导航" onClick={() => setMobile(true)}>
          <AppIcon name="menu" />
        </button>
        <strong>{active?.[0] ?? "Student Track"}{process.env.NEXT_PUBLIC_ST_PREVIEW === "1" && " · 合成演示"}</strong>
        <button onClick={() => setPeek(!peek)} aria-expanded={peek}>
          简表
        </button>
      </div>
      <CommandBars
        density={density}
        cycleDensity={cycleDensity}
        openFinder={() => {
          setSearch("");
          finder.current?.showModal();
          finder.current?.querySelector("input")?.focus();
        }}
        toggleFocus={() => setFocusMode((v) => !v)}
        focusMode={focusMode}
      />
      <dialog className="command-inspector command-finder" ref={finder} aria-label="快速打开业务页面">
        <div>
          <header>
            <input
              placeholder="搜索页面或工具"
              aria-label="搜索页面或工具"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") finder.current?.querySelector<HTMLAnchorElement>("section a")?.click();
              }}
            />
            <button onClick={() => finder.current?.close()}>关闭</button>
          </header>
          <section>
            {groups.map((g) => {
              const matches = g.items.filter(([label]) =>
                (g.label + label).toLowerCase().includes(search.toLowerCase().trim()),
              );
              return matches.length ? (
                <div key={g.label}>
                  <strong>{g.label}</strong>
                  {links(matches)}
                </div>
              ) : null;
            })}
          </section>
        </div>
      </dialog>
      <nav ref={rail} className="command-rail" aria-label="主导航">
        {groups.map(({ label, items }, i) => { const Icon = icons[i]; return (
          <div className="command-group" key={label}>
              <button
                type="button"
                disabled={path === "/b4-workspace"}
                aria-expanded={menu === label}
                className={items.includes(active) ? "current" : ""}
                onClick={() => setMenu(menu === label ? "" : label)}
              >
                <Icon aria-hidden />
                {label}
              </button>
            {menu === label && (
              <div className="command-flyout">
                <strong>{label}</strong>
                {links(items)}
                {label === "客户" && <div className="client-shortcuts">
                  <small>常用操作</small>
                  {links([["反馈历史","/history"],["企微家校","/wecom","wecomIntegration"]])}
                </div>}
                {label === "设置" && (
                  <a href="https://github.com/theodontino/student-track" target="_blank" rel="noreferrer">
                    源代码 · Apache-2.0
                  </a>
                )}
              </div>
            )}
          </div>
        ); })}
      </nav>
      {mobile && (
        <div
          className="app-drawer-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) dismiss();
          }}
        >
          <aside className="app-drawer" role="dialog" aria-modal="true" aria-label="主导航抽屉">
            <button autoFocus aria-label="关闭导航" onClick={dismiss}>
              <AppIcon name="close" width="20" />
            </button>
            <nav className="app-nav" aria-label="主导航">
              {groups.map((g) => (
                <div className="app-nav__group" key={g.label}>
                  <p>{g.label}</p>
                  {links(g.items)}
                </div>
              ))}
            </nav>
          </aside>
        </div>
      )}
      <main id="main-content" tabIndex={-1}>
        <div key={path.startsWith("/students") ? "students" : path} className="command-page">
          {children}
        </div>
      </main>
      <div className="command-side">
        <button
          className="command-toggle"
          aria-label={closed ? "展开右侧简表" : "收起右侧简表"}
          onClick={() => {
            if (peek) setPeek(false);
            else {
              setClosed(!closed);
              try { localStorage.setItem("st-outliner-closed", closed ? "0" : "1"); } catch {}
            }
          }}
        >
          {closed && !peek ? <PanelRightOpen size={16}/> : <PanelRightClose size={16}/>}
        </button>
        {(!closed || peek) && <CommandOutliner />}
      </div>
    </div>
  );
}
export default function AppShell({ children }: { children: ReactNode }) {
  return (
    <CommandProvider>
      <Frame>{children}</Frame>
    </CommandProvider>
  );
}
