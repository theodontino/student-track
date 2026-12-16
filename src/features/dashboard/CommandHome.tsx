"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { HomeFavoriteGrid } from "@/features/b4-ui/HomeFavoriteGrid";
import type { ReportDefinition } from "@/lib/b4-ui/catalog";
import type { HomeTab } from "@/lib/b4-ui/home-grid";
import { requestJson } from "@/lib/api-client";
import { FavoriteManager } from "./FavoriteManager";
import { LiveBoard } from "./LiveBoard";

import { CommandReports } from "./CommandReports";
import { useCommand } from "./CommandContext";

type LiveResult = {
  definition: ReportDefinition;
  liveMeta: { dataFingerprint: string; asOf: number; ruleVersion: string };
};
export function CommandHome() {
  const { board, boardError, alerts, semesterId, workspaceState, revision, reload, failure, feedError } =
    useCommand();
  const [selected, setSelected] = useState(-2);
  useEffect(() => {
    const read = () => setSelected(Number(new URLSearchParams(location.search).get("board") ?? -2));
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  function select(value: number) {
    setSelected(value);
    const url = new URL(location.href);
    if (value === -2) url.searchParams.delete("board");
    else url.searchParams.set("board", String(value));
    window.history.replaceState(null, "", url);
  }
  const [saved, setSaved] = useState<{ index: number; results: Record<string, LiveResult>; revision: number } | null>(
    null,
  );
  const tiles = workspaceState?.tiles;
  const indices = [...new Set(tiles?.map((t) => t.tabIndex))].sort((a, b) => a - b);
  const index = selected === -1 || selected === -3 || indices.includes(selected) ? selected : -2;
  useEffect(() => {
    if (index < 0 || !tiles) return;
    const controller = new AbortController();
    const results: Record<string, LiveResult> = {};
    Promise.all(
      tiles
        .filter((t) => t.tabIndex === index)
        .map(async (t) => {
          try {
            const result = await requestJson<LiveResult>("/api/b4/reports/query", {
              method: "POST",
              signal: controller.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ queryId: t.queryId, params: t.scopeParams }),
            });
            if (result.definition.mode === "live") results["tile-" + t.id] = result;
          } catch {
            /* Each unavailable tile retains its own slot. */
          }
        }),
    ).then(() => {
      if (!controller.signal.aborted) setSaved({ index, results, revision });
    });
    return () => controller.abort();
  }, [tiles, index, revision]);
  const tab: HomeTab = {
    tabId: "saved-" + index,
    title: "收藏 " + (index + 1),
    placements: (tiles ?? [])
      .filter((t) => t.tabIndex === index)
      .map((t) => ({
        placementId: t.id,
        reportId: "tile-" + t.id,
        title: t.title,
        mode: "live",
        slotIndex: t.slotIndex,
        layoutSize: `${t.width}x${t.height}` as const,
      })),
  };
  const definitions: Record<string, ReportDefinition> = {};
  const meta: Record<string, LiveResult["liveMeta"]> = {};
  for (const p of tab.placements) {
    const result = saved?.results[p.reportId];
    if (!result) continue;
    definitions[p.reportId] = { ...result.definition, id: p.reportId, title: p.title, layoutSize: p.layoutSize };
    meta[p.reportId] = result.liveMeta;
  }
  return (
    <div className="command-home">
      <div className="command-tabs">
        <h1>收藏报表</h1>
        <nav aria-label="首页报表">
          <button aria-pressed={index === -2} onClick={() => select(-2)}>
            重点跟踪
          </button>
          <button aria-pressed={index === -3} onClick={() => select(-3)}>作答与题库</button>
          <button aria-pressed={index === -1} onClick={() => select(-1)}>
            教学概览
          </button>
          {indices.map((i) => (
            <button aria-pressed={index === i} key={i} onClick={() => select(i)}>
              收藏 {i + 1}
            </button>
          ))}
        </nav>
        {workspaceState && <FavoriteManager key={semesterId} indices={indices} index={index} select={select} />}
      </div>
      {feedError && <button onClick={reload}>收藏读取失败，重试</button>}
      {index === -2 || index === -3 ? (
        boardError || (failure && !board) ? (
          <>
            <button onClick={reload}>报表读取失败 · 重试</button>
            {alerts && <CommandReports key={semesterId + "-" + revision} data={alerts} />}
          </>
        ) : board ? (
          <LiveBoard research={index === -2} key={semesterId} data={board} semesterId={semesterId} />
        ) : alerts && !semesterId ? (
          <Link href="/semesters">创建学期，开始查看教学报表 →</Link>
        ) : (
          <p role="status">正在读取教学报表…</p>
        )
      ) : index === -1 ? (
        failure ? (
          <button onClick={reload}>{failure}，点击重试</button>
        ) : (
          <CommandReports key={semesterId + "-" + revision} data={alerts} />
        )
      ) : saved?.index === index && saved.revision === revision ? (
        <HomeFavoriteGrid presentation={workspaceState?.presentation} tabs={[tab]} reportsById={definitions} liveMetaByReportId={meta} hideTabs />
      ) : (
        <p role="status">正在刷新实时报表…</p>
      )}
    </div>
  );
}
