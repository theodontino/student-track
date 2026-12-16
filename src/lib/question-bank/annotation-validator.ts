export const DEFAULT_ANNOTATION_DIMENSIONS = [
  "knowledge_point",
  "prerequisite_knowledge",
  "capability",
  "cognitive_level",
  "common_pitfall",
  "context_familiarity",
  "exam_pattern","solution_method","response_format","integration","difficulty",
] as const;

export const EXTENDED_ANNOTATION_DIMENSIONS = [
  ...DEFAULT_ANNOTATION_DIMENSIONS,
  "prerequisite_check",
  "image_semantics",
] as const;

export const PREREQUISITE_CHECK_TAGS = [
  "checked_with_prerequisites",
  "checked_none",
] as const;

export const IMAGE_SEMANTICS_TAGS = [
  "verified_diagram",
  "decorative_diagram",
  "unreadable_diagram",
] as const;

export type DefaultAnnotationDimension = (typeof DEFAULT_ANNOTATION_DIMENSIONS)[number];

export interface QuestionPromptSource {
  sharedStemText?: string | null;
  stemText: string;
  options?: string[];
  answerText?: string | null;
  analysisText?: string | null;
}

export interface ValidatedAnnotationCandidate {
  dimension: string;
  tag: string;
  description: string | null;
  evidence: string;
  targetPart: string | null;
}

export interface AnnotationValidationResult {
  ok: boolean;
  annotations: ValidatedAnnotationCandidate[];
  rejectedReasons: string[];
  uncertainFields: string[];
  evidenceGaps: string[];
}

export interface AnnotationValidatorOptions {
  validDimensions?: readonly string[];
  maxAnnotations?: number;
  maxDescriptionLength?: number;
}

/**
 * Formats question fields as plain-text sections without JSON-escaping double quotes.
 */
export function formatQuestionPromptSections(source: QuestionPromptSource): string {
  const stem = [source.sharedStemText?.trim(), source.stemText?.trim()]
    .filter(Boolean)
    .join("\n");
  const options = (source.options ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .join("\n");
  const answer = source.answerText?.trim() ?? "";
  const analysis = source.analysisText?.trim() ?? "";

  return [
    "[STEM]",
    stem,
    "",
    "[OPTIONS]",
    options,
    "",
    "[ANSWER]",
    answer,
    "",
    "[ANALYSIS]",
    analysis,
  ].join("\n");
}

export function stripMarkdownJsonFence(rawOutput: string): string {
  const trimmed = rawOutput.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenced) {
    return fenced[1].trim();
  }
  const inlineFenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  if (inlineFenced) {
    return inlineFenced[1].trim();
  }
  return trimmed;
}

export function normalizeWhitespaceForGrounding(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
}

export function isEvidenceGrounded(evidence: string, sourceText: string): boolean {
  const normEvidence = normalizeWhitespaceForGrounding(evidence);
  if (!normEvidence) return false;
  const normSource = normalizeWhitespaceForGrounding(sourceText);
  return normSource.includes(normEvidence);
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function parseAndValidateAnnotationOutput(
  rawOutput: string,
  sourceText: string,
  options: AnnotationValidatorOptions = {},
): AnnotationValidationResult {
  const validDimensions = new Set(
    options.validDimensions ?? DEFAULT_ANNOTATION_DIMENSIONS,
  );
  const maxAnnotations = options.maxAnnotations ?? 7;
  const maxDescriptionLength = options.maxDescriptionLength ?? 60;

  const rejectedReasons: string[] = [];
  const uncertainFields: string[] = [];
  const evidenceGaps: string[] = [];

  const cleaned = stripMarkdownJsonFence(rawOutput);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return {
      ok: false,
      annotations: [],
      rejectedReasons: ["JSON 解析失败"],
      uncertainFields: [],
      evidenceGaps: [],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      annotations: [],
      rejectedReasons: ["输出根节点必须是 JSON 对象"],
      uncertainFields: [],
      evidenceGaps: [],
    };
  }

  const record = parsed as Record<string, unknown>;
  uncertainFields.push(...readStringArray(record.uncertainFields));
  evidenceGaps.push(...readStringArray(record.evidenceGaps));

  if (!Array.isArray(record.annotations)) {
    return {
      ok: false,
      annotations: [],
      rejectedReasons: ["缺少 annotations 数组"],
      uncertainFields,
      evidenceGaps,
    };
  }

  if (record.annotations.length === 0) {
    rejectedReasons.push("annotations 数组不能为空");
  }
  if (record.annotations.length > maxAnnotations) {
    rejectedReasons.push(`annotations 数量超出上限 ${maxAnnotations}`);
  }

  const validItems: ValidatedAnnotationCandidate[] = [];
  record.annotations.forEach((entry, index) => {
    const label = `annotations[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      rejectedReasons.push(`${label} 必须是对象`);
      return;
    }
    const obj = entry as Record<string, unknown>;
    const dimension = typeof obj.dimension === "string" ? obj.dimension.trim() : "";
    const tag = typeof obj.tag === "string" ? obj.tag.trim() : "";
    const evidence = typeof obj.evidence === "string" ? obj.evidence.trim() : "";

    let itemValid = true;
    if (!dimension) {
      rejectedReasons.push(`${label}.dimension 缺失`);
      itemValid = false;
    } else if (!validDimensions.has(dimension)) {
      rejectedReasons.push(`${label}.dimension 无效: ${dimension}`);
      itemValid = false;
    }

    if (!tag) {
      rejectedReasons.push(`${label}.tag 缺失或为空`);
      itemValid = false;
    } else if (tag.length > 200) {
      rejectedReasons.push(`${label}.tag 长度超过 200`);
      itemValid = false;
    }

    let description: string | null = null;
    if (obj.description !== undefined && obj.description !== null) {
      if (typeof obj.description !== "string") {
        rejectedReasons.push(`${label}.description 必须是字符串`);
        itemValid = false;
      } else {
        const trimmedDesc = obj.description.trim();
        if (trimmedDesc.length > maxDescriptionLength) {
          rejectedReasons.push(
            `${label}.description 超过 ${maxDescriptionLength} 字符`,
          );
          itemValid = false;
        } else {
          description = trimmedDesc || null;
        }
      }
    }

    let targetPart: string | null = null;
    if (obj.targetPart !== undefined && obj.targetPart !== null) {
      if (typeof obj.targetPart !== "string") {
        rejectedReasons.push(`${label}.targetPart 必须是字符串`);
        itemValid = false;
      } else {
        targetPart = obj.targetPart.trim() || null;
      }
    }

    if (!evidence) {
      rejectedReasons.push(`${label}.evidence 缺失或为空`);
      itemValid = false;
    } else if (!isEvidenceGrounded(evidence, sourceText)) {
      rejectedReasons.push(`${label}.evidence 未在原文中找到逐字依据`);
      evidenceGaps.push(evidence);
      itemValid = false;
    }

    if (itemValid) {
      validItems.push({
        dimension,
        tag,
        description,
        evidence,
        targetPart,
      });
    }
  });

  const ok = rejectedReasons.length === 0 && validItems.length > 0;
  return {
    ok,
    annotations: ok ? validItems : [],
    rejectedReasons,
    uncertainFields: Array.from(new Set(uncertainFields)),
    evidenceGaps: Array.from(new Set(evidenceGaps)),
  };
}
