"use client";
import { useEffect, useState } from "react";
import { requestJson } from "@/lib/api-client";
import { Button } from "@/components/ui";
import IndependentPaperPanel, { type PickedPaperQuestion } from "@/features/questions/IndependentPaperPanel";
import PaperCatalogControls,{catalogReasons} from "@/features/questions/PaperCatalogControls";
import { QuestionEvidenceDrawer } from "@/features/questions/QuestionEvidenceDrawer";
import { initialPaperCatalogFilter,type PaperCatalogFilter,type PaperCatalogSummary,type CatalogItemStatus } from "@/lib/contracts/paper-catalog";

const tabs = ["正式题库", "待修复", "来源材料"];
const reasons: Record<string, string> = {
  FORMULA_PLACEHOLDER: "公式缺失",
  MISSING_ANSWER: "缺答案",
  IMAGE_REFS_MISMATCH: "图文不一致",
  IMAGE_RAW_ONLY_REF: "原文另有配图",
  SPLIT_NOT_DONE: "拆题未完成",
  ANSWER_MISSING_UNKNOWN_DOC: "来源待确认",
  ANALYSIS_MISSING_UNKNOWN_DOC: "缺解析",
};
type AnnotationItem = {
  id: string;
  dimension: string;
  tag: string;
  description: string | null;
  evidence: string | null;
  source: string;
  supersedesId: string | null;
};
type Item = {
  id: string;
  title?: string;
  no?: string;
  version?: string;
  revision?: number;
  raw?: string;
  shared?: string;
  stem?: string;
  options?: string[];
  answer?: string;
  analysis?: string;
  fileAssetId?: string;
  pageCount?: number | null;
  images?: { id: string }[];
  issues?: string[];
  annotations?: AnnotationItem[];
  catalog?: CatalogItemStatus;
};
type Result = { counts: number[]; total: number; items: Item[];summary?:PaperCatalogSummary };
const asset = (id: string) =>
  "/api/question-assets/" + encodeURIComponent(id) + "/content";
const api = "/api/questions/library";
const box =
  "w-full rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-900";
export default function Library() {
  const [tab, T] = useState(0),
    [q, Q] = useState(""),
    [offset, O] = useState(0),
    [tick, R] = useState(0);
  const [data, D] = useState<Result>(),
    [edit, E] = useState<Item>(),
    [msg, M] = useState(""),
    [busy, B] = useState(false);
  const [basket, S] = useState<PickedPaperQuestion[]>([]);
  const [scope,setScope]=useState<PaperCatalogFilter>(initialPaperCatalogFilter);
  useEffect(() => {
    const capability = new URLSearchParams(window.location.search).get("capability")?.trim();
    if (capability) setScope((current) => ({ ...current, capabilityTags: [capability] }));
  }, []);
  const [evidenceId,setEvidenceId]=useState<string|null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      const p = new URLSearchParams({
        view: ["ready", "pending", "materials"][tab],
        q,
        offset: String(offset),
      });
      if(tab===0){p.set("catalog","1");p.set("scope",JSON.stringify({...scope,searchText:q}));}
      requestJson<Result>(api + "?" + p)
        .then((r) => {
          if (live) D(r);
        })
        .catch(() => {
          if (live) M("读取失败，请刷新");
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tab, q, offset, tick,scope]);
  function refresh() {
    D(undefined);
    O(0);
    R((v) => v + 1);
  }
  async function save(form: FormData) {
    if (!edit || busy) return;
    B(true);
    try {
      await requestJson(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: form.get("action"),
          id: edit.id,
          revision: edit.revision,
          version: edit.version,
          stem: form.get("stem"),
          answer: form.get("answer"),
          analysis: form.get("analysis"),
          options: String(form.get("options"))
            .split("\n")
            .filter((s) => s.trim()),
        }),
      });
      M(
        form.get("action") === "save"
          ? "草稿已保留在待修复区"
          : "已保存到正式题库",
      );
      E(undefined);
      refresh();
    } catch (e) {
      M((e as Error).message);
    } finally {
      B(false);
    }
  }
  async function upload(file: File) {
    const body = new FormData();
    body.append("file", file);
    B(true);
    try {
      const res = await fetch("/api/questions/materials", {
        method: "POST",
        body,
      });
      if (!res.ok) throw Error("材料解析失败");
      const r = await res.json();
      M("材料已保存，可按题号收题");
      T(2);
      Q(r.material?.title || "");
      refresh();
    } catch (e) {
      M((e as Error).message);
    } finally {
      B(false);
    }
  }
  async function capture(id: string) {
    const no = window.prompt("输入原卷题号");
    if (!no) return;
    B(true);
    try {
      const r = await requestJson<{ status: string }>(
        "/api/questions/capture",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ materialId: id, questionNo: no }),
        },
      );
      M(
        r.status === "captured"
          ? "已收题"
          : "需要人工确认区域，可对照原件手动录入",
      );
      refresh();
    } catch (e) {
      M((e as Error).message);
    } finally {
      B(false);
    }
  }
  async function confirmAnnotation(questionId: string, annotationId: string) {
    if (busy) return;
    B(true);
    try {
      await requestJson(
        `/api/questions/${encodeURIComponent(questionId)}/annotations`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "confirm", annotationId }),
        },
      );
      M("标注已确认为教师版本");
      R((v) => v + 1);
    } catch (e) {
      M((e as Error).message);
    } finally {
      B(false);
    }
  }
  return (
    <main className="mx-auto max-w-5xl space-y-5 pb-12">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <a href="/questions" className="text-sm text-teal-700">
            ← 逐题作答表
          </a>
          <h1 className="mt-1 text-2xl font-semibold">题库管理</h1>
        </div>
        {!edit && (
          <div className="flex items-center gap-4">
            <label className="cursor-pointer text-sm text-teal-800">
              上传试卷
              <input
                className="sr-only"
                type="file"
                accept=".docx,.pdf,.png,.jpg,.jpeg,.webp"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void upload(f);
                  e.target.value = "";
                }}
              />
            </label>
            <Button
              onClick={() => {
                M("");
                E({ id: "" });
              }}
            >
              录入题目
            </Button>
          </div>
        )}
      </header>
      {evidenceId&&<QuestionEvidenceDrawer questionId={evidenceId} focusedResponseId={null} focusedStudentId={null} sessions={[]} activeSelectionRef={null} onClose={()=>setEvidenceId(null)}/>}
      {msg && (
        <div
          role="status"
          className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900"
        >
          {msg}
        </div>
      )}
      {edit ? (
        <form className="space-y-4" action={save}>
          <h2>
            {edit.title || "手动录入"} {edit.no}
          </h2>
          {edit.fileAssetId && (
            <a
              className="text-teal-700"
              href={asset(edit.fileAssetId)}
              target="_blank"
              rel="noreferrer"
            >
              查看原件
            </a>
          )}
          {edit.raw && (
            <details>
              <summary>展开原始题文</summary>
              <pre className="whitespace-pre-wrap">{edit.raw}</pre>
            </details>
          )}
          {edit.images?.map((im, i) => (
            <img key={i} className="max-h-52" src={asset(im.id)} alt="配图" />
          ))}
          {(["stem", "options", "answer", "analysis"] as const).map((k, i) => (
            <label className="block text-sm" key={k}>
              {["题干", "选项（每行一个）", "答案", "解析"][i]}
              <textarea
                className={box}
                rows={i === 0 ? 6 : 3}
                name={k}
                defaultValue={
                  k === "options" ? edit.options?.join("\n") : edit[k] || ""
                }
              />
            </label>
          ))}
          <div className="flex gap-3">
            <Button
              disabled={busy}
              type="button"
              variant="ghost"
              onClick={() => E(undefined)}
            >
              取消
            </Button>
            {edit.revision !== undefined && (
              <Button disabled={busy} type="submit" name="action" value="save">
                保存草稿
              </Button>
            )}
            <Button
              disabled={busy}
              type="submit"
              name="action"
              value={!edit.id ? "new" : edit.version ? "revise" : "publish"}
            >
              {edit.revision !== undefined
                ? "确认已核对，转入正式题库"
                : "保存题目"}
            </Button>
          </div>
        </form>
      ) : (
        <>
          <nav className="flex flex-wrap gap-2">
            {tabs.map((t, i) => (
              <button
                key={t}
                className={
                  "rounded-full px-4 py-2 text-sm " +
                  (tab === i
                    ? "bg-teal-800 text-white"
                    : "bg-slate-100 text-slate-700")
                }
                onClick={() => {
                  T(i);
                  Q("");
                  M("");
                  refresh();
                }}
              >
                {t} {data?.counts[i]}
              </button>
            ))}
          </nav>
          <input
            type="search"
            maxLength={200}
            className={box}
            value={q}
            placeholder={
              [
                "搜索题干、选项、答案、解析或来源",
                "搜索原文、草稿或问题代码",
                "搜索材料名称",
              ][tab]
            }
            onChange={(e) => {
              Q(e.target.value);
              O(0);
              D(undefined);
            }}
          />
          {tab === 1 && (
            <p className="text-sm">
              这里的题目不会出现在课堂选题中。对照原件补齐内容后再转入正式题库。
            </p>
          )}
          {tab===0&&<>
            <PaperCatalogControls summary={data?.summary} scope={{...scope,searchText:q}} onChange={next=>{setScope(next);O(0);D(undefined);}}/>
            <IndependentPaperPanel items={basket} setItems={S} searchText={q} catalogScope={{...scope,searchText:q}}/>
          </>}
          {!data ? (
            "加载中…"
          ) : (
            <>
              <div className="flex items-center justify-between text-sm">
                <span>
                  共 {data.total} 条 · 第 {1 + offset / 30} 页
                </span>
                <div className="flex gap-4">
                  <button disabled={!offset} onClick={() => O(offset - 30)}>
                    上一页
                  </button>
                  <button
                    disabled={offset + 30 >= data.total}
                    onClick={() => O(offset + 30)}
                  >
                    下一页
                  </button>
                </div>
              </div>
              {data.items.map((r) => (
                <article
                  key={r.id}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-slate-900"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="max-w-full break-words text-slate-600">
                      {r.title || "手动录入"} {r.no}
                      {tab === 2 &&
                        " · " +
                          (r.pageCount ? r.pageCount + " 页" : "页数未知")}
                    </span>
                    <div className="flex items-center gap-4 text-teal-800">
                      {r.fileAssetId && (
                        <a
                          target="_blank"
                          rel="noreferrer"
                          href={asset(r.fileAssetId)}
                        >
                          原件
                        </a>
                      )}
                      {tab === 0 && (
                        <label>
                          <input
                            type="checkbox"
                            checked={basket.some(i=>i.questionId===r.id)}
                            disabled={!r.version}
                            onChange={(e) =>
                              S(
                                e.target.checked && r.version
                                  ? [...basket, {questionId:r.id,versionId:r.version,stem:[r.shared,r.stem].filter(Boolean).join("\n")}]
                                  : basket.filter((i) => i.questionId !== r.id),
                              )
                            }
                          />{" "}
                          选题
                        </label>
                      )}
                      {tab === 2 ? (
                        <button disabled={busy} onClick={() => capture(r.id)}>
                          按题号收题
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            M("");
                            E(r);
                            window.scrollTo(0, 0);
                          }}
                        >
                          {tab === 1 ? "修复" : "修订"}
                        </button>
                      )}
                    </div>
                  </div>
                  {r.catalog&&<div className="space-y-1 text-xs text-slate-700">
                    <p>{r.catalog.usable?"当前范围可用":"尚不可正式交付"} · {r.catalog.verified?"先备/图意核实通过":"先备/图意待核实"} · {r.catalog.level}</p>
                    {r.catalog.reasons.length>0&&<p className="text-amber-800">{r.catalog.reasons.map(x=>catalogReasons[x]??x).join(" · ")}</p>}
                    <p>先备 {r.catalog.prerequisites.join("、")||"无已核实标签"} · 来源许可 {r.catalog.sourceScopes.join("、")||"未登记"}</p>
                    <p>实际使用 {r.catalog.actualUsage} 次 · 提交 {r.catalog.submitted} · 已评分 {r.catalog.graded} · 独立正确 {r.catalog.independentCorrect}/{r.catalog.graded} · 提示后正确 {r.catalog.promptedCorrect}/{r.catalog.graded}</p>
                    <button className="underline" onClick={()=>setEvidenceId(r.id)}>语义预览、版本与作答证据</button>
                  </div>}
                  {r.issues?.length ? (
                    <p className="text-sm text-amber-800">
                      {r.issues.map((i) => reasons[i] || i).join(" · ")}
                    </p>
                  ) : null}
                  {tab !== 2 && (
                    <>
                      <p className="whitespace-pre-wrap break-words">
                        {r.shared}{" "}
                        {r.stem?.replace(/!\[[^\]]*\]\([^)]+\)/g, "（见配图）")}
                      </p>
                      {r.options?.map((o, i) => <p key={i}>{o}</p>)}
                      <div className="flex flex-wrap gap-2">
                        {r.images?.map((im, i) => (
                          <img
                            loading="lazy"
                            className="max-h-48 max-w-full"
                            key={i}
                            alt="配图"
                            src={asset(im.id)}
                          />
                        ))}
                      </div>
                      {tab === 0 && r.annotations && r.annotations.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {r.annotations.map((ann) => (
                            <span
                              key={ann.id}
                              title={
                                [
                                  ann.description,
                                  ann.evidence ? `依据：${ann.evidence}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ") || undefined
                              }
                              className={
                                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs " +
                                (ann.source === "teacher"
                                  ? "border-teal-200 bg-teal-50 text-teal-800"
                                  : "border-amber-200 bg-amber-50 text-amber-800")
                              }
                            >
                              <span>
                                {ann.dimension}: {ann.tag}
                              </span>
                              <span className="opacity-75">
                                {ann.source === "teacher"
                                  ? "教师已确认"
                                  : "AI候选"}
                              </span>
                              {ann.source === "ai" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void confirmAnnotation(r.id, ann.id)
                                  }
                                  className="rounded bg-amber-200/70 px-1.5 py-0.5 text-xs font-medium text-amber-950 hover:bg-amber-300/80 disabled:opacity-50"
                                >
                                  确认
                                </button>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                      <details className="text-sm">
                        <summary className="cursor-pointer text-teal-800">
                          答案与解析
                        </summary>
                        <p className="mt-2 whitespace-pre-wrap">
                          {r.answer || "待补"}
                        </p>
                        <p className="whitespace-pre-wrap">
                          {r.analysis || "解析待补"}
                        </p>
                      </details>
                    </>
                  )}
                </article>
              ))}
            </>
          )}
        </>
      )}
    </main>
  );
}
