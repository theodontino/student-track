"use client";

import { workspacePanel } from "@/features/b4-ui/workspace-links";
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
  { label: "首页", icon: "dashboard", items: [["收藏报表", "/"]] },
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
      ["教学政策", "/b4-workspace#rc-policy"],
      ["班级与课堂", "/b4-workspace#b5-class-overview"],
    ],
  },
  {
    label: "教学",
    icon: "report",
    items: [
      ["教学工作台", "/b4-workspace"],
      ["智能备课", "/b4-workspace#lesson-prep"],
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
      ["客户与续班", "/b4-workspace#b5-renewal"],
      ["服务承诺", "/b4-workspace#b5-commitments"],
      ["客户关系", "/b4-workspace#rc-relationship"],
      ["反馈审核", "/b4-workspace#rc-feedback"],
      ["反馈历史", "/history"],
      ["企微家校", "/wecom", "wecomIntegration"],
    ],
  },
  {
    label: "设置",
    icon: "system",
    items: [
      ["系统中心", "/system/configuration"],
      ["运行与授权", "/b4-workspace#rc-operations"],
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
  const activePath =
    path === "/b4-workspace"
      ? ((
          {
            students: "/students",
            classes: "/b4-workspace#b5-class-overview",
            business: "/b4-workspace#b5-renewal",
            approvals: "/b4-workspace#rc-operations",
          } as Record<string, string>
        )[scope?.panel ?? ""] ?? path)
      : path;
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
    const [url, hash] = href.split("#");
    if (
      !semesterId ||
      ![
        "/",
        "/dashboard/students",
        "/dashboard/classes",
        "/students",
        "/feedback",
        "/questions",
        "/questions/library",
        "/quick-score",
        "/daily-report",
        "/b4-workspace",
      ].includes(url)
    )
      return href;
    const params = new URLSearchParams({ semesterId });
    if (url === "/b4-workspace") {
      params.set("panel", workspacePanel("#" + hash) ?? "teaching");
    }
    if (scope && ["/feedback", "/quick-score", "/daily-report", "/b4-workspace"].includes(url)) {
      if (scope.classId) params.set("classId", scope.classId);
      if (scope.className) params.set("class", scope.className);
      if (scope.sessionCode) params.set("sessionCode", scope.sessionCode);
      if (scope.studentId && url === "/b4-workspace") params.set("studentId", scope.studentId);
    }
    return url + "?" + params + (hash ? "#" + hash : "");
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
      // Re-entering a cached workspace can restore the previous panel and append a second hash.
      // Same-page switches still use the workspace handler to preserve active forms.
      if (url.startsWith("/b4-workspace#") && path !== "/b4-workspace")
        return <a key={url} href={target(url)} onClick={dismiss}>{label}</a>;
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
            {label === "首页" ? (
              <Link href={target("/")} aria-current={path === "/" ? "page" : undefined} onClick={dismiss}>
                <Icon aria-hidden />
                {label}
              </Link>
            ) : (
              <button
                type="button"
                aria-expanded={menu === label}
                className={items.includes(active) ? "current" : ""}
                onClick={() => setMenu(menu === label ? "" : label)}
              >
                <Icon aria-hidden />
                {label}
              </button>
            )}
            {menu === label && (
              <div className="command-flyout">
                <strong>{label}</strong>
                {links(items)}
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
