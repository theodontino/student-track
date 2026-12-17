import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import {recognizeMissing,paddleHome} from "./paddle-ocr";
import { doclingAvailable, extractDoclingLayout } from "@/lib/question-bank/docling-layout";
import type {
  QuestionAnalysisStatus,
  RegionRect,
  SourceKind,
} from "@/lib/contracts/question-bank";
import { readDocxBuffer, type DocxEmbeddedImage } from "@/lib/question-bank/docx-reader";

export interface ParsedTextLine {
  text: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  kind?: string;
}

export interface ParsedDiagramHint {
  page: number;
  label: string;
  rect?: RegionRect;
}

export interface ParsedPageInfo {
  pageNumber: number;
  width: number;
  height: number;
  hasText: boolean;
  textLines: ParsedTextLine[];
  diagramHints: ParsedDiagramHint[];
}

export interface ParsedQuestionCandidate {
  qSeq: number;
  questionNo: string;
  rawLabel: string;
  sectionIdx: number;
  sectionTitle: string | null;
  sharedStemText: string | null;
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
  analysisStatus: QuestionAnalysisStatus;
  pageStart: number;
  pageEnd: number;
  hasCrossPage: boolean;
  hasSharedStem: boolean;
  regions: RegionRect[];
  diagramRefs: string[];
  hasLeakMarkers: boolean;
  visualCount?: number;
  reviewRequired?: boolean;
  requiresManualCrop?: boolean;
}

export interface ParsedSourceMaterial {
  title: string;
  sourceKind: SourceKind;
  pageCount: number;
  needsManualRegion: boolean;
  manualRegionReason: string | null;
  pages: ParsedPageInfo[];
  questions: ParsedQuestionCandidate[];
  embeddedImages: DocxEmbeddedImage[];
  leakedMarkersFound: string[];
  generatedPageImages?: Buffer[];
}

export interface ParseSourceMaterialInput {
  buffer: Buffer;
  mimeType: string;
  title: string;
  pageImages?: Buffer[];
}

interface PdfTextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

const LEAK_LINE_RE = /^(?:【\s*(?:学生作答|学生答案|我的答案|手写作答|批改|批改记录|订正|学生姓名)\s*】|(?:学生作答|学生答案|我的答案|手写作答|批改记录|订正结果|学生得分)\s*[：:])/;
const LEAK_INLINE_RE = /\[STUDENT_RESPONSE\][\s\S]*?(?:\[\/STUDENT_RESPONSE\]|(?=\n\n)|$)/g;
const DIAGRAM_HINT_RE = /(?:如图|下图|右图|左图|下表|如表|图表|图\s*\d+|装置图|示意图|流程图|曲线图|!\[图\d+\]\([^)]+\))/;

export function normalizeQuestionNo(raw: string): string {
  const trimmed = raw.trim();
  const chinese = trimmed.match(/^第\s*(\d{1,3})\s*题/);
  if (chinese) return chinese[1];
  const numbered = trimmed.match(/^(\d{1,3})\s*[．.、]?$/);
  if (numbered) return numbered[1];
  const paren = trimmed.match(/^[（(](\d{1,3})[）)]$/);
  if (paren) return `(${paren[1]})`;
  return trimmed;
}

export function inferSourceKindFromMime(mimeType: string): SourceKind {
  const norm = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (norm === "application/pdf") return "pdf";
  if (norm === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (norm.startsWith("image/")) return "image";
  throw new Error(`Unsupported source material mimeType: ${mimeType}`);
}

export function detectStudentAnswerLeakMarkers(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(LEAK_INLINE_RE)) {
    found.push(match[0].slice(0, 40));
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = trimmed.match(LEAK_LINE_RE);
    if (match) found.push(match[0]);
  }
  return found;
}

export function sanitizeStudentAnswerLeak(text: string): { cleanText: string; leakedMarkers: string[] } {
  const leakedMarkers: string[] = [];
  let working = text.replace(LEAK_INLINE_RE, (full) => {
    leakedMarkers.push(full.slice(0, 40));
    return "";
  });
  const keptLines: string[] = [];
  for (const line of working.split(/\r?\n/)) {
    const match = line.trim().match(LEAK_LINE_RE);
    if (match) {
      leakedMarkers.push(match[0]);
      continue;
    }
    keptLines.push(line);
  }
  working = keptLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { cleanText: working, leakedMarkers };
}

function localPdfAssetDir(name: "cmaps" | "iccs" | "standard_fonts" | "wasm") {
  const dir = path.resolve(process.cwd(), "node_modules", "pdfjs-dist", name);
  return `${dir.split(path.sep).join("/")}/`;
}

function configurePdfWorker() {
  GlobalWorkerOptions.workerSrc = pathToFileURL(
    path.resolve(process.cwd(), "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.mjs"),
  ).href;
}

async function probePageRasterSize(buf: Buffer | undefined): Promise<{ width: number; height: number } | null> {
  if (!buf) return null;
  try {
    const meta = await sharp(buf).metadata();
    if (meta.width && meta.height) return { width: meta.width, height: meta.height };
  } catch {
    return null;
  }
  return null;
}

export async function extractPdfPages(buffer: Buffer, pageImages?: Buffer[]): Promise<ParsedPageInfo[]> {
  configurePdfWorker();
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: localPdfAssetDir("cmaps"),
    cMapPacked: true,
    iccUrl: localPdfAssetDir("iccs"),
    standardFontDataUrl: localPdfAssetDir("standard_fonts"),
    wasmUrl: localPdfAssetDir("wasm"),
    useWorkerFetch: false,
    stopAtErrors: false,
    maxImageSize: 0,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    const pages: ParsedPageInfo[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const rasterSize = await probePageRasterSize(pageImages?.[pageNum - 1]);
        const pageWidth = rasterSize?.width ?? Math.round(viewport.width);
        const pageHeight = rasterSize?.height ?? Math.round(viewport.height);
        const scaleX = pageWidth / Math.max(1, viewport.width);
        const scaleY = pageHeight / Math.max(1, viewport.height);
        const content = await page.getTextContent();
        const buckets: { baseline: number; lineHeight: number; items: { str: string; x: number; y: number; w: number; h: number }[] }[] = [];

        for (const rawItem of content.items) {
          if (!("str" in rawItem)) continue;
          const item = rawItem as PdfTextItemLike;
          if (!item.str) continue;
          const x = Number(item.transform[4] ?? 0);
          const y = Number(item.transform[5] ?? 0);
          const h = Math.max(Math.abs(Number(item.transform[0] ?? 0)), Math.abs(Number(item.transform[3] ?? 0)), Math.abs(item.height || 0), 10);
          const w = Math.max(item.width || 0, h * 0.4 * item.str.length);
          const hit = buckets.find((b) => Math.abs(b.baseline - y) <= Math.max(2, Math.min(b.lineHeight, h) * 0.45));
          if (hit) {
            hit.items.push({ str: item.str, x, y, w, h });
            hit.lineHeight = Math.max(hit.lineHeight, h);
          } else {
            buckets.push({ baseline: y, lineHeight: h, items: [{ str: item.str, x, y, w, h }] });
          }
        }

        const textLines: ParsedTextLine[] = buckets
          .sort((a, b) => b.baseline - a.baseline)
          .map((bucket) => {
            const sorted = [...bucket.items].sort((a, b) => a.x - b.x);
            let text = "";
            let prevRight = 0;
            sorted.forEach((it, idx) => {
              if (idx > 0 && it.x - prevRight > Math.max(2, it.h * 0.25) && !text.endsWith(" ") && !it.str.startsWith(" ")) {
                text += " ";
              }
              text += it.str;
              prevRight = it.x + it.w;
            });
            const minX = Math.min(...sorted.map((it) => it.x));
            const maxRight = Math.max(...sorted.map((it) => it.x + it.w));
            const maxTopPdfY = Math.max(...sorted.map((it) => it.y + it.h));
            return {
              text: text.trim(),
              page: pageNum,
              x: Math.max(0, Math.round(minX * scaleX)),
              y: Math.max(0, Math.round((viewport.height - maxTopPdfY) * scaleY)),
              width: Math.max(1, Math.round((maxRight - minX) * scaleX)),
              height: Math.max(1, Math.round(bucket.lineHeight * scaleY)),
            };
          })
          .filter((ln) => ln.text.length > 0);

        const diagramHints: ParsedDiagramHint[] = textLines
          .filter((ln) => DIAGRAM_HINT_RE.test(ln.text))
          .map((ln) => ({
            page: pageNum,
            label: ln.text.slice(0, 60),
            rect: { page: pageNum, x: ln.x, y: ln.y, w: ln.width, h: ln.height },
          }));

        pages.push({ pageNumber: pageNum, width: pageWidth, height: pageHeight, hasText: textLines.length > 0, textLines, diagramHints });
      } finally {
        page.cleanup();
      }
    }
    return pages;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}


// Do not overwrite native text with generative OCR. Preserve archived page coordinates.
export async function fillMissingText(buffer:Buffer,pages:ParsedPageInfo[],render=false){
  const missing=pages.filter(p=>!p.hasText).map(p=>p.pageNumber);
  if(!missing.length||!paddleHome())return {pages};
  try{
    const data=await recognizeMissing(buffer,missing,render);
    if(!data||data.pages.length!==pages.length||render&&data.pageImages?.length!==pages.length)throw Error();
    const images=render?data.pageImages?.map(s=>Buffer.from(s,"base64")):undefined;
    const result=await Promise.all(pages.map(async(p,i)=>{
      const size=await probePageRasterSize(images?.[i]);
      const width=size?.width??p.width,height=size?.height??p.height;
      if(p.hasText){
        if(!size)return p;
        const sx=width/p.width,sy=height/p.height;
        return {...p,width,height,textLines:p.textLines.map(l=>({...l,x:l.x*sx,y:l.y*sy,width:l.width*sx,height:l.height*sy})),
          diagramHints:p.diagramHints.map(h=>({...h,rect:h.rect?{...h.rect,x:h.rect.x*sx,y:h.rect.y*sy,w:h.rect.w*sx,h:h.rect.h*sy}:undefined}))};
      }
      const sx=width/data.pages[i].width,sy=height/data.pages[i].height;
      const textLines=data.lines.filter(l=>l.page===p.pageNumber).map(l=>({...l,x:Math.round(l.x*sx),y:Math.round(l.y*sy),
        width:Math.max(1,Math.round(l.width*sx)),height:Math.max(1,Math.round(l.height*sy))}));
      const diagramHints=data.visuals.filter(v=>v.page===p.pageNumber).map(v=>({page:v.page,label:v.kind,
        rect:{page:v.page,x:Math.round(v.x*sx),y:Math.round(v.y*sy),w:Math.round(v.width*sx),h:Math.round(v.height*sy)}}));
      return {...p,width,height,textLines,hasText:textLines.length>0,diagramHints:[...p.diagramHints,...diagramHints]};
    }));
    const unread=result.filter(p=>!p.hasText).length;
    return {pages:result,images,notice:"本地 OCR 补读 "+(missing.length-unread)+" 页，仍有 "+unread+" 页无文字。请核对题号、图表、公式与答案。"};
  }catch{
    return {pages,notice:"本地 OCR 未完成，已保留原件及可读内容，请人工核对。"};
  }
}

async function extractDoclingPdfPages(buffer: Buffer, pageImages?: Buffer[]): Promise<{ pages: ParsedPageInfo[]; generatedPageImages: Buffer[] }> {
  const layout = await extractDoclingLayout(buffer, !pageImages?.length);
  if (layout.status !== "success") throw new Error("PDF 版面解析不完整");
  const generatedPageImages = layout.pageImages?.map((encoded) => Buffer.from(encoded, "base64")) ?? [];
  const rasters = pageImages?.length ? pageImages : generatedPageImages;
  const pages = await Promise.all(layout.pages.map(async (page) => {
    const raster = await probePageRasterSize(rasters[page.pageNumber - 1]);
    const width = raster?.width ?? Math.round(page.width);
    const height = raster?.height ?? Math.round(page.height);
    const scaleX = width / page.width;
    const scaleY = height / page.height;
    const textLines = layout.lines.filter((line) => line.page === page.pageNumber).map((line) => ({
      ...line,
      x: Math.round(line.x * scaleX),
      y: Math.round(line.y * scaleY),
      width: Math.max(1, Math.round(line.width * scaleX)),
      height: Math.max(1, Math.round(line.height * scaleY)),
    }));
    return {
      pageNumber: page.pageNumber,
      width,
      height,
      hasText: textLines.length > 0,
      textLines,
      diagramHints: textLines.filter((line) => DIAGRAM_HINT_RE.test(line.text)).map((line) => ({
        page: page.pageNumber,
        label: line.text.slice(0, 60),
        rect: { page: page.pageNumber, x: line.x, y: line.y, w: line.width, h: line.height },
      })).concat(layout.visuals.filter((item) => item.page === page.pageNumber).map((item) => ({
        page: page.pageNumber,
        label: item.kind,
        rect: {
          page: page.pageNumber,
          x: Math.round(item.x * scaleX),
          y: Math.round(item.y * scaleY),
          w: Math.max(1, Math.round(item.width * scaleX)),
          h: Math.max(1, Math.round(item.height * scaleY)),
        },
      }))),
    };
  }));
  return { pages, generatedPageImages };
}

const MAJOR_ANCHOR_RE = /^\s*(?:第\s*(\d{1,3})\s*题(?:[：:．.、\s]|$)|(\d{1,3})\s*[．.、]\s*(?=[^\d]|$))/;
const BRACKET_EXERCISE_RE = /^\s*【\s*(例题|练习)\s*(\d{1,3}(?:\s*[-－—–]\s*\d{1,3})?)\s*】/;
const PAREN_ANCHOR_RE = /^\s*[（(](\d{1,3})[）)]\s*(?=\S)/;
const SECTION_RE = /^\s*(考点\s*\d+|[一二三四五六七八九十]+、)\s*\S/;
const SHARED_HEADER_RE = /^\s*【\s*(?:阅读|共用题干|材料)\s*】/;
const SHARED_RANGE_RE = /(?:回答|完成|第)\s*(?:第\s*)?(\d{1,3})\s*[～~\-－—到至]\s*(?:第\s*)?(\d{1,3})\s*题/;
const ANSWER_RE = /(?:【\s*答\s*案\s*】|^\s*答案[：:])/m;
const ANALYSIS_RE = /(?:【\s*(?:详解|分析|解析|解答|点评|点睛)\s*】|^\s*(?:解析|详解|分析)[：:])/m;
const BATCH_HEAD_RE = /【\s*答\s*案\s*】\s*(\d{1,3})\s*[．.、]/;
const BATCH_ITEM_RE = /(?:^|\s)(\d{1,3})\s*[．.、]\s*/g;
const OPTION_LINE_RE = /^\s*([A-J])\s*[．.、]\s*/;
const OPTION_INLINE_RE = /(?:^|\s)([A-J])\s*[．.、]\s*/g;
const MD_IMG_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

function buildRegionsForLines(lines: ParsedTextLine[], pages: ParsedPageInfo[]): RegionRect[] {
  const pageMap = new Map(pages.map((p) => [p.pageNumber, p]));
  const grouped = new Map<number, ParsedTextLine[]>();
  for (const ln of lines) {
    if (ln.width <= 0 || ln.height <= 0) continue;
    const list = grouped.get(ln.page) ?? [];
    list.push(ln);
    grouped.set(ln.page, list);
  }
  const pad = 12;
  const regions: RegionRect[] = [];
  for (const [pageNum, pageLines] of [...grouped.entries()].sort((a, b) => a[0] - b[0])) {
    const pageInfo = pageMap.get(pageNum);
    const maxW = pageInfo?.width ?? 1000;
    const maxH = pageInfo?.height ?? 1400;
    const minX = Math.min(...pageLines.map((l) => l.x));
    const minY = Math.min(...pageLines.map((l) => l.y));
    const maxRight = Math.max(...pageLines.map((l) => l.x + l.width));
    const maxBottom = Math.max(...pageLines.map((l) => l.y + l.height));
    const x = Math.max(0, minX - pad);
    const y = Math.max(0, minY - pad);
    regions.push({
      page: pageNum,
      x,
      y,
      w: Math.max(1, Math.min(maxW - x, maxRight - minX + pad * 2)),
      h: Math.max(1, Math.min(maxH - y, maxBottom - minY + pad * 2)),
    });
  }
  return regions;
}

function parseBatchTail(tail: string): Map<string, { answer: string; analysis: string }> {
  const rows = tail.split("\n");
  let cut = rows.length;
  for (let i = 0; i < rows.length; i += 1) {
    if (ANALYSIS_RE.test(rows[i]) || (i > 0 && MAJOR_ANCHOR_RE.test(rows[i]))) {
      cut = i;
      break;
    }
  }
  const blob = rows.slice(0, cut).join(" ").replace(ANSWER_RE, " ");
  const hits = [...blob.matchAll(BATCH_ITEM_RE)];
  const answers = new Map<string, string>();
  for (let i = 0; i < hits.length; i += 1) {
    const num = hits[i][1];
    const start = (hits[i].index ?? 0) + hits[i][0].length;
    const end = hits[i + 1]?.index ?? blob.length;
    const val = blob.slice(start, end).trim();
    if (val && !answers.has(num)) answers.set(num, val);
  }
  const perQ = new Map<string, string[]>();
  const shared: string[] = [];
  let cur = "";
  for (const row of rows.slice(cut)) {
    const m = row.match(MAJOR_ANCHOR_RE);
    if (m) {
      cur = m[1] ?? m[2];
      const list = perQ.get(cur) ?? [];
      const rest = row.slice(m[0].length).trim();
      if (rest) list.push(rest);
      perQ.set(cur, list);
    } else if (cur) {
      perQ.get(cur)?.push(row);
    } else if (row.trim()) {
      shared.push(row.trim());
    }
  }
  const sharedText = shared.join("\n").trim();
  const out = new Map<string, { answer: string; analysis: string }>();
  for (const [num, answer] of answers.entries()) {
    const own = (perQ.get(num) ?? []).join("\n").trim();
    out.set(num, { answer, analysis: [sharedText, own].filter(Boolean).join("\n") });
  }
  for (const [num, lines] of perQ.entries()) {
    if (!out.has(num)) out.set(num, { answer: "", analysis: lines.join("\n").trim() });
  }
  return out;
}

function presplitBlock(rawText: string, fallback?: { answer: string; analysis: string }) {
  const ansMatch = rawText.match(ANSWER_RE);
  let stemPart = rawText.trim();
  let answerText = "";
  let analysisText = "";
  if (ansMatch && ansMatch.index !== undefined) {
    stemPart = rawText.slice(0, ansMatch.index).trim();
    const rest = rawText.slice(ansMatch.index + ansMatch[0].length);
    const anaMatch = rest.match(ANALYSIS_RE);
    if (anaMatch && anaMatch.index !== undefined) {
      answerText = rest.slice(0, anaMatch.index).trim();
      analysisText = rest.slice(anaMatch.index + anaMatch[0].length).trim();
    } else {
      answerText = rest.trim();
    }
  } else {
    const anaMatch = rawText.match(ANALYSIS_RE);
    if (anaMatch && anaMatch.index !== undefined) {
      stemPart = rawText.slice(0, anaMatch.index).trim();
      analysisText = rawText.slice(anaMatch.index + anaMatch[0].length).trim();
    }
  }

  const options: string[] = [];
  const stemLines = stemPart.split("\n");
  const keptStemLines: string[] = [];
  let curOptKey = "";
  let curOptBuf: string[] = [];
  for (const ln of stemLines) {
    const optM = ln.match(OPTION_LINE_RE);
    if (optM) {
      if (curOptKey) options.push(`${curOptKey}. ${curOptBuf.join(" ").trim()}`);
      curOptKey = optM[1];
      curOptBuf = [ln.slice(optM[0].length).trim()];
    } else if (curOptKey) {
      curOptBuf.push(ln.trim());
    } else {
      keptStemLines.push(ln);
    }
  }
  if (curOptKey) options.push(`${curOptKey}. ${curOptBuf.join(" ").trim()}`);

  let stem = keptStemLines.join("\n").trim();
  if (options.length < 2) {
    options.length = 0;
    const inlineHits = [...stemPart.matchAll(OPTION_INLINE_RE)];
    if (inlineHits.length >= 3) {
      stem = stemPart.slice(0, inlineHits[0].index ?? 0).trim();
      for (let i = 0; i < inlineHits.length; i += 1) {
        const start = (inlineHits[i].index ?? 0) + inlineHits[i][0].length;
        const end = inlineHits[i + 1]?.index ?? stemPart.length;
        options.push(`${inlineHits[i][1]}. ${stemPart.slice(start, end).trim()}`);
      }
    } else {
      stem = stemPart;
    }
  }
  stem = stem.replace(/^\s*(?:第\s*\d{1,3}\s*题[：:．.、\s]*|\d{1,3}\s*[．.、]\s*|[（(]\d{1,3}[）)]\s*)/, "").trim();
  const finalAnswer = (answerText || fallback?.answer || "").trim() || null;
  const finalAnalysis = (analysisText || fallback?.analysis || "").trim() || null;
  const analysisStatus: QuestionAnalysisStatus = finalAnalysis ? "complete" : "pending_supplement";
  return { stemText: stem, options, answerText: finalAnswer, analysisText: finalAnalysis, analysisStatus };
}

function splitLinesIntoQuestions(lines: ParsedTextLine[], pages: ParsedPageInfo[]): {
  questions: ParsedQuestionCandidate[];
  leakedMarkersFound: string[];
} {
  const hasMajor = lines.some((ln) => MAJOR_ANCHOR_RE.test(ln.text));
  const anchorRe = hasMajor ? MAJOR_ANCHOR_RE : PAREN_ANCHOR_RE;
  const accepted: { idx: number; num: number; label: string; sectionIdx: number; sectionTitle: string | null }[] = [];
  let expected = 1;
  let sectionIdx = 0;
  let currentSection: string | null = null;
  let inSummary = false;
  const sharedBlocks: { startIdx: number; endIdx: number; range: [number, number] | null; sectionIdx: number }[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const txt = lines[i].text.trim();
    if (SECTION_RE.test(txt) && txt.length < 50) {
      currentSection = txt;
      inSummary = false;
      continue;
    }
    if (BATCH_HEAD_RE.test(txt)) inSummary = true;
    if (SHARED_HEADER_RE.test(txt) || SHARED_RANGE_RE.test(txt)) {
      const rMatch = txt.match(SHARED_RANGE_RE);
      const range: [number, number] | null = rMatch ? [Number(rMatch[1]), Number(rMatch[2])] : null;
      sharedBlocks.push({ startIdx: i, endIdx: i + 1, range, sectionIdx });
      continue;
    }
    if (sharedBlocks.length > 0 && sharedBlocks[sharedBlocks.length - 1].endIdx === i && !anchorRe.test(txt)) {
      const rMatch = txt.match(SHARED_RANGE_RE);
      if (rMatch && !sharedBlocks[sharedBlocks.length - 1].range) {
        sharedBlocks[sharedBlocks.length - 1].range = [Number(rMatch[1]), Number(rMatch[2])];
      }
      sharedBlocks[sharedBlocks.length - 1].endIdx = i + 1;
      continue;
    }
    const m = txt.match(anchorRe);
    if (!m) continue;
    const num = Number(m[1] ?? m[2]);
    if (num < 1 || num > 200) continue;
    if (inSummary && num !== expected) continue;
    if (num === expected || (expected === 1 && num <= 20)) {
      accepted.push({ idx: i, num, label: m[0].trim(), sectionIdx, sectionTitle: currentSection });
      expected = num + 1;
      inSummary = false;
    } else if (num === 1 && expected > 2) {
      sectionIdx += 1;
      accepted.push({ idx: i, num, label: m[0].trim(), sectionIdx, sectionTitle: currentSection });
      expected = 2;
      inSummary = false;
    }
  }

  const sharedSet = new Set<number>();
  const sharedTexts: { lines: ParsedTextLine[]; text: string; range: [number, number] | null; sectionIdx: number; anchorIdx: number }[] = [];
  for (const sb of sharedBlocks) {
    for (let k = sb.startIdx; k < sb.endIdx; k += 1) sharedSet.add(k);
    const cleaned = lines.slice(sb.startIdx, sb.endIdx).map((l) => l.text.replace(SHARED_HEADER_RE, "").trim()).filter(Boolean).join("\n");
    if (cleaned) sharedTexts.push({ lines: lines.slice(sb.startIdx, sb.endIdx), text: cleaned, range: sb.range, sectionIdx: sb.sectionIdx, anchorIdx: sb.endIdx });
  }

  const rawBlocks = accepted.map((item, pos) => {
    const end = accepted[pos + 1]?.idx ?? lines.length;
    const chunk = lines.slice(item.idx, end).filter((_, offset) => !sharedSet.has(item.idx + offset));
    return { ...item, chunk, rawText: chunk.map((c) => c.text).join("\n"), batch: null as Map<string, { answer: string; analysis: string }> | null, ownBatch: undefined as { answer: string; analysis: string } | undefined };
  });

  for (const b of rawBlocks) {
    const m = b.rawText.match(BATCH_HEAD_RE);
    if (!m || m.index === undefined) continue;
    const parsed = parseBatchTail(b.rawText.slice(m.index));
    if (parsed.size < 2) continue;
    b.rawText = b.rawText.slice(0, m.index).trim();
    b.batch = parsed;
  }
  for (const b of rawBlocks) {
    if (!b.batch) continue;
    for (const peer of rawBlocks) {
      if (peer.sectionIdx !== b.sectionIdx || ANSWER_RE.test(peer.rawText)) continue;
      const got = b.batch.get(String(peer.num));
      if (got) peer.ownBatch = got;
    }
  }

  const leakedMarkersFound: string[] = [];
  const questions: ParsedQuestionCandidate[] = rawBlocks.map((b, pos) => {
    const matchedShared = sharedTexts.find((st) => st.sectionIdx === b.sectionIdx && (
      st.range ? b.num >= st.range[0] && b.num <= st.range[1] : st.anchorIdx === b.idx
    ));
    const fallback = b.ownBatch ?? b.batch?.get(String(b.num));
    const rawClean = sanitizeStudentAnswerLeak(b.rawText);
    const split = presplitBlock(rawClean.cleanText, fallback);
    const sharedClean = matchedShared ? sanitizeStudentAnswerLeak(matchedShared.text) : { cleanText: "", leakedMarkers: [] };
    leakedMarkersFound.push(...rawClean.leakedMarkers, ...sharedClean.leakedMarkers);
    const sharedLines = matchedShared?.lines ?? [];
    const regions = [...buildRegionsForLines(sharedLines, pages), ...buildRegionsForLines(b.chunk, pages)];
    const pageNums = [...sharedLines, ...b.chunk].map((c) => c.page);
    const pageStart = Math.min(...pageNums);
    const pageEnd = Math.max(...pageNums);
    const diagramRefs = [...new Set([...`${sharedClean.cleanText}\n${rawClean.cleanText}`.matchAll(MD_IMG_RE)].map((m) => m[1]))];
    if (diagramRefs.length === 0 && DIAGRAM_HINT_RE.test(sharedClean.cleanText + "\n" + split.stemText)) diagramRefs.push("inline_diagram_hint");
    return {
      qSeq: pos + 1,
      questionNo: hasMajor ? String(b.num) : `(${b.num})`,
      rawLabel: b.label,
      sectionIdx: b.sectionIdx,
      sectionTitle: b.sectionTitle,
      sharedStemText: sharedClean.cleanText || null,
      stemText: split.stemText,
      options: split.options,
      answerText: split.answerText,
      analysisText: split.analysisText,
      analysisStatus: split.analysisStatus,
      pageStart,
      pageEnd,
      hasCrossPage: pageEnd > pageStart,
      hasSharedStem: Boolean(sharedClean.cleanText),
      regions,
      diagramRefs,
      hasLeakMarkers: rawClean.leakedMarkers.length > 0 || sharedClean.leakedMarkers.length > 0,
    };
  });
  return { questions, leakedMarkersFound };
}

function splitBracketExercises(lines: ParsedTextLine[], pages: ParsedPageInfo[]): {
  questions: ParsedQuestionCandidate[];
  leakedMarkersFound: string[];
} {
  const anchors = lines.flatMap((line, idx) => {
    const match = line.text.match(BRACKET_EXERCISE_RE);
    return match ? [{ idx, match }] : [];
  });
  const seen = new Map<string, number>();
  const leakedMarkersFound: string[] = [];
  const questions = anchors.map(({ idx, match }, pos): ParsedQuestionCandidate => {
    const label = `${match[1]} ${match[2].replace(/\s+/g, "")}`;
    const occurrence = (seen.get(label) ?? 0) + 1;
    seen.set(label, occurrence);
    const questionNo = occurrence === 1 ? label : `${label} #${occurrence}`;
    const chunk = lines.slice(idx, anchors[pos + 1]?.idx ?? lines.length);
    const raw = chunk.map((line) => line.text).join("\n").replace(BRACKET_EXERCISE_RE, "").trim();
    const clean = sanitizeStudentAnswerLeak(raw);
    leakedMarkersFound.push(...clean.leakedMarkers);
    const split = presplitBlock(clean.cleanText);
    const answerIndex = chunk.findIndex((line) => ANSWER_RE.test(line.text) || ANALYSIS_RE.test(line.text));
    const requiresManualCrop = answerIndex >= 0 && !/^\s*(?:【\s*(?:答\s*案|详解|分析|解析|解答|点评|点睛)\s*】|(?:答案|解析|详解|分析)[：:])/.test(chunk[answerIndex].text);
    const stemLines = answerIndex >= 0 ? chunk.slice(0, answerIndex) : chunk;
    const pageNumbers = (stemLines.length ? stemLines : chunk).map((line) => line.page);
    const pageStart = Math.min(...pageNumbers);
    const pageEnd = Math.max(...pageNumbers);
    const regions = requiresManualCrop ? [] : buildRegionsForLines(stemLines, pages);
    const visualCount = regions.reduce((count, region) => count + (pages[(region.page ?? pageStart) - 1]?.diagramHints ?? [])
      .filter((hint) => (hint.label === "picture" || hint.label === "table") && hint.rect &&
        Math.max(0, Math.min(region.x + region.w, hint.rect.x + hint.rect.w) - Math.max(region.x, hint.rect.x)) *
        Math.max(0, Math.min(region.y + region.h, hint.rect.y + hint.rect.h) - Math.max(region.y, hint.rect.y)) > 0).length, 0);
    const diagramRefs = DIAGRAM_HINT_RE.test(split.stemText) && visualCount === 0 ? ["inline_diagram_hint"] : [];
    return {
      qSeq: pos + 1,
      questionNo,
      rawLabel: match[0].trim(),
      sectionIdx: 0,
      sectionTitle: null,
      sharedStemText: null,
      stemText: split.stemText,
      options: split.options,
      answerText: split.answerText,
      analysisText: split.analysisText,
      analysisStatus: split.analysisStatus,
      pageStart,
      pageEnd,
      hasCrossPage: pageEnd > pageStart,
      hasSharedStem: false,
      regions,
      diagramRefs,
      hasLeakMarkers: clean.leakedMarkers.length > 0,
      visualCount,
      reviewRequired: true,
      requiresManualCrop,
    };
  });
  return { questions, leakedMarkersFound };
}

export async function parseSourceMaterial(input: ParseSourceMaterialInput): Promise<ParsedSourceMaterial> {
  const sourceKind = inferSourceKindFromMime(input.mimeType);
  if (sourceKind === "image") {
    const raster = await probePageRasterSize(input.pageImages?.[0] ?? input.buffer);
    return {
      title: input.title,
      sourceKind,
      pageCount: 1,
      needsManualRegion: true,
      manualRegionReason: "纯图片材料无法可靠自动切题，请一次圈选题目区域",
      pages: [{ pageNumber: 1, width: raster?.width ?? 0, height: raster?.height ?? 0, hasText: false, textLines: [], diagramHints: [] }],
      questions: [],
      embeddedImages: [],
      leakedMarkersFound: [],
    };
  }
  if (sourceKind === "docx") {
    const docx = readDocxBuffer(input.buffer);
    const textLines: ParsedTextLine[] = docx.lines.flatMap((ln) => ln.text.split("\n").map((row) => row.trim()).filter(Boolean).map((row) => ({ text: row, page: 1, x: 0, y: 0, width: 0, height: 0 })));
    const pages: ParsedPageInfo[] = [{
      pageNumber: 1,
      width: 0,
      height: 0,
      hasText: textLines.length > 0,
      textLines,
      diagramHints: docx.embeddedImages.map((img) => ({ page: 1, label: img.key })),
    }];
    const { questions, leakedMarkersFound } = splitLinesIntoQuestions(textLines, pages);
    return {
      title: input.title,
      sourceKind,
      pageCount: 1,
      needsManualRegion: questions.length === 0,
      manualRegionReason: questions.length === 0 ? "DOCX 未识别到明确题号结构，请手动指定" : null,
      pages,
      questions,
      embeddedImages: docx.embeddedImages,
      leakedMarkersFound,
    };
  }
  const docling = doclingAvailable()
    ? await extractDoclingPdfPages(input.buffer, input.pageImages).catch(() => null)
    : null;
  const base=docling?.pages ?? await extractPdfPages(input.buffer, input.pageImages);
  const filled=await fillMissingText(input.buffer,base,!docling?.generatedPageImages.length&&!input.pageImages?.length);
  const pages=filled.pages;
  const allLines = pages.flatMap((p) => p.textLines);
  if (allLines.length === 0) {
    return {
      title: input.title,
      sourceKind,
      pageCount: Math.max(1, pages.length),
      needsManualRegion: true,
      manualRegionReason: filled.notice??"PDF 无可提取文字（疑似扫描件），请一次圈选题目区域",
      generatedPageImages:filled.images??docling?.generatedPageImages,
      pages,
      questions: [],
      embeddedImages: [],
      leakedMarkersFound: [],
    };
  }
  const { questions, leakedMarkersFound } = allLines.some((line) => BRACKET_EXERCISE_RE.test(line.text))
    ? splitBracketExercises(allLines, pages)
    : splitLinesIntoQuestions(allLines, pages);
  return {
    title: input.title,
    sourceKind,
    pageCount: pages.length,
    needsManualRegion: questions.length === 0 || pages.some(p=>!p.hasText),
    manualRegionReason: filled.notice??(questions.length === 0 ? "PDF 未识别到明确题号结构，请圈选题目区域" : null),
    pages,
    questions:questions.map(q=>filled.notice?{...q,reviewRequired:true}:q),
    embeddedImages: [],
    leakedMarkersFound,
    generatedPageImages: filled.images??docling?.generatedPageImages,
  };
}
