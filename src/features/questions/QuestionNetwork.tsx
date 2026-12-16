"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Network } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import {
  dimensions,
  keyOf,
  type NetworkFilter,
  type Term,
} from "@/lib/contracts/question-network";
import type { network } from "@/services/question-network";
import css from "./QuestionNetwork.module.css";

const api = "/api/questions/network";
type Result = Awaited<ReturnType<typeof network>>;
function useNetwork(f: NetworkFilter, epoch: number, enabled: boolean) {
  const key = JSON.stringify(f);
  const [response, set] = useState<{
    key: string;
    epoch: number;
    result?: Result;
    error?: string;
  }>();
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    requestJson<Result>(api + "?q=" + encodeURIComponent(key), {
      signal: abort.signal,
    })
      .then((result) => set({ key, epoch, result }))
      .catch((e) => {
        if (!abort.signal.aborted) set({ key, epoch, error: e.message });
      });
    return () => abort.abort();
  }, [key, epoch, enabled]);
  return response?.key === key && response.epoch === epoch
    ? response
    : undefined;
}
function Save({
  payload,
  refresh,
  children,
}: {
  payload: (form: FormData) => object;
  refresh: () => void;
  children: React.ReactNode;
}) {
  const [message, say] = useState(""),
    [busy, set] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const element = e.currentTarget,
      form = new FormData(element);
    set(true);
    say("");
    const secret = String(form.get("secret"));
    (element.elements.namedItem("secret") as HTMLInputElement).value = "";
    try {
      const receipt = await requestJson<{ count?: number }>(api, {
        method: "POST",
        body: JSON.stringify(payload(form)),
        headers: {
          "Content-Type": "application/json",
          "x-st-teacher-confirmation": secret,
        },
      });
      say(receipt.count ? "已登记 " + receipt.count + " 题" : "已保存");
      refresh();
    } catch (err) {
      say(err instanceof Error ? err.message : "保存失败");
    } finally {
      set(false);
    }
  }
  return (
    <form onSubmit={save} className={css.row}>
      {children}
      <input
        type="password"
        required
        name="secret"
        placeholder="教师确认口令"
        aria-label="教师确认口令"
        autoComplete="off"
      />
      <button disabled={busy}>确认保存</button>
      <span role="status">{message}</span>
    </form>
  );
}

type Props = {
  filter: NetworkFilter;
  apply: (f: NetworkFilter) => void;
  epoch: number;
  refresh: () => void;
};
export function toggleTerm(filter: NetworkFilter, t: Term) {
  const list = filter.terms ?? [],
    k = keyOf(t);
  const terms = list.some((a) => keyOf(a) === k)
    ? list.filter((a) => keyOf(a) !== k)
    : [...list, { dimension: t.dimension, tag: t.tag }];
  return { ...filter, terms };
}
export function NetworkFilters({ filter: f, apply, epoch, refresh }: Props) {
  const [open, expand] = useState(!!Object.keys(f).length);
  const [dim, choose] = useState(""),
    [word, search] = useState("");
  const response = useNetwork(f, epoch, open);
  const result = response?.result;
  const selected = f.terms ?? [];
  const terms =
    result?.terms.filter(
      (t) =>
        (!dim || dim === t.dimension) &&
        [t.tag, ...(t.aliases ?? [])].some((s) =>
          s.normalize("NFKC").includes(word.normalize("NFKC")),
        ),
    ) ?? [];
  const change = (patch: NetworkFilter) => apply({ ...f, ...patch });
  return (
    <div className={css.net}>
      <div className={css.row}>
        <button aria-expanded={open} onClick={() => expand(!open)}>
          <Network size={14} />
          关联检索 {open ? "−" : "+"}
        </button>
        {selected.map((t) => (
          <button key={keyOf(t)} onClick={() => apply(toggleTerm(f, t))}>
            {dimensions[t.dimension] ?? t.dimension} · {t.tag} ×
          </button>
        ))}
        {f.similarTo && (
          <button onClick={() => change({ similarTo: undefined })}>
            按共有标签找相似题 ×
          </button>
        )}
        {(f.district || f.school || f.kind || f.paperKey || f.from || f.to) && (
          <span>
            {[f.district, f.school, f.kind, f.paperKey, f.from, f.to]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
        {Object.keys(f).length > 0 && (
          <button
            onClick={() => {
              apply({});
              search("");
              choose("");
            }}
          >
            清除关联条件
          </button>
        )}
      </div>
      {open && (
        <>
          <div className={css.row}>
            <select
              aria-label="组合方式"
              value={f.match ?? "all"}
              onChange={(e) =>
                change({ match: e.target.value as NetworkFilter["match"] })
              }
            >
              <option value="all">同题全部命中</option>
              <option value="any">命中任一</option>
              <option value="same_part">同一标注位置全部命中</option>
            </select>
            <label>
              <input
                type="checkbox"
                checked={!!f.teacherOnly}
                onChange={(e) => change({ teacherOnly: e.target.checked })}
              />{" "}
              仅教师标注
            </label>
            <select
              aria-label="标注维度"
              value={dim}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">全部维度</option>
              {Object.entries(dimensions).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
            <input
              aria-label="找标签或别名"
              placeholder="找标签或别名"
              value={word}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <details
            open={
              !!(
                f.district ||
                f.school ||
                f.kind ||
                f.from ||
                f.to ||
                f.paperKey
              )
            }
          >
            <summary>按考试来源筛选</summary>
            <form
              className={css.row}
              key={JSON.stringify([
                f.district,
                f.school,
                f.kind,
                f.from,
                f.to,
                f.paperKey,
              ])}
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                const get = (k: string) =>
                  String(form.get(k)).trim() || undefined;
                change({
                  school: get("school"),
                  district: get("district"),
                  kind: get("kind"),
                  paperKey: get("paperKey"),
                  from: Number(get("from")) || undefined,
                  to: Number(get("to")) || undefined,
                });
              }}
            >
              {(
                [
                  "district",
                  "school",
                  "kind",
                  "paperKey",
                  "from",
                  "to",
                ] as const
              ).map((key, i) => (
                <input
                  key={key}
                  name={key}
                  type={i > 3 ? "number" : "text"}
                  min={1900}
                  max={2200}
                  aria-label={key}
                  placeholder={
                    [
                      "地区",
                      "学校",
                      "考试类型",
                      "卷名",
                      "起始年份",
                      "截止年份",
                    ][i]
                  }
                  defaultValue={f[key]}
                />
              ))}
              <button>筛选</button>
            </form>
          </details>
          {response?.error ||
            (!result ? (
              "正在读取关联…"
            ) : (
              <>
                <div className={css.note}>
                  关联范围 {result.total} 题 · 命中 {result.papers.length}{" "}
                  份登记卷 ·
                  下方选题结果另叠加原有筛选。相似题按共有标签数排序。
                </div>
                <div className={css.tags}>
                  {terms.map((t) => (
                    <button
                      key={keyOf(t)}
                      title={t.definition || t.tag}
                      aria-pressed={selected.some((x) => keyOf(x) === keyOf(t))}
                      disabled={
                        selected.length >= 12 &&
                        !selected.some((x) => keyOf(x) === keyOf(t))
                      }
                      onClick={() => apply(toggleTerm(f, t))}
                    >
                      <small>{dimensions[t.dimension] ?? t.dimension}</small>
                      {t.tag}{" "}
                      <b>
                        {!t.questions && f.match === "any" ? "＋" : t.questions}
                      </b>
                    </button>
                  ))}
                  {!terms.length && (
                    <span>没有匹配标签，可放宽筛选或在题目上添加标注。</span>
                  )}
                </div>
                {result.selected.map(
                  (t) =>
                    Object.hasOwn(dimensions, t.dimension) && (
                      <details key={keyOf(t)}>
                        <summary>
                          {t.tag} · {t.definition || "编辑定义与别名"}
                        </summary>
                        <Save
                          refresh={refresh}
                          payload={(form) => ({
                            action: "define",
                            tag: t.tag,
                            dimension: t.dimension,
                            definition: form.get("definition"),
                            aliases: String(form.get("aliases"))
                              .split(/[,，、]/)
                              .filter((s) => s.trim()),
                            revision: t.revision ?? 0,
                          })}
                        >
                          <input
                            name="definition"
                            placeholder="定义"
                            defaultValue={t.definition}
                          />
                          <input
                            name="aliases"
                            placeholder="别名，以逗号分隔"
                            defaultValue={t.aliases?.join("、")}
                          />
                        </Save>
                      </details>
                    ),
                )}
                {result.papers.length > 0 && (
                  <div className={css.tags}>
                    {result.papers.map((p) => (
                      <button
                        key={JSON.stringify(p)}
                        onClick={() =>
                          change({
                            school: p.school,
                            district: p.district,
                            kind: p.kind,
                            paperKey: p.paperKey,
                            from: p.year,
                            to: p.year,
                          })
                        }
                      >
                        {p.year} {p.school} · {p.paperKey} · {p.questions}题
                      </button>
                    ))}
                  </div>
                )}
              </>
            ))}
        </>
      )}
    </div>
  );
}
export function EditLinks({
  id,
  version,
  refresh,
}: {
  id: string;
  version: string;
  refresh: () => void;
}) {
  const [open, expand] = useState(false);
  const response = useNetwork({ questionId: id }, 0, open);
  const row = response?.result?.evidence[0];
  return (
    <details className={css.net} onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>标注小问与考试出处</summary>
      {open &&
        (response?.error ||
          (!row ? (
            "读取中…"
          ) : row.versionId !== version ? (
            "题面已更新，请刷新"
          ) : (
            <>
              <div className={css.note}>
                {row.tags
                  .map((m) =>
                    [
                      m.targetPart || "整题",
                      dimensions[m.dimension] ?? m.dimension,
                      m.tag,
                    ].join(" · "),
                  )
                  .join("　")}
              </div>
              <Save
                refresh={refresh}
                payload={(form) => ({
                  action: "annotate",
                  questionId: id,
                  versionId: version,
                  dimension: form.get("dimension"),
                  part: form.get("part"),
                  tag: form.get("tag"),
                })}
              >
                <select
                  name="dimension"
                  aria-label="新标注类型"
                  defaultValue="exam_pattern"
                >
                  {Object.entries(dimensions).map(([k, t]) => (
                    <option key={k} value={k}>
                      {t}
                    </option>
                  ))}
                </select>
                <input name="tag" required placeholder="例如 实验方案评价" />
                <input name="part" placeholder="小问编号，留空为整题" />
              </Save>
              {row.sources.map((s) => (
                <details key={s.appearanceId}>
                  <summary>
                    {s.title} · {s.number} ·{" "}
                    {s.stale
                      ? "版本变化，重新核对"
                      : (s.exam?.paperKey ?? "登记考试")}
                  </summary>
                  <Save
                    refresh={refresh}
                    payload={(form) => ({
                      action: "exam",
                      appearanceId: s.appearanceId,
                      versionId: version,
                      revision: s.exam?.revision ?? 0,
                      pages: form.get("range")
                        ? {
                            first: Number(form.get("first")),
                            last: Number(form.get("last")),
                          }
                        : undefined,
                      school: form.get("school"),
                      district: form.get("district"),
                      year: Number(form.get("year")),
                      paperKey: form.get("paperKey"),
                      kind: form.get("kind"),
                    })}
                  >
                    {(
                      [
                        "district",
                        "school",
                        "kind",
                        "paperKey",
                        "year",
                      ] as const
                    ).map((k, i) => (
                      <input
                        key={k}
                        name={k}
                        required
                        defaultValue={s.exam?.[k]}
                        placeholder={
                          [
                            "地区",
                            "学校",
                            "考试类型",
                            "卷名（同卷保持一致）",
                            "考试年份",
                          ][i]
                        }
                        type={i === 4 ? "number" : "text"}
                        min={1900}
                        max={2200}
                      />
                    ))}
                    {s.page != null && (
                      <div className={css.row}>
                        <label>
                          <input type="checkbox" name="range" />{" "}
                          同时登记本材料页码内尚无出处的题（当前题在第 {s.page}{" "}
                          页）
                        </label>
                        <input
                          aria-label="首页"
                          type="number"
                          min={1}
                          name="first"
                          defaultValue={s.page}
                        />
                        <input
                          aria-label="末页"
                          type="number"
                          min={1}
                          name="last"
                          defaultValue={s.page}
                        />
                      </div>
                    )}
                  </Save>
                </details>
              ))}
            </>
          )))}
    </details>
  );
}
