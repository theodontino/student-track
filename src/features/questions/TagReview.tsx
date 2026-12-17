"use client";
import { useState } from "react";
import { requestJson } from "@/lib/api-client";
import { dimensions } from "@/lib/contracts/question-network";
import type { reviewQueue } from "@/services/tag-proposals";
import css from "./QuestionNetwork.module.css";
type Rows = Awaited<ReturnType<typeof reviewQueue>>;
const api = "/api/questions/network";
export function TagReview({ refresh }: { refresh: () => void }) {
  const [rows, setRows] = useState<Rows>([]),
    [message, say] = useState(""),
    [busy, wait] = useState(false);
  const [filter, select] = useState(""),
    [selected, choose] = useState<string[]>([]);
  const visible = rows.filter((r) => !filter || r.dimension === filter);
  async function load(note = "") {
    wait(true);
    try {
      const next = await requestJson<Rows>(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "queue" }),
      });
      setRows(next);
      choose([]);
      select("");
      say(note + (next.length ? "" : "暂无待审标注"));
    } catch (e) {
      say(note + (e instanceof Error ? e.message : "读取失败"));
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className={css.net}
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>助教交回 · 标注审核</summary>
      <div role="status">{busy ? "处理中…" : message}</div>
      {!!rows.length && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const decision = (
              e.nativeEvent as SubmitEvent
            ).submitter?.getAttribute("value");
            if (!decision || busy || !selected.length) return;
            const items = rows
              .filter((r) => selected.includes(r.id))
              .map((r) =>
                decision === "accept"
                  ? { id: r.id, decision, tag: r.tag }
                  : { id: r.id, decision },
              );
            if (
              !window.confirm(
                (decision === "accept"
                  ? "确认将所选标注加入正式题库？"
                  : "确认驳回所选候选？") +
                  " 共 " +
                  items.length +
                  " 项",
              )
            )
              return;
            wait(true);
            try {
              const result = await requestJson<{
                added: number;
                processed: number;
              }>(api, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "x-st-teacher-confirmation": String(
                    new FormData(form).get("secret"),
                  ),
                },
                body: JSON.stringify({ action: "review", items }),
              });
              (form.elements.namedItem("secret") as HTMLInputElement).value =
                "";
              setRows([]);
              refresh();
              await load(
                "已处理 " +
                  result.processed +
                  " 项，新增 " +
                  result.added +
                  " 项。",
              );
            } catch (e) {
              say(e instanceof Error ? e.message : "处理失败");
            } finally {
              wait(false);
            }
          }}
        >
          <div className={css.row}>
            <select
              aria-label="筛选标注维度"
              value={filter}
              onChange={(e) => {
                select(e.target.value);
                choose([]);
              }}
            >
              <option value="">所有维度 · 本页 {rows.length} 项</option>
              {[...new Set(rows.map((r) => r.dimension))].map((k) => (
                <option key={k} value={k}>
                  {dimensions[k]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                choose(visible.filter((r) => !r.stale).map((r) => r.id))
              }
            >
              选中本页可采纳项
            </button>
            <button type="button" onClick={() => choose([])}>
              清空选择
            </button>
          </div>
          <div style={{ maxHeight: "45vh", overflow: "auto" }}>
            {[...new Set(visible.map((r) => r.versionId))].map((id) => {
              const group = visible.filter((r) => r.versionId === id),
                q = group[0];
              return (
                <section
                  key={id}
                  style={{
                    borderTop: "1px solid var(--st-line)",
                    paddingBlock: 10,
                  }}
                >
                  <strong>
                    v{q.version} · {q.shared} {q.stem}
                  </strong>
                  <p className={css.note}>
                    {q.stale
                      ? "题面已更新，仅可驳回"
                      : "参考答案 · " + (q.answer || "待补")}
                  </p>
                  {group.map((r) => (
                    <div className={css.row} key={r.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.includes(r.id)}
                          onChange={(e) =>
                            choose(
                              e.target.checked
                                ? [...selected, r.id]
                                : selected.filter((x) => x !== r.id),
                            )
                          }
                        />{" "}
                        {dimensions[r.dimension]} {r.part}
                      </label>
                      <input
                        aria-label={"校准" + dimensions[r.dimension]}
                        disabled={r.stale}
                        value={r.tag}
                        maxLength={200}
                        onChange={(e) =>
                          setRows(
                            rows.map((x) =>
                              x.id === r.id ? { ...x, tag: e.target.value } : x,
                            ),
                          )
                        }
                      />
                      <span style={{ flex: "2 1 180px" }}>
                        AI · {r.evidence}
                      </span>
                    </div>
                  ))}
                </section>
              );
            })}
          </div>
          <div className={css.row}>
            已选 {selected.length}
            <input
              required
              type="password"
              name="secret"
              autoComplete="off"
              placeholder="教师确认凭据"
            />
            <button
              disabled={
                busy ||
                !selected.length ||
                visible.some(
                  (r) => selected.includes(r.id) && (r.stale || !r.tag.trim()),
                )
              }
              value="accept"
            >
              采纳所选
            </button>
            <button disabled={busy || !selected.length} value="reject">
              驳回所选
            </button>
          </div>
        </form>
      )}
    </details>
  );
}
