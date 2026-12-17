"use client";
import {TagReview} from "./TagReview";
import {BankPlanning} from "./BankPlanning";
import {TeachingDocuments} from "@/features/teaching/TeachingDocuments";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, FilePlus2, FileText, ListChecks, Pencil, Plus, Search, ShoppingBasket, Upload, X } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { initialPaperCatalogFilter, PaperCatalogFilterSchema, type CatalogItemStatus, type PaperCatalogFilter, type PaperCatalogSummary } from "@/lib/contracts/paper-catalog";
import type { PrerequisiteVerificationTier, SemanticIRResult } from "@/lib/question-bank/semantic-ir";
import IndependentPaperPanel, { type PickedPaperQuestion } from "./IndependentPaperPanel";
import PaperCatalogControls, { KnowledgeTree, catalogReasons, leafTag, sourceScopeLabel } from "./PaperCatalogControls";
import PaperCatalogOverview, { PaperCatalogMetrics } from "./PaperCatalogOverview";
import QuestionAreaHeader, { type QuestionAreaView } from "./QuestionAreaHeader";
import { QuestionAssetImage, QuestionContent, QuestionText } from "./QuestionContent";
import { QuestionEvidenceDrawer } from "./QuestionEvidenceDrawer";
import QuestionIntakeReview from "./QuestionIntakeReview";
import {NetworkFilters,EditLinks,toggleTerm} from "./QuestionNetwork";
import type {Term} from "@/lib/contracts/question-network";
import styles from "./QuestionArea.module.css";

type Annotation = { id: string; dimension: string; tag: string; description: string | null; evidence: string | null; source: string };
type Item = {
  id: string;
  title?: string;
  sourceKind?:string;
  no?: string;
  version?: string;
  versionNumber?: number;
  revision?: number;
  raw?: string;
  shared?: string | null;
  stem?: string;
  options?: string[];
  answer?: string | null;
  analysis?: string | null;
  fileAssetId?: string | null;
  pageCount?: number | null;
  images?: { id: string }[];
  issues?: string[];
  annotations?: Annotation[];
  catalog?: CatalogItemStatus;
  semantic?: Pick<SemanticIRResult, "blocks" | "contentGaps">;
  verificationTier?: PrerequisiteVerificationTier;
};
type Result = { counts: number[]; total: number; items: Item[]; summary?: PaperCatalogSummary };
type RequestState = { key: string; result: Result; error?: undefined } | { key: string; result?: undefined; error: string };
type LibraryView = Exclude<QuestionAreaView, "matrix">;
type MaintenanceView = "pending" | "materials";
const asset = (id: string) => `/api/question-assets/${encodeURIComponent(id)}/content`;
const api = "/api/questions/library";
const pageSize = 30;
const issueLabels: Record<string, string> = {
  FORMULA_PLACEHOLDER: "公式缺失", MISSING_ANSWER: "缺答案", IMAGE_REFS_MISMATCH: "图文不一致",
  IMAGE_RAW_ONLY_REF: "原文另有配图", SPLIT_NOT_DONE: "拆题未完成", ANSWER_MISSING_UNKNOWN_DOC: "来源待确认", ANALYSIS_MISSING_UNKNOWN_DOC: "缺解析",
};
const tierLabels: Record<PrerequisiteVerificationTier, string> = { unverified: "先备待核实", ai_checked: "AI 已检查先备", teacher_verified: "教师已核实先备" };

function libraryLocation(params: URLSearchParams) {
  let initialScope = initialPaperCatalogFilter;
  try {
    const value = params.get("filters");
    const scope = PaperCatalogFilterSchema.safeParse(value ? JSON.parse(value) : {
      capabilityTags: params.getAll("capability").filter(Boolean),
      searchText: params.get("q") ?? "",
    });
    if (scope.success) initialScope = scope.data;
  } catch {
    // A malformed bookmarked filter falls back to the default catalog view.
  }
  const rawView = params.get("view");
  const view: LibraryView = rawView === "assets" || rawView === "maintenance" ? rawView : "browse";
  const matrixQuery = params.get("matrix");
  const offset = Number(params.get("offset"));
  return {
    initialScope,
    view,
    requestedBasket: params.get("basketRevisionId") ?? "",
    requestedPaper: params.get("paperRevisionId") ?? "",
    matrixHref: matrixQuery ? `/questions?${new URLSearchParams(matrixQuery)}` : "/questions",
    offset: Number.isSafeInteger(offset) && offset > 0 && offset % pageSize === 0 ? offset : 0,
  };
}

function QuestionCard({ basket,onTag,onSimilar,refresh,item, pickedVersion, onToggle, onEvidence, onEdit, onConfirmTag, busy }: {
  basket:PickedPaperQuestion[];onTag:(t:Term)=>void;onSimilar:()=>void;refresh:()=>void;
  item: Item;
  pickedVersion: string | undefined;
  onToggle: () => void;
  onEvidence: () => void;
  onEdit: () => void;
  onConfirmTag: (id: string) => void;
  busy: boolean;
}) {
  const status = item.catalog;
  const annotations = item.annotations ?? [];
  const ordinaryTags = annotations.filter((row) => !["image_semantics","prerequisite_check"].includes(row.dimension));
  const stemBlocks = item.semantic?.blocks.filter((block) => block.kind === "image_ref" || ["shared_stem", "stem", "options"].includes(block.sourcePart));
  const answerBlocks = item.semantic?.blocks.filter((block) => block.kind !== "image_ref" && ["answer", "analysis"].includes(block.sourcePart));
  return <article className={styles.question}>
    <header className={styles.questionTop}>
      <div className={styles.questionSource} title={item.title ?? "手动录入"}>
        <FileText size={13} aria-hidden="true" /><span>{item.title ?? "手动录入"}{item.no ? ` · 第 ${item.no} 题` : ""}</span>
        {item.versionNumber !== undefined && <span className={styles.tag}>v{item.versionNumber}</span>}
      </div>
      {status && <span className={styles.state} data-tone={status.usable ? "ready" : "pending"} title={status.reasons.map((reason) => catalogReasons[reason] ?? reason).join(" · ") || "当前教学范围可用"}>
        {status.usable && <CircleCheck size={12} aria-hidden="true" />}{status.usable ? "范围可用" : "组卷待核对"}
      </span>}
    </header>
    <div className={styles.questionBody}>
      <div className={styles.paperText}>
        {stemBlocks?.length ? <QuestionContent catalog ir={{ blocks: stemBlocks, contentGaps: item.semantic?.contentGaps ?? [] }} />
          : <p>{item.version ? "当前版本缺少可显示题面" : "暂无题面版本"}</p>}
      </div>
      {ordinaryTags.length > 0 && <div className={`${styles.tagList} ${styles.bodyTags}`}>
        {ordinaryTags.map((tag) => <button type="button" onClick={()=>onTag(tag)} className={styles.tag} key={tag.id} data-type={tag.dimension} title={`${tag.tag} · ${tag.source === "teacher" ? "教师确认" : tag.source === "ai" ? "AI 候选" : "课堂标注"}`}>
          {tag.source === "teacher" && <Check size={10} aria-hidden="true" />}{leafTag(tag.tag)}
        </button>)}

      </div>}
    </div>
    <div className={styles.questionDrawer}>
      <details>
        <summary className={styles.quiet}><ChevronRight size={13} aria-hidden="true" />答案、解析与教学信息</summary>
        <div className={styles.paperText}>
          {answerBlocks?.length ? <QuestionContent catalog ir={{ blocks: answerBlocks, contentGaps: [] }} /> : <p className={styles.muted}>答案及解析待补</p>}
          {answerBlocks?.length && !item.analysis?.trim() ? <p className={styles.muted}>解析待补</p> : null}
        </div>
        {status && <dl className={styles.factGrid}>
          <dt>先备与图意</dt><dd>{item.verificationTier ? tierLabels[item.verificationTier] : "待核实"}{status.level ? ` · ${status.level}` : ""}</dd>
          {status.reasons.length > 0 && <><dt>组卷待办</dt><dd className={styles.gold}>{status.reasons.map((reason) => catalogReasons[reason] ?? reason).join("、")}</dd></>}
          <dt>已核实先备</dt><dd>{status.prerequisites.join("、") || "暂无标签"}</dd>
          <dt>来源许可</dt><dd>{status.sourceScopes.map(sourceScopeLabel).join("、") || "未登记"}</dd>
          <dt>实际使用</dt><dd>{status.actualUsage} 次 · {status.submitted} 次提交 · {status.graded} 次已评分</dd>
          <dt>已评分作答</dt><dd>独立正确 {status.independentCorrect}/{status.graded} · 提示后正确 {status.promptedCorrect}/{status.graded}</dd>
        </dl>}
        {annotations.length > 0 && <div className={styles.tagList}>{annotations.map((tag) => <span className={styles.tag} key={tag.id} data-type={tag.dimension} title={[tag.description, tag.evidence].filter(Boolean).join(" · ")}>
          {tag.tag} · {tag.source === "teacher" ? "教师确认" : tag.source === "ai" ? "AI 候选" : "课堂标注"}
          {tag.source === "ai" && <button type="button" className={styles.iconButton} aria-label={`确认标注 ${tag.tag}`} disabled={busy} onClick={() => onConfirmTag(tag.id)}><Check size={12} aria-hidden="true" /></button>}
        </span>)}</div>}
        <div className={styles.buttonRow}>
          {item.fileAssetId && <a className={styles.quiet} href={asset(item.fileAssetId)} target="_blank" rel="noreferrer">查看原件</a>}
          <button type="button" className={styles.quiet} onClick={onEdit}><Pencil size={13} aria-hidden="true" />修订题目</button>
        </div>
      </details>
    </div>
    {item.version&&<EditLinks basket={basket} id={item.id} version={item.version} refresh={refresh}/>}
    <footer className={styles.questionFoot}>
      <button type="button" className={styles.quiet} onClick={onSimilar}>找相似题</button>
      <button type="button" className={styles.quiet} onClick={onEvidence}><ListChecks size={14} aria-hidden="true" />版本与作答证据</button>
      <button type="button" className={pickedVersion ? styles.button : styles.primary} disabled={!item.version && !pickedVersion} aria-pressed={Boolean(pickedVersion)} onClick={onToggle}>
        {pickedVersion ? <Check size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}{pickedVersion && pickedVersion !== item.version ? "已选固定版本" : pickedVersion ? "已加入题篮" : "加入题篮"}
      </button>
    </footer>
  </article>;
}

export default function PaperLibrary({ initialQuery }: { initialQuery: string }) {
  const [starting] = useState(() => libraryLocation(new URLSearchParams(initialQuery)));
  const [view, setView] = useState<LibraryView>(starting.view);
  const [maintenanceView, setMaintenanceView] = useState<MaintenanceView>("pending");
  const [maintenanceSearch, setMaintenanceSearch] = useState("");
  const [reviewMaterialId, setReviewMaterialId] = useState<string | null>(null);
  const [offset, setOffset] = useState(starting.offset);
  const [maintenanceOffset, setMaintenanceOffset] = useState(0);
  const [scope, setScope] = useState<PaperCatalogFilter>(starting.initialScope);
  const [summary, setSummary] = useState<PaperCatalogSummary>();
  const [response, setResponse] = useState<RequestState>();
  const [tick, setTick] = useState(0);
  const [basket, setBasket] = useState<PickedPaperQuestion[]>([]);
  const [basketDisplay, setBasketDisplay] = useState<"auto" | "open" | "closed">(starting.requestedBasket || starting.requestedPaper ? "open" : "auto");
  const [editing, setEditing] = useState<Item>();
  const [evidenceId, setEvidenceId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const editHeading = useRef<HTMLHeadingElement>(null);
  const maintenance = view === "maintenance";
  const currentOffset = maintenance ? maintenanceOffset : offset;
  const params = new URLSearchParams({ view: maintenance ? maintenanceView : "ready", offset: String(currentOffset) });
  if (maintenance) params.set("q", maintenanceSearch);
  else { params.set("catalog", "1"); params.set("scope", JSON.stringify(view==="assets"?{...scope,network:undefined}:scope)); }
  const fetchUrl = `${api}?${params}`;
  const key = `${tick}:${fetchUrl}`;
  const data = response?.key === key ? response.result : undefined;
  const error = response?.key === key ? response.error : undefined;
  const catalogSummary = data?.summary ?? summary;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void requestJson<Result>(fetchUrl, { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        setResponse({ key, result });
        if (result.summary) setSummary(result.summary);
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setResponse({ key, error: failure instanceof Error ? failure.message : "读取题库失败" });
      });
    }, 160);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [fetchUrl, key]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (view === "browse") url.searchParams.delete("view");
    else url.searchParams.set("view", view);
    if (JSON.stringify(scope) === JSON.stringify(initialPaperCatalogFilter)) url.searchParams.delete("filters");
    else url.searchParams.set("filters", JSON.stringify(scope));
    url.searchParams.delete("capability");
    url.searchParams.delete("q");
    if (offset) url.searchParams.set("offset", String(offset));
    else url.searchParams.delete("offset");
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [offset, scope, view]);

  useEffect(() => { if (editing) editHeading.current?.focus(); }, [editing]);

  function refresh() { setTick((value) => value + 1); }
  function changeView(next: LibraryView) { setView(next); setEditing(undefined); setReviewMaterialId(null); setMessage(""); }
  function changeScope(next: PaperCatalogFilter) { setScope(next); setOffset(0); }

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch (failure) { setMessage(failure instanceof Error ? failure.message : "操作未完成"); }
    finally { setBusy(false); }
  }

  async function save(form: FormData) {
    if (!editing) return;
    await perform(async () => {
      const action = form.get("action");
      await requestJson(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        action, id: editing.id, revision: editing.revision, version: editing.version,
        stem: form.get("stem"), answer: form.get("answer"), analysis: form.get("analysis"),
        options: String(form.get("options")).split("\n").filter((line) => line.trim()),
      }) });
      setEditing(undefined);
      setMessage(action === "save" ? "草稿已保留在待修复区" : "已保存到正式题库");
      refresh();
    });
  }

  async function upload(file: File) {
    await perform(async () => {
      const body = new FormData();
      body.append("file", file);
      const result = await requestJson<{ archive?:boolean;added?:number;total?:number;material?: { id: string; title?: string } }>("/api/questions/materials", { method: "POST", body });
      if(result.archive){
        setView("maintenance");setMaintenanceView("pending");setMaintenanceOffset(0);
        setMaintenanceSearch(result.material?.title??"");setReviewMaterialId(null);
        setMessage("网页共 "+result.total+" 题，新收 "+result.added+" 题。只保存题目摘录，答案、图像与公式请逐题核实。");
        refresh();return;
      }
      setView("maintenance"); setMaintenanceView("materials"); setMaintenanceOffset(0);
      setMaintenanceSearch(result.material?.title || "");
      setReviewMaterialId(result.material?.id ?? null);
      setMessage("材料已保存，请集中核对题目候选");
      refresh();
    });
  }

  async function confirmAnnotation(questionId: string, annotationId: string) {
    await perform(async () => {
      await requestJson(`/api/questions/${encodeURIComponent(questionId)}/annotations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "confirm", annotationId }),
      });
      setMessage("标注已确认为教师版本");
      refresh();
    });
  }

  const paging = data && data.total > pageSize && <div className={styles.pagination} aria-label="题库分页">
    <button type="button" className={styles.iconButton} aria-label="上一页" disabled={!currentOffset} onClick={() => (maintenance ? setMaintenanceOffset : setOffset)(currentOffset - pageSize)}><ChevronLeft size={16} aria-hidden="true" /></button>
    <span>{currentOffset / pageSize + 1} / {Math.ceil(data.total / pageSize)}</span>
    <button type="button" className={styles.iconButton} aria-label="下一页" disabled={currentOffset + pageSize >= data.total} onClick={() => (maintenance ? setMaintenanceOffset : setOffset)(currentOffset + pageSize)}><ChevronRight size={16} aria-hidden="true" /></button>
  </div>;
  const loading = !data && !error && <div className={styles.empty} role="status">正在读取{maintenance ? "材料" : "题目"}…</div>;
  const failed = error && <div className={styles.empty} role="alert"><strong>{error}</strong><button className={styles.button} type="button" onClick={refresh}>重新读取</button></div>;

  return <div className={styles.area}>
    <QuestionAreaHeader view={view} matrixHref={starting.matrixHref} onViewChange={changeView} actions={maintenance ? <>
      <label className={styles.button}><Upload size={14} aria-hidden="true" />导入试卷、讲义或网页<input className="sr-only" type="file" accept=".webarchive,.docx,.pdf,.png,.jpg,.jpeg,.webp" disabled={busy} onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void upload(file);
        event.target.value = "";
      }} /></label>
      <button type="button" className={styles.primary} onClick={() => setEditing({ id: "" })}><FilePlus2 size={14} aria-hidden="true" />录入题目</button>
    </> : <>
      <button type="button" className={styles.primary} aria-controls="independent-paper-basket" onClick={() => {
        if (view !== "browse" || editing) { changeView("browse"); setBasketDisplay("open"); }
        else setBasketDisplay((value) => value === "open" ? "closed" : "open");
      }}><ShoppingBasket size={15} aria-hidden="true" />题篮 <span className={styles.tag}>{basket.length}</span></button>
    </>} />
    {message && <p role="status" className={styles.notice}>{message}</p>}
    {!editing && view==="browse" && <TeachingDocuments basket={basket} />}
    {!editing && !maintenance && <PaperCatalogMetrics summary={catalogSummary} refreshing={!data} />}
    {editing && <form className={styles.editor} action={save}>
      <div className={styles.assetHeading}><h2 ref={editHeading} tabIndex={-1}>{editing.title || (editing.id ? "修订题目" : "手动录入题目")}{editing.no ? ` · 第 ${editing.no} 题` : ""}</h2><button type="button" className={styles.iconButton} aria-label="关闭题目编辑" onClick={() => setEditing(undefined)}><X size={16} aria-hidden="true" /></button></div>
      {editing.fileAssetId && <a className={styles.quiet} href={asset(editing.fileAssetId)} target="_blank" rel="noreferrer">查看原件</a>}
      {editing.raw && <details><summary>展开原始题文</summary><pre className="whitespace-pre-wrap">{editing.raw}</pre></details>}
      {editing.images?.map((image) => <QuestionAssetImage key={image.id} id={image.id} alt="题目配图" />)}
      {(["stem", "options", "answer", "analysis"] as const).map((name, index) => <label key={name}>
        {["题干", "选项（每行一个）", "答案", "解析"][index]}<textarea className={styles.field} name={name} rows={index === 0 ? 6 : 3} defaultValue={name === "options" ? editing.options?.join("\n") : editing[name] ?? ""} />
      </label>)}
      <div className={styles.buttonRow}>
        <button type="button" className={styles.button} onClick={() => setEditing(undefined)} disabled={busy}>取消</button>
        {editing.revision !== undefined && <button type="submit" className={styles.button} name="action" value="save" disabled={busy}>保存草稿</button>}
        <button type="submit" className={styles.primary} name="action" value={!editing.id ? "new" : editing.version ? "revise" : "publish"} disabled={busy}>{editing.revision !== undefined ? "确认已核对，转入正式题库" : "保存题目"}</button>
      </div>
    </form>}
    {!editing && view === "assets" && (error ? failed : <PaperCatalogOverview summary={catalogSummary} onSelect={(knowledge, capability) => {
      changeScope({ ...initialPaperCatalogFilter, focusTags: [knowledge], capabilityTags: [capability] });
      changeView("browse");
    }} />)}
    <div hidden={view !== "browse" || Boolean(editing)}>
      <div className={styles.workspace} data-basket={basketDisplay}>
        <KnowledgeTree summary={catalogSummary} scope={scope} onChange={changeScope} />
        <section className={styles.list} aria-label="选题结果">
          <PaperCatalogControls summary={catalogSummary} scope={scope} onChange={changeScope} />
          <TagReview refresh={refresh}/>
          <BankPlanning items={basket} refresh={refresh}/>
          <NetworkFilters filter={scope.network??{}} epoch={tick} refresh={refresh} apply={network=>changeScope({...scope,network:Object.keys(network).length?network:undefined})}/>
          <div className={styles.resultBar}><h2>选题结果</h2><p>{data ? `${data.total.toLocaleString("zh-CN")} 道题` : ""}</p></div>
          {!maintenance && <>{loading}{failed}
            {data && data.items.length === 0 && <div className={`${styles.question} ${styles.empty}`}><BookOpen size={23} aria-hidden="true" /><strong>{offset ? "这一页已无题目" : "当前范围没有题目"}</strong><p>{offset ? "返回第一页查看筛选结果" : "试试调整搜索或教学筛选"}</p>{offset > 0 && <button className={styles.button} type="button" onClick={() => setOffset(0)}>返回第一页</button>}</div>}
            {data?.items.map((item) => <QuestionCard basket={basket} refresh={refresh} onSimilar={()=>changeScope({...scope,network:{...scope.network,similarTo:item.id}})}
              onTag={t=>{const network=toggleTerm(scope.network??{},t);if((network.terms?.length??0)<=12)changeScope({...scope,network})}} key={`${item.id}:${item.version ?? ""}`} item={item} busy={busy} pickedVersion={basket.find((pick) => pick.questionId === item.id)?.versionId}
              onToggle={() => {
                setBasket((current) => current.some((pick) => pick.questionId === item.id) ? current.filter((pick) => pick.questionId !== item.id) : item.version ? [...current, {
                  questionId: item.id, versionId: item.version, versionNumber: item.versionNumber,
                  stem: [item.shared, item.stem].filter(Boolean).join("\n"),
                  scopeWarnings: item.catalog?.reasons.map((reason) => catalogReasons[reason] ?? reason),
                }] : current);
                if (basketDisplay === "closed") setBasketDisplay("auto");
              }} onEvidence={() => setEvidenceId(item.id)} onEdit={() => setEditing(item)} onConfirmTag={(id) => { void confirmAnnotation(item.id, id); }} />)}
            {paging}
          </>}
        </section>
        <aside className={styles.basketColumn} aria-label="独立组卷">
          <IndependentPaperPanel items={basket} setItems={setBasket} catalogScope={scope} initialBasket={starting.requestedBasket} initialPaper={starting.requestedPaper} onClose={() => setBasketDisplay("closed")} />
        </aside>
      </div>
    </div>
    {!editing && maintenance && (reviewMaterialId ? <QuestionIntakeReview materialId={reviewMaterialId} onClose={() => setReviewMaterialId(null)} onCaptured={refresh} /> : <section className={styles.maintenance} aria-label="题库维护">
      <div className={styles.maintenanceTabs}>
        {(["pending", "materials"] as const).map((id) => <button key={id} type="button" className={styles.button} aria-pressed={maintenanceView === id} onClick={() => { setMaintenanceView(id); setMaintenanceSearch(""); setMaintenanceOffset(0); }}>
          {id === "pending" ? "待修复" : "来源材料"}{(data ?? response?.result)?.counts[id === "pending" ? 1 : 2] !== undefined && <span className={styles.tag}>{(data ?? response?.result)?.counts[id === "pending" ? 1 : 2]}</span>}
        </button>)}
      </div>
      <label className={styles.search}><Search size={15} aria-hidden="true" /><input type="search" aria-label={maintenanceView === "pending" ? "搜索待修复题" : "搜索材料"} maxLength={200} value={maintenanceSearch} placeholder={maintenanceView === "pending" ? "搜索原文、草稿或缺口" : "搜索材料名称"} onChange={(event) => { setMaintenanceOffset(0); setMaintenanceSearch(event.target.value); }} /></label>
      {loading}{failed}
      {data?.items.length === 0 && <div className={styles.empty}>当前没有{maintenanceView === "pending" ? "待修复题目" : "来源材料"}</div>}
      {data?.items.map((item) => <article key={item.id} className={styles.question}>
        <header className={styles.questionTop}><div className={styles.questionSource}><FileText size={15} aria-hidden="true" /><span>{item.title || "未命名材料"}{item.no ? ` · 第 ${item.no} 题` : ""}</span></div>
          {maintenanceView === "materials" && <span className={styles.tag}>{item.pageCount ? `${item.pageCount} 页` : "页数未知"}</span>}
        </header>
        {maintenanceView === "pending" && <div className={styles.questionBody}>
          {item.issues?.length ? <p className={styles.gold}>{item.issues.map((issue) => issueLabels[issue] ?? issue).join(" · ")}</p> : null}
          {item.stem && <div className={styles.paperText}><QuestionText part="stem" text={item.stem} /></div>}
          <details><summary className={styles.quiet}><ChevronDown size={13} aria-hidden="true" />答案与原始配图</summary>
            {item.options?.map((option, index) => <p key={`${index}:${option}`}>{option}</p>)}
            <p>{item.answer || "答案待补"}</p><p>{item.analysis || "解析待补"}</p>
            {item.images?.map((image) => <QuestionAssetImage key={image.id} id={image.id} alt="题目配图" />)}
          </details>
        </div>}
        <footer className={styles.questionFoot}>
          {item.fileAssetId ? <a className={styles.quiet} href={asset(item.fileAssetId)} target="_blank" rel="noreferrer">查看原件</a> : <span />}
          {maintenanceView === "materials" && item.sourceKind==="webarchive" ? <button className={styles.button} onClick={()=>{setMaintenanceView("pending");setMaintenanceOffset(0);setMaintenanceSearch(item.title??"")}}>核对网页摘录</button> : maintenanceView === "materials" ? <button type="button" className={styles.primary} disabled={busy} onClick={() => setReviewMaterialId(item.id)}>核对收题候选</button> : <button type="button" className={styles.primary} onClick={() => setEditing(item)}><Pencil size={13} aria-hidden="true" />修复题目</button>}
        </footer>
      </article>)}
      {paging}
    </section>)}
    {evidenceId && <QuestionEvidenceDrawer questionId={evidenceId} focusedResponseId={null} focusedStudentId={null} sessions={[]} activeSelectionRef={null} onClose={() => setEvidenceId(null)} />}
  </div>;
}
