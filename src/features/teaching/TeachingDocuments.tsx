"use client";
import { useEffect, useState, type FormEvent } from "react";
import { requestJson } from "@/lib/api-client";
import { documentKinds } from "@/lib/contracts/teaching-documents";
import type {
  sectionHistory,
  teachingOutline,
} from "@/services/teaching-documents";
import type { PickedPaperQuestion } from "@/features/questions/IndependentPaperPanel";
import css from "./TeachingDocuments.module.css";

type Outline = Awaited<ReturnType<typeof teachingOutline>>;
type History = Awaited<ReturnType<typeof sectionHistory>>;
const api = "/api/teaching/documents";
export function TeachingDocuments({
  basket = [],
}: {
  basket?: PickedPaperQuestion[];
}) {
  const [open, toggle] = useState(false),
    [query, search] = useState(""),
    [offset, page] = useState(0),
    [epoch, bump] = useState(0);
  const [doc, scope] = useState(""),
    [list, show] = useState<Outline>(),
    [active, select] = useState(""),
    [history, load] = useState<History>();
  const [message, say] = useState(""),
    [busy, wait] = useState(false),
    [idx, restore] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    requestJson<Outline>(
      api +
        "?" +
        new URLSearchParams({
          documentId: doc,
          search: query,
          offset: String(offset),
        }),
    )
      .then((d) => {
        if (live) show(d);
      })
      .catch((e) => {
        if (live) say(e.message);
      });
    return () => {
      live = false;
    };
  }, [doc, query, offset, epoch, open]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    requestJson<History>(api + "?sectionId=" + encodeURIComponent(active))
      .then((d) => {
        if (live) load(d);
      })
      .catch((e) => {
        if (live) say(e.message);
      });
    return () => {
      live = false;
    };
  }, [active, epoch]);
  function focus(id = "") {
    select(id);
    load(undefined);
    restore(0);
  }
  const section = list?.sections.find((s) => s.sectionId === active);
  const r = history?.revisions[idx];
  async function submit(e: FormEvent<HTMLFormElement>, upload = false) {
    e.preventDefault();
    wait(true);
    say("");
    const el = e.currentTarget,
      form = new FormData(el),
      headers = new Headers({
        "x-st-teacher-confirmation": String(form.get("secret")),
      });
    (el.elements.namedItem("secret") as HTMLInputElement).value = "";
    form.delete("secret");
    try {
      if (upload) {
        const d = await requestJson<{ id: string; reused: boolean }>(api, {
          method: "POST",
          headers,
          body: form,
        });
        focus();
        scope(d.id);
        page(0);
        search("");
        say(d.reused ? "已打开原有资料" : "已提取目录，全部为私有草稿");
      } else if (r && history) {
        headers.set("content-type", "application/json");
        const refs = new Map(r.questions.map((v) => [v.questionId, v]));
        for (const id of form.getAll("unlink")) refs.delete(String(id));
        if (form.has("basket"))
          for (const { questionId, versionId } of basket)
            refs.set(questionId, { questionId, versionId });
        await requestJson(api, {
          method: "POST",
          headers,
          body: JSON.stringify({
            sectionId: active,
            revision: history.revisions[0].revision,
            title: form.get("title"),
            body: form.get("body"),
            depth: Number(form.get("depth")),
            tags: String(form.get("tags"))
              .split(/[,，、]/)
              .map((s) => s.trim())
              .filter(Boolean),
            share: form.has("share"),
            questions: [...refs.values()],
          }),
        });
        focus(active);
        say("已保存新修订，原件未改变");
      }
      bump((i) => i + 1);
    } catch (err) {
      say(err instanceof Error ? err.message : "操作失败");
    } finally {
      wait(false);
    }
  }
  const secret = (
    <input
      required
      name="secret"
      type="password"
      placeholder="教师确认口令"
      autoComplete="off"
    />
  );
  return (
    <details
      className={css.docs}
      onToggle={(e) => toggle(e.currentTarget.open)}
    >
      <summary>教学资料 · 大纲、讲稿与教材目录</summary>
      {open && (
        <>
          <form className={css.line} onSubmit={(e) => submit(e, true)}>
            <select name="kind" aria-label="资料类型">
              {Object.entries(documentKinds).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
            <input
              type="file"
              name="file"
              required
              accept=".xlsx,.pptx,.pdf,.docx,.md,.txt"
            />
            {secret}
            <button disabled={busy}>导入资料</button>
          </form>
          <p>
            保留原件。目录和段落为提取候选，图表、手写批注和公式请对照原件核实。仅导入不含个人信息的教学资料。
          </p>
          <div className={css.line}>
            <input
              placeholder="搜索标题、正文或标签"
              value={query}
              onChange={(e) => {
                focus();
                search(e.target.value);
                page(0);
              }}
            />
            {doc && (
              <button
                onClick={() => {
                  scope("");
                  page(0);
                  focus();
                }}
              >
                所有资料
              </button>
            )}
            <span>{list?.total ?? "—"} 节</span>
            <button
              disabled={!offset}
              onClick={() => {
                focus();
                page(offset - 40);
              }}
            >
              上一页
            </button>
            <button
              disabled={!list?.nextOffset}
              onClick={() => {
                focus();
                page(offset + 40);
              }}
            >
              下一页
            </button>
          </div>
          <span role="status">{message}</span>
          <div className={css.grid}>
            <nav>
              {list?.sections.map((s, i) => (
                <div key={s.sectionId}>
                  {list.sections[i - 1]?.documentId !== s.documentId && (
                    <button
                      className={css.title}
                      onClick={() => {
                        focus();
                        scope(s.documentId);
                        page(0);
                      }}
                    >
                      {s.documentTitle}
                    </button>
                  )}
                  <button
                    title={s.ancestry.map((a) => a.title).join(" / ")}
                    style={{ paddingLeft: s.depth * 10 }}
                    aria-pressed={active === s.sectionId}
                    onClick={() => focus(s.sectionId)}
                  >
                    {s.title}
                    <small>
                      {s.locator} · r{s.revision}
                      {s.needsText ? " · 待补" : ""}
                      {s.share ? " · 共享" : ""}
                    </small>
                  </button>
                </div>
              ))}
            </nav>
            {section && r && history ? (
              <div>
                <p>
                  {[
                    section.documentTitle,
                    ...section.ancestry.map((a) => a.title),
                    section.title,
                  ].join(" / ")}
                </p>
                <div className={css.line}>
                  <a
                    href={
                      "/api/question-assets/" +
                      encodeURIComponent(section.assetId!) +
                      "/content"
                    }
                    download={section.documentTitle}
                  >
                    下载原件
                  </a>
                  <select
                    aria-label="历史修订"
                    value={idx}
                    onChange={(e) => restore(Number(e.target.value))}
                  >
                    {history.revisions.map((x, i) => (
                      <option key={x.revision} value={i}>
                        r{x.revision} {i ? "历史版本" : "当前版本"}
                      </option>
                    ))}
                  </select>
                </div>
                <form
                  key={active + ":" + r.revision}
                  onSubmit={(e) => submit(e)}
                >
                  <div className={css.line}>
                    <input
                      required
                      name="title"
                      aria-label="章节名"
                      defaultValue={r.title}
                    />
                    <label>
                      层级{" "}
                      <input
                        name="depth"
                        type="number"
                        min="1"
                        max="6"
                        required
                        defaultValue={r.depth}
                      />
                    </label>
                  </div>
                  <textarea
                    name="body"
                    rows={10}
                    aria-label="段落内容"
                    defaultValue={r.body}
                  />
                  <input
                    name="tags"
                    placeholder="关联知识或考法，以逗号分隔"
                    defaultValue={r.tags.join("、")}
                  />
                  {r.tags.map((t) => (
                    <a
                      key={t}
                      href={
                        "/questions/library?filters=" +
                        encodeURIComponent(
                          JSON.stringify({ network: { search: t } }),
                        )
                      }
                    >
                      检索「{t}」
                    </a>
                  ))}
                  {r.questions.map((v) => (
                    <div key={v.questionId}>
                      <a
                        href={
                          "/questions/library?filters=" +
                          encodeURIComponent(
                            JSON.stringify({
                              network: { questionId: v.questionId },
                            }),
                          )
                        }
                      >
                        当前题面 · 已锁定 {v.versionId}
                      </a>
                      <label>
                        <input
                          type="checkbox"
                          name="unlink"
                          value={v.questionId}
                        />
                        解除引用
                      </label>
                    </div>
                  ))}
                  {!!basket.length && (
                    <label>
                      <input type="checkbox" name="basket" /> 关联题篮{" "}
                      {basket.length} 题并更新同题版本
                    </label>
                  )}
                  <label>
                    <input
                      name="share"
                      type="checkbox"
                      defaultChecked={idx === 0 && r.share}
                    />{" "}
                    允许已授权助教读取本段、资料标题及关联题目
                  </label>
                  <div className={css.line}>
                    {secret}
                    <button disabled={busy}>
                      {idx ? "恢复为新修订" : "保存本段"}
                    </button>
                  </div>
                </form>
                <details>
                  <summary>原始提取文本</summary>
                  <pre>{history.original}</pre>
                </details>
              </div>
            ) : (
              <p>
                {list?.total
                  ? "选择一节查看内容，也可点击资料标题单独查看目录。"
                  : "暂无匹配的教学资料。"}
              </p>
            )}
          </div>
        </>
      )}
    </details>
  );
}
