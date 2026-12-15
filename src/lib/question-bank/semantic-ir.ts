import type {
  AnnotationSource,
  QuestionAnnotationDto,
  QuestionAssetDto,
  QuestionSourceAppearanceDto,
  QuestionVersionDto,
} from "@/lib/contracts/question-bank";
import { isBmpMimeType } from "@/services/question-asset-storage";

export type ContentGapCode =
  | "unresolved_formula"
  | "unverified_critical_diagram"
  | "unreadable_diagram"
  | "missing_display_derivative"
  | "stale_version_check";

export type PrerequisiteVerificationTier =
  | "unverified"
  | "ai_checked"
  | "teacher_verified";

export type AgentDetailTier = "L0" | "L1" | "L2" | "L3";

export interface SemanticTextBlock {
  kind: "text";
  sourcePart: "shared_stem" | "stem" | "options" | "answer" | "analysis";
  text: string;
}

export interface SemanticTableBlock {
  kind: "table";
  sourcePart: "shared_stem" | "stem" | "analysis";
  headers: string[];
  rows: string[][];
  markdown: string;
}

export interface SemanticImageRefBlock {
  kind: "image_ref";
  assetId: string;
  mimeType: string;
  assetKind: string;
  role: "diagram" | "original";
  displayDerivativeAssetId: string | null;
  displayDerivativeStatus: "ready" | "not_needed" | "missing";
  semanticDescription: string | null;
  semanticVerificationStatus:
    | "unverified"
    | "ai_verified"
    | "teacher_verified"
    | "unreadable";
  missingInfo: string[];
}

export type SemanticBlock =
  | SemanticTextBlock
  | SemanticTableBlock
  | SemanticImageRefBlock;

export interface SemanticAssetInfo {
  id: string;
  assetKind: string;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  derivedFromAssetId?: string | null;
  displayDerivativeAssetId?: string | null;
  displayDerivativeReady?: boolean;
}

export interface SemanticIRResult {
  questionId: string;
  versionId: string | null;
  versionNumber: number | null;
  blocks: SemanticBlock[];
  tables: SemanticTableBlock[];
  imageRefs: SemanticImageRefBlock[];
  contentGaps: ContentGapCode[];
  compactText: string;
}

export interface VerificationBasis {
  tier: "ai_checked" | "teacher_verified";
  note: string;
  checkedVersionId: string;
  checkAnnotationId: string;
  checkTag: string;
  prerequisiteTags: string[];
  diagramVerifiedCount: number;
}

export type PrerequisiteVerificationReason =
  | "unresolved_formula"
  | "unverified_critical_diagram"
  | "unreadable_diagram"
  | "stale_version_check"
  | "missing_prerequisite_check"
  | "missing_prerequisite_knowledge"
  | "missing_teacher_verification";

export interface PrerequisiteVerificationResult {
  tier: PrerequisiteVerificationTier;
  eligible: boolean;
  reason: PrerequisiteVerificationReason | null;
  missingDimensions: string[];
  contentGaps: ContentGapCode[];
  verificationBasis: VerificationBasis | null;
  verifiedPrerequisites: Array<{
    tag: string;
    dimension: string;
    source: AnnotationSource;
    evidence: string | null;
  }>;
  imageRefs: SemanticImageRefBlock[];
}

const UNRESOLVED_FORMULA_RE = /\[(?:FORMULA|UNRECOVERABLE_FORMULA)\]/i;
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

function splitPipeCells(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i]!;
    if (ch === "\\" && i + 1 < stripped.length && stripped[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableHeaderCandidate(line: string): boolean {
  return line.includes("|") && splitPipeCells(line).length >= 2;
}

export function splitTextAndTables(
  text: string,
  sourcePart: "shared_stem" | "stem" | "analysis",
): Array<SemanticTextBlock | SemanticTableBlock> {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: Array<SemanticTextBlock | SemanticTableBlock> = [];
  let textBuffer: string[] = [];

  const flushText = () => {
    const joined = textBuffer.join("\n").trim();
    if (joined) {
      blocks.push({ kind: "text", sourcePart, text: joined });
    }
    textBuffer = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const nextLine = lines[i + 1];
    if (
      nextLine !== undefined
      && isTableHeaderCandidate(line)
      && TABLE_SEPARATOR_RE.test(nextLine)
    ) {
      flushText();
      const headers = splitPipeCells(line);
      const rawLines = [line, nextLine];
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j]!;
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        const cells = splitPipeCells(rowLine);
        if (cells.length < 2) break;
        rows.push(cells);
        rawLines.push(rowLine);
        j += 1;
      }
      blocks.push({
        kind: "table",
        sourcePart,
        headers,
        rows,
        markdown: rawLines.join("\n"),
      });
      i = j - 1;
      continue;
    }
    textBuffer.push(line);
  }
  flushText();
  return blocks;
}

function buildAssetInfoMap(
  assets: Array<SemanticAssetInfo | QuestionAssetDto>,
): Map<string, SemanticAssetInfo> {
  const map = new Map<string, SemanticAssetInfo>();
  const derivBySource = new Map<string, string>();
  for (const a of assets) {
    if (a.assetKind === "display_derivative" && a.derivedFromAssetId) {
      derivBySource.set(a.derivedFromAssetId, a.id);
    }
  }
  for (const a of assets) {
    const info = a as SemanticAssetInfo;
    const derivId = info.displayDerivativeAssetId ?? derivBySource.get(a.id) ?? null;
    map.set(a.id, {
      ...info,
      displayDerivativeAssetId: derivId,
      displayDerivativeReady: info.displayDerivativeReady ?? Boolean(derivId),
    });
  }
  return map;
}

function resolveDiagramImageRef(
  assetId: string,
  versionId: string,
  diagramCount: number,
  activeAnnotations: QuestionAnnotationDto[],
  assetMap: Map<string, SemanticAssetInfo>,
): SemanticImageRefBlock {
  const info = assetMap.get(assetId);
  const mimeType = info?.mimeType ?? "image/png";
  const assetKind = info?.assetKind ?? "diagram_crop";
  const isBmp = isBmpMimeType(mimeType);
  const derivId = info?.displayDerivativeAssetId ?? null;
  const derivReady = Boolean(info?.displayDerivativeReady && derivId);
  const displayDerivativeStatus: SemanticImageRefBlock["displayDerivativeStatus"] = isBmp
    ? (derivReady ? "ready" : "missing")
    : "not_needed";

  const matchingAnns = activeAnnotations.filter((a) =>
    a.isActive
    && a.dimension === "image_semantics"
    && a.questionVersionId === versionId
    && (a.targetPart === assetId || (diagramCount === 1 && !a.targetPart)),
  );
  const picked =
    matchingAnns.find((a) => a.source === "teacher")
    ?? matchingAnns[matchingAnns.length - 1]
    ?? null;

  let semanticVerificationStatus: SemanticImageRefBlock["semanticVerificationStatus"] = "unverified";
  const missingInfo: string[] = [];

  if (picked) {
    if (picked.tag === "unreadable_diagram") {
      semanticVerificationStatus = "unreadable";
      if (picked.evidence) missingInfo.push(picked.evidence);
      else missingInfo.push("unreadable_diagram");
    } else if (picked.tag === "verified_diagram" || picked.tag === "decorative_diagram") {
      semanticVerificationStatus = picked.source === "teacher" ? "teacher_verified" : "ai_verified";
    }
  } else {
    missingInfo.push("unverified_critical_diagram");
  }

  if (displayDerivativeStatus === "missing") {
    missingInfo.push("missing_display_derivative");
  }

  return {
    kind: "image_ref",
    assetId,
    mimeType,
    assetKind,
    role: "diagram",
    displayDerivativeAssetId: derivId,
    displayDerivativeStatus,
    semanticDescription: picked?.description ?? null,
    semanticVerificationStatus,
    missingInfo,
  };
}

export function detectQuestionContentGaps(input: {
  currentVersion: QuestionVersionDto | null;
  annotations: QuestionAnnotationDto[];
  assets?: Array<SemanticAssetInfo | QuestionAssetDto>;
}): { contentGaps: ContentGapCode[]; imageRefs: SemanticImageRefBlock[] } {
  const { currentVersion, annotations } = input;
  const activeAnnotations = annotations.filter((a) => a.isActive);
  if (!currentVersion) {
    return { contentGaps: [], imageRefs: [] };
  }

  const gaps = new Set<ContentGapCode>();
  const textFields = [
    currentVersion.sharedStemText ?? "",
    currentVersion.stemText,
    ...currentVersion.options,
    currentVersion.answerText ?? "",
    currentVersion.analysisText ?? "",
  ];
  if (textFields.some((t) => UNRESOLVED_FORMULA_RE.test(t))) {
    gaps.add("unresolved_formula");
  }

  const assetMap = buildAssetInfoMap(input.assets ?? []);
  const diagramIds = currentVersion.diagramAssetIds;
  const imageRefs = diagramIds.map((assetId) =>
    resolveDiagramImageRef(assetId, currentVersion.id, diagramIds.length, activeAnnotations, assetMap),
  );

  for (const ref of imageRefs) {
    if (ref.semanticVerificationStatus === "unverified") {
      gaps.add("unverified_critical_diagram");
    }
    if (ref.semanticVerificationStatus === "unreadable") {
      gaps.add("unreadable_diagram");
    }
    if (ref.displayDerivativeStatus === "missing") {
      gaps.add("missing_display_derivative");
    }
  }

  const hasCurrentVersionCheck = activeAnnotations.some(
    (a) =>
      a.dimension === "prerequisite_check"
      && a.questionVersionId === currentVersion.id
      && (a.tag === "checked_with_prerequisites" || a.tag === "checked_none"),
  );
  const hasAnyOtherCheck = activeAnnotations.some(
    (a) =>
      a.dimension === "prerequisite_check"
      && a.questionVersionId !== currentVersion.id
      && (a.tag === "checked_with_prerequisites" || a.tag === "checked_none"),
  );
  if (!hasCurrentVersionCheck && hasAnyOtherCheck) {
    gaps.add("stale_version_check");
  }

  return { contentGaps: Array.from(gaps), imageRefs };
}

export function evaluatePrerequisiteVerification(input: {
  currentVersion: QuestionVersionDto | null;
  annotations: QuestionAnnotationDto[];
  assets?: Array<SemanticAssetInfo | QuestionAssetDto>;
  verificationMode?: "any_active" | "teacher_only";
}): PrerequisiteVerificationResult {
  const mode = input.verificationMode ?? "any_active";
  const activeAnnotations = input.annotations.filter((a) => a.isActive);
  const { contentGaps, imageRefs } = detectQuestionContentGaps({
    currentVersion: input.currentVersion,
    annotations: activeAnnotations,
    assets: input.assets,
  });

  if (!input.currentVersion) {
    return {
      tier: "unverified",
      eligible: false,
      reason: "missing_prerequisite_check",
      missingDimensions: ["prerequisite_check"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }

  const versionId = input.currentVersion.id;

  if (contentGaps.includes("unresolved_formula")) {
    return {
      tier: "unverified",
      eligible: false,
      reason: "unresolved_formula",
      missingDimensions: ["formula"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }
  if (contentGaps.includes("unreadable_diagram")) {
    return {
      tier: "unverified",
      eligible: false,
      reason: "unreadable_diagram",
      missingDimensions: ["image_semantics"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }
  if (contentGaps.includes("unverified_critical_diagram")) {
    return {
      tier: "unverified",
      eligible: false,
      reason: "unverified_critical_diagram",
      missingDimensions: ["image_semantics"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }

  const checkCandidates = activeAnnotations.filter(
    (a) =>
      a.dimension === "prerequisite_check"
      && a.questionVersionId === versionId
      && (a.tag === "checked_with_prerequisites" || a.tag === "checked_none"),
  );
  const checkAnn =
    checkCandidates.find((a) => a.source === "teacher")
    ?? checkCandidates[checkCandidates.length - 1]
    ?? null;

  if (!checkAnn) {
    const isStale = contentGaps.includes("stale_version_check");
    return {
      tier: "unverified",
      eligible: false,
      reason: isStale ? "stale_version_check" : "missing_prerequisite_check",
      missingDimensions: ["prerequisite_check"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }

  const versionBoundPrereqs = activeAnnotations.filter(
    (a) => a.dimension === "prerequisite_knowledge" && a.questionVersionId === versionId,
  );
  const prereqAnns = versionBoundPrereqs.length > 0
    ? versionBoundPrereqs
    : activeAnnotations.filter(
      (a) => a.dimension === "prerequisite_knowledge" && a.questionVersionId === null,
    );

  if (checkAnn.tag === "checked_with_prerequisites" && prereqAnns.length === 0) {
    return {
      tier: "unverified",
      eligible: false,
      reason: "missing_prerequisite_knowledge",
      missingDimensions: ["prerequisite_knowledge"],
      contentGaps,
      verificationBasis: null,
      verifiedPrerequisites: [],
      imageRefs,
    };
  }

  const allDiagramsTeacherVerified = imageRefs.every(
    (ref) => ref.semanticVerificationStatus === "teacher_verified",
  );
  const tier: PrerequisiteVerificationTier =
    checkAnn.source === "teacher" && allDiagramsTeacherVerified
      ? "teacher_verified"
      : "ai_checked";

  const verificationBasis: VerificationBasis = {
    tier,
    note: tier === "teacher_verified"
      ? "教师已确认当前版本整题前置核查"
      : "AI整题前置核查完成（仅供参考，不构成数学证明）",
    checkedVersionId: versionId,
    checkAnnotationId: checkAnn.id,
    checkTag: checkAnn.tag,
    prerequisiteTags: prereqAnns.map((a) => a.tag),
    diagramVerifiedCount: imageRefs.length,
  };

  const verifiedPrerequisites = prereqAnns.map((a) => ({
    tag: a.tag,
    dimension: a.dimension,
    source: a.source,
    evidence: a.evidence,
  }));

  const eligible = mode === "teacher_only"
    ? tier === "teacher_verified"
    : tier === "ai_checked" || tier === "teacher_verified";

  return {
    tier,
    eligible,
    reason: eligible ? null : "missing_teacher_verification",
    missingDimensions: eligible ? [] : ["teacher_verification"],
    contentGaps,
    verificationBasis,
    verifiedPrerequisites,
    imageRefs,
  };
}

export function buildQuestionSemanticIR(input: {
  questionId: string;
  currentVersion: QuestionVersionDto | null;
  annotations: QuestionAnnotationDto[];
  assets?: Array<SemanticAssetInfo | QuestionAssetDto>;
  includeAnswerAnalysis?: boolean;
}): SemanticIRResult {
  const { currentVersion, annotations, includeAnswerAnalysis = false } = input;
  if (!currentVersion) {
    return {
      questionId: input.questionId,
      versionId: null,
      versionNumber: null,
      blocks: [],
      tables: [],
      imageRefs: [],
      contentGaps: [],
      compactText: "",
    };
  }

  const { contentGaps, imageRefs } = detectQuestionContentGaps({
    currentVersion,
    annotations,
    assets: input.assets,
  });

  const blocks: SemanticBlock[] = [];
  if (currentVersion.sharedStemText?.trim()) {
    blocks.push(...splitTextAndTables(currentVersion.sharedStemText.trim(), "shared_stem"));
  }
  if (currentVersion.stemText.trim()) {
    blocks.push(...splitTextAndTables(currentVersion.stemText.trim(), "stem"));
  }
  if (currentVersion.options.length > 0) {
    const joinedOpts = currentVersion.options.map((o) => o.trim()).filter(Boolean).join("\n");
    if (joinedOpts) {
      blocks.push({ kind: "text", sourcePart: "options", text: joinedOpts });
    }
  }
  for (const ref of imageRefs) {
    blocks.push(ref);
  }
  if (includeAnswerAnalysis) {
    if (currentVersion.answerText?.trim()) {
      blocks.push({ kind: "text", sourcePart: "answer", text: currentVersion.answerText.trim() });
    }
    if (currentVersion.analysisText?.trim()) {
      blocks.push(...splitTextAndTables(currentVersion.analysisText.trim(), "analysis"));
    }
  }

  const tables = blocks.filter((b): b is SemanticTableBlock => b.kind === "table");
  const compactParts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "text") {
      compactParts.push(`[${block.sourcePart.toUpperCase()}] ${block.text}`);
    } else if (block.kind === "table") {
      compactParts.push(`[TABLE:${block.sourcePart.toUpperCase()}]\n${block.markdown}`);
    } else {
      const derivInfo = block.displayDerivativeAssetId ?? block.displayDerivativeStatus;
      const desc = block.semanticDescription ? ` ${block.semanticDescription}` : "";
      compactParts.push(
        `[IMAGE:${block.assetId}|${block.mimeType}|deriv=${derivInfo}|status=${block.semanticVerificationStatus}]${desc}`,
      );
    }
  }
  for (const gap of contentGaps) {
    compactParts.push(`[GAP:${gap}]`);
  }

  return {
    questionId: input.questionId,
    versionId: currentVersion.id,
    versionNumber: currentVersion.versionNumber,
    blocks,
    tables,
    imageRefs,
    contentGaps,
    compactText: compactParts.join("\n"),
  };
}

export interface AgentQuestionProjectionInput {
  tier: AgentDetailTier;
  questionId: string;
  subject: string;
  level: string;
  currentVersion: QuestionVersionDto | null;
  versions?: QuestionVersionDto[];
  appearances: QuestionSourceAppearanceDto[];
  annotations: QuestionAnnotationDto[];
  assets?: Array<SemanticAssetInfo | QuestionAssetDto>;
  responses?: unknown[];
  verification?: PrerequisiteVerificationResult;
  matchedTags?: string[];
  usageCount?: number;
  includeAnswerAnalysis?: boolean;
  includeResponses?: boolean;
  includeVersionHistory?: boolean;
  rawDetail?: unknown;
}

function buildCompactPreview(currentVersion: QuestionVersionDto | null): string {
  if (!currentVersion) return "";
  const combined = [currentVersion.sharedStemText ?? "", currentVersion.stemText]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ");
  return combined.length <= 160 ? combined : `${combined.slice(0, 157)}...`;
}

export function projectQuestionForAgent(input: AgentQuestionProjectionInput): Record<string, unknown> {
  const activeAnnotations = input.annotations.filter((a) => a.isActive);
  const verification = input.verification ?? evaluatePrerequisiteVerification({
    currentVersion: input.currentVersion,
    annotations: activeAnnotations,
    assets: input.assets,
  });

  const appearancesSummary = input.appearances.map((a) => {
    const pageInfo = a.pageStart !== null
      ? (a.pageEnd && a.pageEnd !== a.pageStart ? `@p${a.pageStart}-${a.pageEnd}` : `@p${a.pageStart}`)
      : "";
    const cross = a.hasCrossPage ? "[cross-page]" : "";
    return `${a.materialTitle}#${a.questionNo}${pageInfo}${cross}`;
  });

  const l0 = {
    tier: input.tier,
    questionId: input.questionId,
    subject: input.subject,
    level: input.level,
    currentVersionId: input.currentVersion?.id ?? null,
    versionNumber: input.currentVersion?.versionNumber ?? null,
    verificationTier: verification.tier,
    appearancesSummary,
    activeTagsCount: activeAnnotations.length,
    contentGaps: verification.contentGaps,
  };

  if (input.tier === "L0") {
    return l0;
  }

  const activeTags = Array.from(
    new Set(activeAnnotations.map((a) => `${a.dimension}:${a.tag}`)),
  );
  const l1 = {
    ...l0,
    compactPromptPreview: buildCompactPreview(input.currentVersion),
    activeTags,
    selectionEvidence: {
      verificationTier: verification.tier,
      verificationBasis: verification.verificationBasis,
      ...(input.matchedTags ? { matchedTags: input.matchedTags } : {}),
      ...(input.usageCount !== undefined ? { usageCount: input.usageCount } : {}),
    },
    diagramAssetIds: input.currentVersion?.diagramAssetIds ?? [],
  };

  if (input.tier === "L1") {
    return l1;
  }

  const semanticIR = buildQuestionSemanticIR({
    questionId: input.questionId,
    currentVersion: input.currentVersion,
    annotations: activeAnnotations,
    assets: input.assets,
    includeAnswerAnalysis: Boolean(input.includeAnswerAnalysis),
  });

  if (input.tier === "L2") {
    return {
      ...l1,
      semanticBlocks: semanticIR.blocks,
      tables: semanticIR.tables,
      imageRefs: semanticIR.imageRefs,
      compactText: semanticIR.compactText,
      ...(input.includeAnswerAnalysis
        ? {
          answerText: input.currentVersion?.answerText ?? null,
          analysisText: input.currentVersion?.analysisText ?? null,
        }
        : {}),
      ...(input.includeResponses && input.responses !== undefined
        ? { responses: input.responses }
        : {}),
      ...(input.includeVersionHistory && input.versions !== undefined
        ? { versions: input.versions }
        : {}),
    };
  }

  return {
    ...l1,
    semanticIR,
    currentVersion: input.currentVersion,
    versions: input.versions ?? [],
    appearances: input.appearances,
    annotations: input.annotations,
    assets: input.assets ?? [],
    responses: input.responses ?? [],
    ...(input.rawDetail && typeof input.rawDetail === "object" ? input.rawDetail : {}),
  };
}
