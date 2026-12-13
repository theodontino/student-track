import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  AssistLevelSchema,
  OutcomeSchema,
  ResponseClassificationSchema,
  SubmissionStatusSchema,
  type AssistLevel,
  type Outcome,
  type ResponseClassification,
  type SubmissionStatus,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import {
  isAssignedResponse,
  isIndependentCorrect,
  isSubmittedResponse,
} from "@/lib/question-bank/classification";
import {
  projectResponseLayers,
  safeParseJson,
  type ResponseLayersView,
} from "@/services/question-response-service";
import { ServiceError } from "@/services/service-error";

export type DenominatorMode = "submitted" | "assigned";
export type QuestionVersionMode = "latest" | "all";
export type EvidenceQuality = "has_explanation" | "option_only" | "image_only" | "missing_evidence";

export interface QuestionResponseMatrixParams {
  classIds?: string[];
  questionIds?: string[];
  studentIds?: string[];
  sessionIds?: string[];
  classifications?: ResponseClassification[];
  questionVersionMode?: QuestionVersionMode;
}

export interface RateMetric {
  numerator: number;
  denominator: number;
  ratio: number | null;
  display: string;
}

export interface MatrixCell extends ResponseLayersView {
  responseId: string | null;
  questionId: string;
  questionVersionId: string | null;
  questionVersionNumber: number | null;
  isOutdatedVersion: boolean;
  sessionId: string | null;
  occurredAt: string | null;
  submissionStatus: SubmissionStatus;
  assistLevel: AssistLevel;
  outcome: Outcome;
  classification: ResponseClassification;
  evidenceQuality: EvidenceQuality;
  attemptCount: number;
}

export interface MatrixRow {
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string | null;
  cells: Record<string, MatrixCell>;
}

export interface MatrixSummary {
  studentCount: number;
  questionCount: number;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  classificationCounts: Record<ResponseClassification, number>;
  submissionStatusCounts: Record<SubmissionStatus, number>;
  evidenceCredibilitySummary: {
    totalSubmitted: number;
    withExplanationCount: number;
    optionOnlyCount: number;
    imageOnlyCount: number;
    missingEvidenceCount: number;
    insufficientEvidenceCount: number;
    promptedCorrectBreakdown: {
      total: number;
      withExplanationCount: number;
      optionOnlyCount: number;
      imageOnlyCount: number;
      missingEvidenceCount: number;
      insufficientEvidenceCount: number;
      explainedStudentIds: string[];
      insufficientStudentIds: string[];
      commonInitialExpressions: Array<{
        expression: string;
        count: number;
        studentIds: string[];
      }>;
    };
  };
}

export interface MatrixColumn {
  questionId: string;
  subject: string;
  level: string;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  stemText: string | null;
  appearancesSummary: Array<{
    materialId: string;
    materialTitle: string;
    questionNo: string;
    pageStart: number;
    pageEnd: number;
  }>;
  questionStats: {
    submittedCount: number;
    assignedCount: number;
    independentCorrectCount: number;
    independentCorrectRateBySubmitted: RateMetric;
    independentCorrectRateByAssigned: RateMetric;
    classificationCounts: Record<ResponseClassification, number>;
  };
}

export interface QuestionResponseMatrixResult {
  filters: {
    classIds: string[];
    questionIds: string[];
    studentIds: string[];
    sessionIds: string[];
    classifications: ResponseClassification[];
    questionVersionMode: QuestionVersionMode;
  };
  columns: MatrixColumn[];
  rows: MatrixRow[];
  summary: MatrixSummary;
}

const OPTION_ONLY_PATTERN = /^[A-Ha-h](?:\s*[,，、/]\s*[A-Ha-h])*$|^[TFtf√×]$/;

export function classifyResponseEvidence(input: {
  submissionStatus: SubmissionStatus;
  initialAnswerText: string | null;
  initialImageAssetId: string | null;
}): EvidenceQuality {
  if (input.submissionStatus !== "submitted") {
    return "missing_evidence";
  }
  const text = (input.initialAnswerText ?? "").trim();
  if (!text) {
    return input.initialImageAssetId ? "image_only" : "missing_evidence";
  }
  const stripped = text
    .replace(/^(?:选|选项|答案)[:：\s]*/u, "")
    .replace(/^[（(]\s*([A-Ha-h])\s*[)）]\.?$/u, "$1")
    .replace(/\.+$/, "")
    .trim();
  if (OPTION_ONLY_PATTERN.test(stripped)) {
    return "option_only";
  }
  return "has_explanation";
}

function makeRate(numerator: number, denominator: number): RateMetric {
  return {
    numerator,
    denominator,
    ratio: denominator > 0 ? numerator / denominator : null,
    display: `${numerator}/${denominator}`,
  };
}

function emptyClassificationCounts(): Record<ResponseClassification, number> {
  return {
    independent_correct: 0,
    prompted_correct: 0,
    prompted_wrong: 0,
    independent_wrong: 0,
    missing: 0,
    unknown: 0,
  };
}

export function computeMatrixSummary(
  rows: MatrixRow[],
  questionIds: string[],
): MatrixSummary {
  const classificationCounts = emptyClassificationCounts();
  const submissionStatusCounts: Record<SubmissionStatus, number> = {
    submitted: 0,
    missing: 0,
    not_assigned: 0,
  };

  let submittedCount = 0;
  let assignedCount = 0;
  let independentCorrectCount = 0;
  let withExplanationCount = 0;
  let optionOnlyCount = 0;
  let imageOnlyCount = 0;
  let missingEvidenceCount = 0;

  let pcTotal = 0;
  let pcExplained = 0;
  let pcOptionOnly = 0;
  let pcImageOnly = 0;
  let pcMissingEvidence = 0;
  const explainedStudentIds: string[] = [];
  const insufficientStudentIds: string[] = [];
  const expressionGroups = new Map<string, { expression: string; studentIds: Set<string> }>();

  for (const row of rows) {
    for (const qId of questionIds) {
      const cell = row.cells[qId];
      if (!cell) continue;
      classificationCounts[cell.classification] += 1;
      submissionStatusCounts[cell.submissionStatus] += 1;

      if (isSubmittedResponse(cell.submissionStatus)) submittedCount += 1;
      if (isAssignedResponse(cell.submissionStatus)) assignedCount += 1;
      if (isIndependentCorrect(cell.classification)) independentCorrectCount += 1;

      if (isSubmittedResponse(cell.submissionStatus)) {
        if (cell.evidenceQuality === "has_explanation") withExplanationCount += 1;
        else if (cell.evidenceQuality === "option_only") optionOnlyCount += 1;
        else if (cell.evidenceQuality === "image_only") imageOnlyCount += 1;
        else missingEvidenceCount += 1;
      }

      if (cell.classification === "prompted_correct") {
        pcTotal += 1;
        if (cell.evidenceQuality === "has_explanation") {
          pcExplained += 1;
          explainedStudentIds.push(row.studentId);
          const rawExpr = (cell.originalLayer.initialAnswerText ?? "").trim();
          const key = rawExpr.replace(/\s+/g, " ");
          if (key) {
            const existing = expressionGroups.get(key) ?? { expression: rawExpr, studentIds: new Set<string>() };
            existing.studentIds.add(row.studentId);
            expressionGroups.set(key, existing);
          }
        } else {
          if (cell.evidenceQuality === "option_only") {
            pcOptionOnly += 1;
            insufficientStudentIds.push(row.studentId);
          } else if (cell.evidenceQuality === "image_only") {
            pcImageOnly += 1;
          } else {
            pcMissingEvidence += 1;
            insufficientStudentIds.push(row.studentId);
          }
        }
      }
    }
  }

  const commonInitialExpressions = Array.from(expressionGroups.values())
    .map((entry) => ({
      expression: entry.expression,
      count: entry.studentIds.size,
      studentIds: Array.from(entry.studentIds),
    }))
    .sort((a, b) => b.count - a.count || a.expression.localeCompare(b.expression));

  return {
    studentCount: rows.length,
    questionCount: questionIds.length,
    submittedCount,
    assignedCount,
    independentCorrectCount,
    independentCorrectRateBySubmitted: makeRate(independentCorrectCount, submittedCount),
    independentCorrectRateByAssigned: makeRate(independentCorrectCount, assignedCount),
    classificationCounts,
    submissionStatusCounts,
    evidenceCredibilitySummary: {
      totalSubmitted: submittedCount,
      withExplanationCount,
      optionOnlyCount,
      imageOnlyCount,
      missingEvidenceCount,
      insufficientEvidenceCount: optionOnlyCount + missingEvidenceCount,
      promptedCorrectBreakdown: {
        total: pcTotal,
        withExplanationCount: pcExplained,
        optionOnlyCount: pcOptionOnly,
        imageOnlyCount: pcImageOnly,
        missingEvidenceCount: pcMissingEvidence,
        insufficientEvidenceCount: pcOptionOnly + pcMissingEvidence,
        explainedStudentIds,
        insufficientStudentIds,
        commonInitialExpressions,
      },
    },
  };
}

function makeNotAssignedCell(questionId: string): MatrixCell {
  return {
    responseId: null,
    questionId,
    questionVersionId: null,
    questionVersionNumber: null,
    isOutdatedVersion: false,
    sessionId: null,
    occurredAt: null,
    submissionStatus: "not_assigned",
    assistLevel: "unknown",
    outcome: "ungraded",
    classification: "unknown",
    evidenceQuality: "missing_evidence",
    attemptCount: 0,
    originalLayer: {
      initialAnswerText: null,
      initialImageAssetId: null,
      initialLocator: null,
      prompts: [],
      revisedAnswerText: null,
      revisedImageAssetId: null,
    },
    gradingLayer: {
      score: null,
      maxScore: null,
      outcome: "ungraded",
    },
    aiDiagnosisLayer: null,
    teacherLayer: {
      teacherComment: null,
    },
  };
}

function normalizeIdList(values?: string[]): string[] {
  return Array.from(new Set((values ?? []).map((v) => v.trim()).filter(Boolean)));
}

export async function buildQuestionResponseMatrix(
  params: QuestionResponseMatrixParams = {},
): Promise<QuestionResponseMatrixResult> {
  const classIds = normalizeIdList(params.classIds);
  const requestedQuestionIds = normalizeIdList(params.questionIds);
  const studentIds = normalizeIdList(params.studentIds);
  const sessionIds = normalizeIdList(params.sessionIds);
  const classifications = Array.from(new Set(params.classifications ?? []));
  const questionVersionMode: QuestionVersionMode = params.questionVersionMode ?? "all";

  const rawResponses = await prisma.studentQuestionResponse.findMany({
    where: {
      ...(requestedQuestionIds.length > 0 ? { questionId: { in: requestedQuestionIds } } : {}),
      ...(classIds.length > 0 ? { classId: { in: classIds } } : {}),
      ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
      ...(sessionIds.length > 0 ? { sessionId: { in: sessionIds } } : {}),
    },
    include: {
      student: { select: { id: true, name: true, studentId: true } },
      class: { select: { id: true, name: true, code: true } },
      questionVersion: { select: { id: true, versionNumber: true } },
    },
    orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const effectiveQuestionIds = requestedQuestionIds.length > 0
    ? requestedQuestionIds
    : Array.from(new Set(rawResponses.map((r) => r.questionId)));

  const questions = effectiveQuestionIds.length > 0
    ? await prisma.question.findMany({
      where: { id: { in: effectiveQuestionIds } },
      include: {
        versions: { orderBy: { versionNumber: "asc" } },
        appearances: { include: { material: true }, orderBy: { createdAt: "asc" } },
      },
    })
    : [];

  const questionMap = new Map(questions.map((q) => [q.id, q]));

  // Collapse per (studentId, questionId): one entry per student-question in the same scope.
  const collapsedMap = new Map<string, {
    row: (typeof rawResponses)[number];
    attemptCount: number;
  }>();

  for (const resp of rawResponses) {
    const q = questionMap.get(resp.questionId);
    if (questionVersionMode === "latest" && q?.currentVersionId && resp.questionVersionId !== q.currentVersionId) {
      continue;
    }
    const key = `${resp.studentId}::${resp.questionId}`;
    const prev = collapsedMap.get(key);
    collapsedMap.set(key, {
      row: resp,
      attemptCount: (prev?.attemptCount ?? 0) + 1,
    });
  }

  const studentMetaMap = new Map<string, {
    studentId: string;
    studentName: string;
    studentCode: string;
    classId: string | null;
    className: string | null;
  }>();

  for (const entry of collapsedMap.values()) {
    const { row } = entry;
    const classification = ResponseClassificationSchema.parse(row.classification);
    if (classifications.length > 0 && !classifications.includes(classification)) {
      continue;
    }
    if (!studentMetaMap.has(row.studentId)) {
      studentMetaMap.set(row.studentId, {
        studentId: row.student.id,
        studentName: row.student.name,
        studentCode: row.student.studentId,
        classId: row.classId,
        className: row.class ? (row.class.name ?? row.class.code) : null,
      });
    }
  }

  if (classifications.length === 0 && (classIds.length > 0 || studentIds.length > 0)) {
    const enrollments = await prisma.studentClassEnrollment.findMany({
      where: {
        rosterStatus: "ACTIVE",
        ...(classIds.length > 0 ? { classId: { in: classIds } } : {}),
        ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
      },
      include: {
        student: { select: { id: true, name: true, studentId: true } },
        class: { select: { id: true, name: true, code: true } },
      },
    });
    for (const e of enrollments) {
      if (!studentMetaMap.has(e.student.id)) {
        studentMetaMap.set(e.student.id, {
          studentId: e.student.id,
          studentName: e.student.name,
          studentCode: e.student.studentId,
          classId: e.classId,
          className: e.class.name ?? e.class.code,
        });
      }
    }
  }

  const sortedStudents = Array.from(studentMetaMap.values()).sort((a, b) =>
    (a.className ?? "").localeCompare(b.className ?? "")
    || a.studentName.localeCompare(b.studentName)
    || a.studentId.localeCompare(b.studentId));

  const orderedQuestionIds = questions.map((q) => q.id);

  const rows: MatrixRow[] = sortedStudents.map((student) => {
    const cells: Record<string, MatrixCell> = {};
    for (const qId of orderedQuestionIds) {
      const q = questionMap.get(qId);
      const collapsed = collapsedMap.get(`${student.studentId}::${qId}`);
      if (!collapsed) {
        if (classifications.length === 0) {
          cells[qId] = makeNotAssignedCell(qId);
        }
        continue;
      }
      const { row, attemptCount } = collapsed;
      const classification = ResponseClassificationSchema.parse(row.classification);
      if (classifications.length > 0 && !classifications.includes(classification)) {
        continue;
      }
      const submissionStatus = SubmissionStatusSchema.parse(row.submissionStatus);
      const layers = projectResponseLayers(row);
      cells[qId] = {
        responseId: row.id,
        questionId: qId,
        questionVersionId: row.questionVersionId,
        questionVersionNumber: row.questionVersion.versionNumber,
        isOutdatedVersion: Boolean(q?.currentVersionId && row.questionVersionId !== q.currentVersionId),
        sessionId: row.sessionId,
        occurredAt: row.occurredAt,
        submissionStatus,
        assistLevel: AssistLevelSchema.parse(row.assistLevel),
        outcome: OutcomeSchema.parse(row.outcome),
        classification,
        evidenceQuality: classifyResponseEvidence({
          submissionStatus,
          initialAnswerText: row.initialAnswerText,
          initialImageAssetId: row.initialImageAssetId,
        }),
        attemptCount,
        ...layers,
      };
    }
    return { ...student, cells };
  });

  const columns: MatrixColumn[] = questions.map((q) => {
    const currentVersion = (q.currentVersionId
      ? q.versions.find((v) => v.id === q.currentVersionId)
      : null) ?? q.versions.at(-1) ?? null;
    const colSummary = computeMatrixSummary(rows, [q.id]);
    return {
      questionId: q.id,
      subject: q.subject,
      level: q.level,
      currentVersionId: q.currentVersionId,
      currentVersionNumber: currentVersion?.versionNumber ?? null,
      stemText: currentVersion?.stemText ?? null,
      appearancesSummary: q.appearances.map((a) => ({
        materialId: a.materialId,
        materialTitle: a.material.title,
        questionNo: a.questionNo,
        pageStart: a.pageStart,
        pageEnd: a.pageEnd,
      })),
      questionStats: {
        submittedCount: colSummary.submittedCount,
        assignedCount: colSummary.assignedCount,
        independentCorrectCount: colSummary.independentCorrectCount,
        independentCorrectRateBySubmitted: colSummary.independentCorrectRateBySubmitted,
        independentCorrectRateByAssigned: colSummary.independentCorrectRateByAssigned,
        classificationCounts: colSummary.classificationCounts,
      },
    };
  });

  return {
    filters: {
      classIds,
      questionIds: requestedQuestionIds,
      studentIds,
      sessionIds,
      classifications,
      questionVersionMode,
    },
    columns,
    rows,
    summary: computeMatrixSummary(rows, orderedQuestionIds),
  };
}

const selectionIdSchema = z.string().trim().regex(/^sel_[A-Za-z0-9]{6,16}$/);
const denominatorModeSchema = z.enum(["submitted", "assigned"]);

export interface CreateSelectionSnapshotParams {
  reportKind?: string;
  filters?: QuestionResponseMatrixParams;
  selectedStudentIds?: string[];
  selectedQuestionIds?: string[];
  denominatorMode?: DenominatorMode;
}

export interface SelectionSnapshotRecordView {
  selectionId: string;
  reportKind: string;
  denominatorMode: DenominatorMode;
  dataFingerprint: string;
  selectedStudentIds: string[];
  selectedQuestionIds: string[];
  filters: QuestionResponseMatrixResult["filters"];
  snapshot: QuestionResponseMatrixResult;
  createdAt: string;
}

export interface ResolveSelectionSnapshotResult {
  selectionId: string;
  reportKind: string;
  denominatorMode: DenominatorMode;
  filters: QuestionResponseMatrixResult["filters"];
  selectedStudentIds: string[];
  selectedQuestionIds: string[];
  originalSnapshot: QuestionResponseMatrixResult;
  currentSnapshot: QuestionResponseMatrixResult;
  originalFingerprint: string;
  currentFingerprint: string;
  dataChangedSinceSnapshot: boolean;
  changeSummary: string[];
  restrictedByAuthorization: boolean;
  createdAt: string;
}

function generateSelectionId(): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const bytes = randomBytes(9);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += alphabet[bytes[i]! % alphabet.length];
  }
  return `sel_${suffix}`;
}

async function computeSelectionFingerprint(
  filters: QuestionResponseMatrixResult["filters"],
  questionIds: string[],
): Promise<string> {
  const effectiveQIds = normalizeIdList(
    questionIds.length > 0 ? questionIds : filters.questionIds,
  );
  const [questions, responses] = await Promise.all([
    effectiveQIds.length > 0
      ? prisma.question.findMany({
        where: { id: { in: effectiveQIds } },
        select: {
          id: true,
          currentVersionId: true,
          updatedAt: true,
          versions: { select: { id: true, versionNumber: true }, orderBy: { versionNumber: "asc" } },
        },
        orderBy: { id: "asc" },
      })
      : Promise.resolve([]),
    prisma.studentQuestionResponse.findMany({
      where: {
        ...(effectiveQIds.length > 0 ? { questionId: { in: effectiveQIds } } : {}),
        ...(filters.classIds.length > 0 ? { classId: { in: filters.classIds } } : {}),
        ...(filters.studentIds.length > 0 ? { studentId: { in: filters.studentIds } } : {}),
        ...(filters.sessionIds.length > 0 ? { sessionId: { in: filters.sessionIds } } : {}),
        ...(filters.classifications.length > 0
          ? { classification: { in: filters.classifications } }
          : {}),
      },
      select: {
        id: true,
        questionId: true,
        questionVersionId: true,
        studentId: true,
        classId: true,
        sessionId: true,
        occurredAt: true,
        submissionStatus: true,
        assistLevel: true,
        outcome: true,
        classification: true,
        initialAnswerText: true,
        revisedAnswerText: true,
        promptsJson: true,
        score: true,
        maxScore: true,
        teacherComment: true,
        aiDiagnosisJson: true,
        updatedAt: true,
      },
      orderBy: { id: "asc" },
    }),
  ]);

  const payload = {
    filters,
    questions: questions.map((q) => ({
      id: q.id,
      currentVersionId: q.currentVersionId,
      versions: q.versions,
    })),
    responses: responses.map((r) => ({
      ...r,
      updatedAt: r.updatedAt.toISOString(),
    })),
  };

  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export async function createReportSelectionSnapshot(
  params: CreateSelectionSnapshotParams = {},
): Promise<SelectionSnapshotRecordView> {
  const reportKind = (params.reportKind ?? "question_response_matrix").trim() || "question_response_matrix";
  const denominatorMode = denominatorModeSchema.parse(params.denominatorMode ?? "submitted");

  const matrix = await buildQuestionResponseMatrix(params.filters ?? {});
  const selectedStudentIds = params.selectedStudentIds?.length
    ? normalizeIdList(params.selectedStudentIds)
    : matrix.rows.map((r) => r.studentId);
  const selectedQuestionIds = params.selectedQuestionIds?.length
    ? normalizeIdList(params.selectedQuestionIds)
    : matrix.columns.map((c) => c.questionId);

  const dataFingerprint = await computeSelectionFingerprint(matrix.filters, selectedQuestionIds);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = generateSelectionId();
    try {
      const created = await prisma.reportSelectionSnapshot.create({
        data: {
          id,
          reportKind,
          filtersJson: JSON.stringify(matrix.filters),
          selectedIdsJson: JSON.stringify({
            studentIds: selectedStudentIds,
            questionIds: selectedQuestionIds,
          }),
          denominatorMode,
          dataFingerprint,
          snapshotSummaryJson: JSON.stringify(matrix),
        },
      });
      return {
        selectionId: created.id,
        reportKind: created.reportKind,
        denominatorMode,
        dataFingerprint: created.dataFingerprint,
        selectedStudentIds,
        selectedQuestionIds,
        filters: matrix.filters,
        snapshot: matrix,
        createdAt: created.createdAt.toISOString(),
      };
    } catch (error) {
      if (
        typeof error === "object"
        && error !== null
        && "code" in error
        && (error as { code?: string }).code === "P2002"
        && attempt < 4
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new ServiceError("无法生成唯一选区快照 ID", 500);
}

function filterMatrixByRows(
  matrix: QuestionResponseMatrixResult,
  allowedRows: MatrixRow[],
): QuestionResponseMatrixResult {
  const questionIds = matrix.columns.map((c) => c.questionId);
  const columns = matrix.columns.map((col) => {
    const colSummary = computeMatrixSummary(allowedRows, [col.questionId]);
    return {
      ...col,
      questionStats: {
        submittedCount: colSummary.submittedCount,
        assignedCount: colSummary.assignedCount,
        independentCorrectCount: colSummary.independentCorrectCount,
        independentCorrectRateBySubmitted: colSummary.independentCorrectRateBySubmitted,
        independentCorrectRateByAssigned: colSummary.independentCorrectRateByAssigned,
        classificationCounts: colSummary.classificationCounts,
      },
    };
  });
  return {
    ...matrix,
    columns,
    rows: allowedRows,
    summary: computeMatrixSummary(allowedRows, questionIds),
  };
}

function buildChangeSummary(
  original: QuestionResponseMatrixResult,
  current: QuestionResponseMatrixResult,
  changed: boolean,
): string[] {
  if (!changed) return [];
  const diffs: string[] = [];
  if (original.summary.submittedCount !== current.summary.submittedCount) {
    diffs.push(`已交人数: ${original.summary.submittedCount} -> ${current.summary.submittedCount}`);
  }
  if (original.summary.assignedCount !== current.summary.assignedCount) {
    diffs.push(`已布置人数: ${original.summary.assignedCount} -> ${current.summary.assignedCount}`);
  }
  if (original.summary.independentCorrectCount !== current.summary.independentCorrectCount) {
    diffs.push(`独立答对人数: ${original.summary.independentCorrectCount} -> ${current.summary.independentCorrectCount}`);
  }
  for (const origCol of original.columns) {
    const currCol = current.columns.find((c) => c.questionId === origCol.questionId);
    if (currCol && currCol.currentVersionId !== origCol.currentVersionId) {
      diffs.push(
        `题目 ${origCol.questionId} 版本变更: v${origCol.currentVersionNumber ?? "?"} -> v${currCol.currentVersionNumber ?? "?"}`,
      );
    }
  }
  if (diffs.length === 0) {
    diffs.push("选区底层作答内容或版本元数据已更新");
  }
  return diffs;
}

export async function resolveReportSelectionSnapshot(
  selectionId: string,
  authorization?: {
    authorizedStudentIds?: string[];
    authorizedClassIds?: string[];
  },
): Promise<ResolveSelectionSnapshotResult> {
  const parsedId = selectionIdSchema.safeParse(selectionId);
  if (!parsedId.success) {
    throw new ServiceError("无效的选区快照引用格式", 400);
  }

  const record = await prisma.reportSelectionSnapshot.findUnique({
    where: { id: parsedId.data },
  });
  if (!record) {
    throw new ServiceError(`选区快照不存在: ${parsedId.data}`, 404);
  }

  const filters = safeParseJson<QuestionResponseMatrixResult["filters"]>(record.filtersJson, {
    classIds: [],
    questionIds: [],
    studentIds: [],
    sessionIds: [],
    classifications: [],
    questionVersionMode: "all",
  });
  const selectedIds = safeParseJson<{ studentIds?: string[]; questionIds?: string[] }>(
    record.selectedIdsJson,
    {},
  );
  const rawOriginalSnapshot = safeParseJson<QuestionResponseMatrixResult>(
    record.snapshotSummaryJson,
    {
      filters,
      columns: [],
      rows: [],
      summary: computeMatrixSummary([], []),
    },
  );

  const selectedStudentIds = selectedIds.studentIds ?? rawOriginalSnapshot.rows.map((r) => r.studentId);
  const selectedQuestionIds = selectedIds.questionIds ?? rawOriginalSnapshot.columns.map((c) => c.questionId);

  const hasStudentAuth = authorization?.authorizedStudentIds !== undefined;
  const hasClassAuth = authorization?.authorizedClassIds !== undefined;
  const allowedStudentSet = new Set(authorization?.authorizedStudentIds ?? []);
  const allowedClassSet = new Set(authorization?.authorizedClassIds ?? []);

  let originalSnapshot = rawOriginalSnapshot;
  let restrictedByAuthorization = false;
  let effectiveAuthorizedStudentIds = filters.studentIds;
  let effectiveAuthorizedClassIds = filters.classIds;
  let effectiveSelectedStudentIds = selectedStudentIds;

  if (hasStudentAuth || hasClassAuth) {
    if (hasClassAuth && filters.classIds.length > 0) {
      const classOverlap = filters.classIds.filter((cid) => allowedClassSet.has(cid));
      if (classOverlap.length === 0) {
        throw new ServiceError("无权访问该选区关联班级的数据", 403);
      }
      effectiveAuthorizedClassIds = classOverlap;
    } else if (hasClassAuth) {
      effectiveAuthorizedClassIds = Array.from(allowedClassSet);
    }

    if (hasStudentAuth && selectedStudentIds.length > 0) {
      const studentOverlap = selectedStudentIds.filter((sid) => allowedStudentSet.has(sid));
      if (studentOverlap.length === 0) {
        throw new ServiceError("无权访问该选区关联学生的数据", 403);
      }
    }

    const authorizedRows = rawOriginalSnapshot.rows.filter((row) => {
      if (hasStudentAuth && !allowedStudentSet.has(row.studentId)) return false;
      if (hasClassAuth && (!row.classId || !allowedClassSet.has(row.classId))) return false;
      return true;
    });

    if (rawOriginalSnapshot.rows.length > 0 && authorizedRows.length === 0) {
      throw new ServiceError("无权访问该选区范围的学生数据", 403);
    }

    if (authorizedRows.length < rawOriginalSnapshot.rows.length) {
      restrictedByAuthorization = true;
      originalSnapshot = filterMatrixByRows(rawOriginalSnapshot, authorizedRows);
      effectiveSelectedStudentIds = authorizedRows.map((r) => r.studentId);
    }

    if (hasStudentAuth) {
      const baseStudents = filters.studentIds.length > 0
        ? filters.studentIds.filter((sid) => allowedStudentSet.has(sid))
        : Array.from(allowedStudentSet);
      if (baseStudents.length === 0) {
        throw new ServiceError("无权访问该选区范围的学生数据", 403);
      }
      effectiveAuthorizedStudentIds = baseStudents;
    }
  }

  const currentFilters: QuestionResponseMatrixParams = {
    ...filters,
    classIds: effectiveAuthorizedClassIds,
    studentIds: effectiveAuthorizedStudentIds,
  };
  const currentSnapshot = await buildQuestionResponseMatrix(currentFilters);
  const currentFingerprint = await computeSelectionFingerprint(filters, selectedQuestionIds);
  const dataChangedSinceSnapshot = currentFingerprint !== record.dataFingerprint;

  return {
    selectionId: record.id,
    reportKind: record.reportKind,
    denominatorMode: denominatorModeSchema.parse(record.denominatorMode),
    filters,
    selectedStudentIds: effectiveSelectedStudentIds,
    selectedQuestionIds,
    originalSnapshot,
    currentSnapshot,
    originalFingerprint: record.dataFingerprint,
    currentFingerprint,
    dataChangedSinceSnapshot,
    changeSummary: buildChangeSummary(originalSnapshot, currentSnapshot, dataChangedSinceSnapshot),
    restrictedByAuthorization,
    createdAt: record.createdAt.toISOString(),
  };
}
