"use client";

import { useState } from "react";
import { splitTextAndTables } from "@/lib/question-bank/semantic-ir";
import type { ContentGapCode, SemanticImageRefBlock, SemanticIRResult } from "@/lib/question-bank/semantic-ir";

const gapLabels: Record<ContentGapCode, string> = {
  unresolved_formula: "公式原文尚待核对",
  missing_diagram_asset: "缺图，配图资源尚未补齐",
  unverified_critical_diagram: "关键配图尚未核对",
  unreadable_diagram: "缺图，配图内容无法辨认",
  missing_display_derivative: "缺图，配图的显示版本尚未生成",
  stale_version_check: "题目前置知识检查对应旧版本",
  prerequisite_check_conflict: "题目前置知识检查结果存在冲突",
};

const rasterMimes = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);

// Only the local asset endpoint may supply images. Never interpret text as HTML or a URL.
function imageAssetId(ref: SemanticImageRefBlock): string | null {
  if (ref.missingInfo.includes("missing_diagram_asset")) return null;
  if (ref.displayDerivativeStatus === "missing") return null;
  const mime = ref.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const id =
    ref.displayDerivativeStatus === "ready"
      ? ref.displayDerivativeAssetId
      : rasterMimes.has(mime)
        ? ref.assetId
        : null;
  return id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : null;
}

function QuestionImage({ image }: { image: SemanticImageRefBlock }) {
  return (
    <QuestionAssetImage
      id={imageAssetId(image)}
      alt={image.semanticDescription || "题目配图"}
      unverified={image.semanticVerificationStatus === "unverified"}
    />
  );
}

type QuestionAssetImageProps = {
  id: string | null;
  alt: string;
  unverified?: boolean;
};

export function QuestionAssetImage(props: QuestionAssetImageProps) {
  // A different asset gets a fresh loading state, including when returning to an earlier asset.
  return <QuestionAssetImageContent key={props.id ?? ""} {...props} />;
}

function QuestionAssetImageContent({
  id,
  alt,
  unverified = false,
}: QuestionAssetImageProps) {
  const [failed, setFailed] = useState(false);
  if (!id || id === "." || id === ".." || failed) {
    return <p className="rounded border border-amber-300 p-2 text-sm">缺图，配图暂时无法显示，请补充或核对。</p>;
  }
  return (
    <figure className="space-y-1">
      {/* The endpoint serves a controlled local asset, including ready display derivatives. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/question-assets/${encodeURIComponent(id)}/content`}
        alt={alt}
        className="h-auto max-w-full rounded border border-[var(--color-border)] object-contain"
        loading="lazy"
        onError={() => setFailed(true)}
      />
      {unverified && <figcaption className="text-sm">配图内容尚未核对</figcaption>}
    </figure>
  );
}

export function QuestionText({ text, part }: { text: string; part: "stem" | "shared_stem" | "analysis" }) {
  const blocks = splitTextAndTables(text, part);
  // Use a block container in both cases so callers can safely render tables here.
  if (!blocks.some((block) => block.kind === "table"))
    return <div className="whitespace-pre-wrap break-words">{text}</div>;
  return <QuestionContent ir={{ blocks, contentGaps: [] }} />;
}

/** Read-only rendering of the semantic blocks supplied by the caller. */
export function QuestionContent({ ir, catalog = false }: { ir: Pick<SemanticIRResult, "blocks" | "contentGaps">; catalog?: boolean }) {
  return (
    <div className="space-y-3">
      {ir.blocks.map((block, index) => {
        if (block.kind === "text") {
          if (catalog && block.sourcePart === "options") {
            return <ul key={index} data-ir="options" aria-label="题目选项">
              {block.text.split("\n").map((option, optionIndex) => <li key={optionIndex}>{option}</li>)}
            </ul>;
          }
          return (
            <p key={index} className="whitespace-pre-wrap break-words" data-ir={catalog ? block.sourcePart : undefined}>
              {catalog && block.sourcePart === "answer" && <span data-ir="answer-label">答案</span>}{block.text}
            </p>
          );
        }
        if (block.kind === "table") {
          const width = Math.max(block.headers.length, ...block.rows.map((row) => row.length));
          return (
            <div key={index} className="overflow-x-auto">
              <table className="border-collapse text-sm">
                <thead>
                  <tr>
                    {Array.from({ length: width }, (_, column) => (
                      <th key={column} scope="col" className="border px-3 py-2 text-left">
                        {block.headers[column] ?? ""}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {Array.from({ length: width }, (_, column) => (
                        <td key={column} className="border px-3 py-2">
                          {row[column] ?? ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <QuestionImage key={`${index}-${block.assetId}-${block.displayDerivativeAssetId ?? ""}`} image={block} />
        );
      })}
      {ir.contentGaps.length > 0 && (
        <ul
          aria-label="题面待核对项"
          className="list-disc space-y-1 rounded border border-amber-300 p-3 pl-7 text-sm"
        >
          {ir.contentGaps.map((gap) => (
            <li key={gap}>{gapLabels[gap]}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
