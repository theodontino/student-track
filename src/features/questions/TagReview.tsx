"use client";
import { useState } from "react";
import { requestJson } from "@/lib/api-client";
import { dimensions, questionKinds } from "@/lib/contracts/question-network";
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
  const [category, view] = useState(""),
    [merged, name] = useState("");
  const visible = rows.filter(
    (r) =>
      (!filter || r.dimension === filter) &&
      (!category || category === r.category),
  );
  const groups = new Map<string, Rows>();
  const label = (r: Rows[number]) =>
    r.peerQuestionId
      ? questionKinds[r.tag as keyof typeof questionKinds]
      : r.tag;
  for (const r of visible) {
    const stem = r.original.split(/[：:]/)[0].trim();
    const key = JSON.stringify([
      r.batch,
      r.category,
      r.dimension,
      r.recommended || stem || r.original,
    ]);
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  function toggle(group: Rows) {
    const ids = group.map((r) => r.id);
    choose(
      ids.every((id) => selected.includes(id))
        ? selected.filter((id) => !ids.includes(id))
        : [...new Set([...selected, ...ids])],
    );
  }
  function rename(group: Rows, tag: string) {
    if (!tag.trim() || group.some((g) => g.stale || g.peerQuestionId)) return;
    setRows(
      rows.map((r) => (group.includes(r) ? { ...r, tag: tag.trim() } : r)),
    );
    name("");
  }
  const picks = visible.filter((r) => selected.includes(r.id));
  const counts = [...new Set(rows.map((r) => r.category))];

  async function load(note = "") {
    wait(true);
    try {
      const next = await requestJson<Rows>(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "queue" }),
      });
      setRows(next);
      view("");
      name("");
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
                  " 项" +
                  (decision === "accept"
                    ? "，其中改名 " +
                      picks.filter((r) => r.tag !== r.original).length +
                      " 项。"
                    : ""),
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
            <strong>
              本页 {new Set(rows.map((r) => r.questionId)).size} 题 ·{" "}
              {rows.length} 项
            </strong>
            <button
              type="button"
              aria-pressed={!category}
              onClick={() => {
                view("");
                choose([]);
              }}
            >
              全部
            </button>
            {counts.map((c) => (
              <button
                type="button"
                key={c}
                aria-pressed={category === c}
                onClick={() => {
                  view(c);
                  choose([]);
                  select("");
                }}
              >
                {c} {rows.filter((r) => r.category === c).length}
              </button>
            ))}
          </div>
          <div className={css.row}>
            <select
              aria-label="筛选标注维度"
              value={filter}
              onChange={(e) => {
                select(e.target.value);
                choose([]);
              }}
            >
              <option value="">所有维度</option>
              {[
                ...new Set(
                  rows
                    .filter((r) => !category || category === r.category)
                    .map((r) => r.dimension),
                ),
              ].map((k) => (
                <option key={k} value={k}>
                  {dimensions[k] ?? "题间关系"}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                choose(
                  visible
                    .filter((r) => r.category === "已有概念")
                    .map((r) => r.id),
                )
              }
            >
              只选已有概念
            </button>
            <button type="button" onClick={() => choose([])}>
              清空
            </button>
            {picks.length > 0 &&
              picks.every(
                (r) =>
                  !r.stale &&
                  !r.peerQuestionId &&
                  r.dimension === picks[0].dimension,
              ) && (
                <>
                  <input
                    maxLength={200}
                    placeholder="统一标签名"
                    value={merged}
                    onChange={(e) => name(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!merged.trim()}
                    onClick={() => rename(picks, merged)}
                  >
                    统一所选名称
                  </button>
                </>
              )}
          </div>
          <p className={css.note}>
            按批次、维度和同名或相同前缀分组。展开抽查依据，归并只修改待提交名称，采纳后生效。每页最多
            200 项。
          </p>
          <div style={{ maxHeight: "45vh", overflow: "auto" }}>
            {[...groups].map(([key, group]) => {
              const first = group[0],
                common =
                  first.recommended || first.tag.split(/[：:]/)[0].trim();
              const different = group.some((r) => r.tag !== common);
              const checked = group.filter((r) =>
                selected.includes(r.id),
              ).length;
              return (
                <section
                  key={key}
                  style={{
                    borderTop: "1px solid var(--st-line)",
                    paddingBlock: 6,
                  }}
                >
                  <div className={css.row}>
                    <button
                      type="button"
                      aria-pressed={checked === group.length}
                      onClick={() => toggle(group)}
                    >
                      {checked === group.length ? "已选" : "选组"} {checked}/
                      {group.length}
                    </button>
                    <small>
                      {first.category} · {dimensions[first.dimension] ?? "关系"}
                    </small>
                    <strong>
                      {group.length > 1 && different
                        ? common + "（相似名称）"
                        : label(first)}
                    </strong>
                    {different &&
                      !first.stale &&
                      !first.peerQuestionId &&
                      (first.recommended || group.length > 1) && (
                        <button
                          type="button"
                          onClick={() => rename(group, common)}
                        >
                          统一为「{common}」
                        </button>
                      )}
                  </div>
                  <details>
                    <summary>
                      {first.stem?.slice(0, 46)}
                      {group.length > 1
                        ? " 等 · " + group.length + " 项"
                        : ""}{" "}
                      · 查看依据
                    </summary>
                    {group.map((r) => (
                      <div key={r.id} style={{ paddingBlock: 6 }}>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.includes(r.id)}
                            onChange={() => toggle([r])}
                          />{" "}
                          v{r.version} {r.shared} {r.stem} {r.part}
                        </label>
                        {r.peerQuestionId ? (
                          <p>对照题 · {r.peer}</p>
                        ) : (
                          <p className={css.note}>
                            答案 · {r.answer || "待补"}　已有 ·{" "}
                            {r.current.join("、") || "无"}
                          </p>
                        )}
                        <div className={css.row}>
                          {!r.peerQuestionId && (
                            <input
                              aria-label={"校准" + dimensions[r.dimension]}
                              disabled={r.stale}
                              value={r.tag}
                              maxLength={200}
                              onChange={(e) =>
                                setRows(
                                  rows.map((x) =>
                                    x.id === r.id
                                      ? { ...x, tag: e.target.value }
                                      : x,
                                  ),
                                )
                              }
                            />
                          )}
                          <span style={{ flex: "2 1 180px" }}>
                            AI · {r.original} · {r.evidence}
                          </span>
                        </div>
                      </div>
                    ))}
                  </details>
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
