import Link from "next/link";
import { Archive, BookOpen, Grid2X2, ListTree, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./QuestionArea.module.css";

export type QuestionAreaView = "browse" | "assets" | "maintenance" | "matrix";

export default function QuestionAreaHeader({ view, matrixHref = "/questions", libraryHref = "/questions/library", onViewChange, actions }: {
  view: QuestionAreaView;
  matrixHref?: string;
  libraryHref?: string;
  onViewChange?: (view: Exclude<QuestionAreaView, "matrix">) => void;
  actions?: ReactNode;
}) {
  const tabs = [
    { id: "browse", label: "浏览选题", icon: ListTree },
    { id: "assets", label: "题库总览", icon: Archive },
    { id: "matrix", label: "作答矩阵", icon: Grid2X2 },
    { id: "maintenance", label: "题库维护", icon: Wrench },
  ] as const;
  return <header className={styles.header}>
    <div className={styles.pageHeading}>
      <div className={styles.pageTitle}>
        <span className={styles.pageIcon}><BookOpen size={22} strokeWidth={1.7} aria-hidden="true" /></span>
        <div><h1>题库</h1><p>选题、组卷与作答研究</p></div>
      </div>
      {actions && <div className={styles.headerActions}>{actions}</div>}
    </div>
    <nav className={styles.nav} aria-label="题库功能">
      {tabs.map(({ id, label, icon: Icon }) => {
        const contents = <><Icon size={15} aria-hidden="true" />{label}</>;
        if (id === "matrix" || !onViewChange) {
          const href = id === "matrix" ? matrixHref : id === "browse" ? libraryHref : `${libraryHref}${libraryHref.includes("?") ? "&" : "?"}view=${id}`;
          return <Link key={id} href={href} aria-current={view === id ? "page" : undefined}>{contents}</Link>;
        }
        return <button type="button" key={id} onClick={() => onViewChange(id)} aria-current={view === id ? "page" : undefined}>{contents}</button>;
      })}
    </nav>
  </header>;
}
