"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Check, ExternalLink, FileQuestion, TriangleAlert } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import styles from "./QuestionArea.module.css";

type Candidate = {
  questionNo: string;
  rawLabel: string;
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
  pageStart: number;
  pageEnd: number;
  hasCrossPage: boolean;
  diagramRefs: string[];
  visualCount?: number;
  requiresManualCrop?: boolean;
  regions: Array<{ page?: number; x: number; y: number; w: number; h: number }>;
};
type ReviewData = {
  material: { id: string; title: string; fileAssetId: string | null; pageCount: number; sourceKind: string };
  questions: Candidate[];
  pages: Array<{ pageNumber: number; width: number; height: number }>;
  pageRasterAssetIds: string[];
  manualRegionReason: string | null;
  capturedQuestionNos: string[];
};

const asset = (id: string) => `/api/question-assets/${encodeURIComponent(id)}/content`;

function candidateNotes(question: Candidate, data: ReviewData): string[] {
  const notes: string[] = [];
  if (!question.stemText.trim()) notes.push("题干未识别");
  if (!question.answerText?.trim()) notes.push("答案待补");
  if ((question.answerText?.length ?? 0) > 80) notes.push("答案可能混入讲解，请核对");
  if (question.hasCrossPage) notes.push("题面跨页");
  if (question.diagramRefs.length) notes.push("图表需核对");
  if (question.visualCount) notes.push("题面含图表，核对蓝框范围");
  if (question.requiresManualCrop) notes.push("题面与答案同一行，需人工裁剪");
  for (let page = question.pageStart; page <= question.pageEnd; page++) {
    if (!data.pageRasterAssetIds[page - 1]) { notes.push(`第 ${page} 页缺页图`); break; }
  }
  return notes;
}

export default function QuestionIntakeReview({ materialId, onClose, onCaptured }: {
  materialId: string;
  onClose: () => void;
  onCaptured: () => void;
}) {
  const [data, setData] = useState<ReviewData>();
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [manualNo, setManualNo] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<ReviewData>(`/api/questions/materials/${encodeURIComponent(materialId)}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) { setData(result); setSelected(0); setError(""); } })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "候选读取失败"); });
    return () => controller.abort();
  }, [materialId, reloadKey]);

  async function reparse() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await requestJson<{ questionCount: number }>(`/api/questions/materials/${encodeURIComponent(materialId)}`, { method: "POST" });
      setReloadKey((value) => value + 1);
      setMessage(`已重新识别 ${result.questionCount} 个候选，请逐题核对`);
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : "重新识别未完成");
    } finally {
      setBusy(false);
    }
  }

  async function confirm(form: FormData) {
    if (!data || busy) return;
    const question = data.questions[selected];
    if (!question) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await requestJson<{ status: string; reason?: string }>("/api/questions/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          materialId,
          questionNo: question.questionNo,
          stemOverride: String(form.get("stem") ?? ""),
          optionsOverride: String(form.get("options") ?? "").split("\n").map((line) => line.trim()).filter(Boolean),
          answerOverride: String(form.get("answer") ?? "").trim() || null,
          analysisOverride: String(form.get("analysis") ?? "").trim() || null,
        }),
      });
      if (result.status === "captured") {
        setData((current) => current && ({ ...current, capturedQuestionNos: [...current.capturedQuestionNos, question.questionNo] }));
        setMessage("已收题；正式选题仍需核对先备与图意");
        onCaptured();
      } else {
        setMessage(result.reason || "已保留待补草稿，请补齐原页或图表");
      }
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : "收题未完成");
    } finally {
      setBusy(false);
    }
  }

  async function startManualCapture(form: FormData) {
    const no = String(form.get("questionNo") ?? "").trim();
    if (!no || busy) return;
    setBusy(true);
    try {
      const result = await requestJson<{ status: string; reason?: string }>("/api/questions/capture", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ materialId, questionNo: no, forceManualRegion: true }),
      });
      setManualNo("");
      setMessage(result.reason || "已保留人工定位草稿，可在待修复区继续处理");
      onCaptured();
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : "人工收题未开始");
    } finally {
      setBusy(false);
    }
  }

  const question = data?.questions[selected];
  const notes = data && question ? candidateNotes(question, data) : [];
  const original = data?.material.fileAssetId ? asset(data.material.fileAssetId) : "";
  const captured = Boolean(question && data?.capturedQuestionNos.includes(question.questionNo));

  return <section className={styles.intakeReview} aria-label="集中核对收题候选">
    <header className={styles.intakeHeader}>
      <button type="button" className={styles.quiet} onClick={onClose}><ArrowLeft size={15} />返回来源材料</button>
      <div><h2>{data?.material.title ?? "收题候选"}</h2><p>{data ? `${data.questions.length} 个待核候选 · ${data.capturedQuestionNos.length} 个已收题` : "正在读取候选…"}</p></div>
      {data?.material.sourceKind === "pdf" && <button type="button" className={styles.button} disabled={busy} onClick={() => void reparse()}>{busy ? "正在识别…" : "重新识别"}</button>}
    </header>
    {data?.questions.length && data.manualRegionReason ? <p role="status">{data.manualRegionReason}</p>:null}
    {error && <p role="alert" className={styles.gold}>{error}</p>}
    {data && data.questions.length === 0 && <div className={styles.empty}>
      <p>未找到明确题目。原件已保留，可按原卷题号建立待定位草稿。</p>
      <form action={startManualCapture} className={styles.intakeManualForm}>
        <input name="questionNo" aria-label="原卷题号" placeholder="原卷题号" value={manualNo} onChange={(event) => setManualNo(event.target.value)} required />
        <button type="submit" className={styles.primary} disabled={busy}>建立待定位草稿</button>
      </form>
    </div>}
    {data && data.questions.length > 0 && <div className={styles.intakeLayout}>
      <nav className={styles.intakeList} aria-label="题目候选">
        {data.questions.map((item, index) => {
          const issues = candidateNotes(item, data);
          const isCaptured = data.capturedQuestionNos.includes(item.questionNo);
          return <button key={`${item.questionNo}:${index}`} type="button" aria-current={selected === index ? "true" : undefined} onClick={() => { setSelected(index); setMessage(""); }}>
            <span>{isCaptured ? <Check size={13} /> : issues.length ? <TriangleAlert size={13} /> : <FileQuestion size={13} />}{item.questionNo}</span>
            <small>第 {item.pageStart}{item.pageEnd > item.pageStart ? `–${item.pageEnd}` : ""} 页 · {isCaptured ? "已收题" : issues.length ? issues[0] : "待核对"}</small>
          </button>;
        })}
      </nav>
      {question && <div className={styles.intakeMain}>
        <div className={styles.intakeSourceBar}><strong>{question.rawLabel} · 原件第 {question.pageStart} 页</strong><span><button type="button" className={styles.quiet} onClick={() => setZoomed((value) => !value)}>{zoomed ? "适合宽度" : "原尺寸放大"}</button>{original && <a href={`${original}#page=${question.pageStart}`} target="_blank" rel="noreferrer">打开原页 <ExternalLink size={13} /></a>}</span></div>
        <div className={styles.intakePageViewer} data-zoom={zoomed} aria-label="原页对照">
          {Array.from({ length: question.pageEnd - question.pageStart + 1 }, (_, offset) => question.pageStart + offset).map((page) => {
            const raster = data.pageRasterAssetIds[page - 1];
            const size = data.pages.find((item) => item.pageNumber === page);
            return <div key={page} className={styles.intakePage}>
              <span>原件第 {page} 页</span>
              {raster ? <div className={styles.intakePageCanvas}>
                <img src={asset(raster)} alt={`原件第 ${page} 页，供核对题目范围`} />
                {size && question.regions.filter((region) => (region.page ?? question.pageStart) === page).map((region, index) => <span key={index} className={styles.intakeCropOutline} title="预计保存为题面图的范围" style={{
                  left: `${region.x / size.width * 100}%`, top: `${region.y / size.height * 100}%`,
                  width: `${region.w / size.width * 100}%`, height: `${region.h / size.height * 100}%`,
                }} />)}
              </div> : <p>本页图片待补。可通过上方链接查看 PDF 原件。</p>}
            </div>;
          })}
        </div>
        <div className={styles.intakeReviewBody}>
          {notes.length > 0 && <div className={styles.intakeWarnings}>{notes.map((note) => <span key={note}><TriangleAlert size={12} />{note}</span>)}</div>}
          <form key={`${materialId}:${reloadKey}:${selected}`} action={confirm} className={styles.intakeForm}>
            <label>题干<textarea name="stem" rows={5} defaultValue={question.stemText} required /></label>
            <label>选项（每行一个）<textarea name="options" rows={Math.max(2, question.options.length)} defaultValue={question.options.join("\n")} /></label>
            <div className={styles.intakeFields}><label>答案<textarea name="answer" rows={3} defaultValue={question.answerText ?? ""} /></label><label>解析<textarea name="analysis" rows={3} defaultValue={question.analysisText ?? ""} /></label></div>
            <label className={styles.intakeConfirm}><input type="checkbox" name="verified" required />我已对照原页核对题干、答案和配图</label>
            <button type="submit" className={styles.primary} disabled={busy || captured}>{captured ? "已收题" : busy ? "正在保存…" : question.diagramRefs.length || question.requiresManualCrop || notes.some((note) => note.includes("缺页图")) ? "保留待补草稿" : "确认并收题"}</button>
          </form>
        </div>
      </div>}
    </div>}
    {message && <p role="status" className={styles.notice}>{message}</p>}
  </section>;
}
