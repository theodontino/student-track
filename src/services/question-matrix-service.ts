import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  AssistLevelSchema,
  OutcomeSchema,
  ResponseClassificationSchema,
  SubmissionStatusSchema,
  type AssistLevel,
  type Outcome,
  type MatrixClassification,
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
  semesterId?: string;
  classIds?: string[];
  questionIds?: string[];
  studentIds?: string[];
  sessionIds?: string[];
  classifications?: MatrixClassification[];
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
  sourceAppearanceId: string | null;
  occurredAt: string | null;
  submissionStatus: SubmissionStatus | "not_collected";
  assistLevel: AssistLevel;
  outcome: Outcome;
  classification: ResponseClassification;
  evidenceQuality: EvidenceQuality;
  attemptCount: number;
}

export interface MatrixRow {
  sessionId: string | null;
  sessionCode: string | null;
  studentId: string;
  studentName: string;
  studentCode: string;
  classId: string | null;
  className: string | null;
  cells: Record<string, MatrixCell>;
}

export interface MatrixSummary {
  aggregation: "latest_per_student_class_session_question";
  ungradedCount: number;
  unknownCount: number;
  studentCount: number;
  questionCount: number;
  submittedCount: number;
  assignedCount: number;
  independentCorrectCount: number;
  independentCorrectRateBySubmitted: RateMetric;
  independentCorrectRateByAssigned: RateMetric;
  classificationCounts: Record<ResponseClassification, number>;
  submissionStatusCounts: Record<SubmissionStatus | "not_collected", number>;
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
    pageStart: number | null;
    pageEnd: number | null;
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
    semesterId?: string;
    classIds: string[];
    questionIds: string[];
    studentIds: string[];
    sessionIds: string[];
    classifications: MatrixClassification[];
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
  const submissionStatusCounts: Record<SubmissionStatus | "not_collected", number> = {
    submitted: 0,
    missing: 0,
    not_assigned: 0,
    not_collected: 0,
  };

  let ungradedCount = 0;
  let unknownCount = 0;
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
      submissionStatusCounts[cell.submissionStatus] += 1;
      if (cell.submissionStatus === "not_collected") continue;
      if (cell.submissionStatus === "submitted" && cell.outcome === "ungraded") ungradedCount++;
      else if (cell.submissionStatus === "submitted" && cell.classification === "unknown") unknownCount++;
      if (cell.submissionStatus !== "not_assigned" && !(cell.submissionStatus === "submitted" && cell.outcome === "ungraded")) {
        classificationCounts[cell.classification] += 1;
      }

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
            insufficientStudentIds.push(row.studentId);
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
    aggregation: "latest_per_student_class_session_question",
    ungradedCount, unknownCount,
    studentCount: new Set(rows.map(r => r.studentId)).size,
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
      insufficientEvidenceCount: optionOnlyCount + imageOnlyCount + missingEvidenceCount,
      promptedCorrectBreakdown: {
        total: pcTotal,
        withExplanationCount: pcExplained,
        optionOnlyCount: pcOptionOnly,
        imageOnlyCount: pcImageOnly,
        missingEvidenceCount: pcMissingEvidence,
        insufficientEvidenceCount: pcOptionOnly + pcImageOnly + pcMissingEvidence,
        explainedStudentIds: normalizeIdList(explainedStudentIds),
        insufficientStudentIds: normalizeIdList(insufficientStudentIds),
        commonInitialExpressions,
      },
    },
  };
}

function makeUncollectedCell(questionId: string, sessionId: string | null): MatrixCell {
  return {
    responseId: null,
    questionId,
    questionVersionId: null,
    questionVersionNumber: null,
    isOutdatedVersion: false,
    sessionId,
    occurredAt: null,
    sourceAppearanceId: null,
    submissionStatus: "not_collected",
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

  const matches = (row: { submissionStatus: string; outcome: string; classification: string }) => {
    const state = row.submissionStatus === "not_assigned" ? "not_assigned"
      : row.submissionStatus === "submitted" && row.outcome === "ungraded" ? "ungraded"
      : ResponseClassificationSchema.parse(row.classification);
    return !classifications.length || classifications.includes(state);
  };
  const rawResponses = await prisma.studentQuestionResponse.findMany({
    where: {
      AND: [
        ...(params.semesterId ? [{ OR: [{ class: { semesterId: params.semesterId } }, { session: { semesterId: params.semesterId } }] }] : []),
        { OR: [{ classId: null }, { class: { deletedAt: null, semester: { deletedAt: null } } }] },
        { OR: [{ sessionId: null }, { session: { semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }] } }] },
      ],
      ...(requestedQuestionIds.length > 0 ? { questionId: { in: requestedQuestionIds } } : {}),
      ...(classIds.length > 0 ? { classId: { in: classIds } } : {}),
      ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
      ...(sessionIds.length > 0 ? { sessionId: { in: sessionIds } } : {}),
    },
    include: {
      student: { select: { id: true, name: true, studentId: true } },
      class: { select: { id: true, name: true, code: true } },
      session: { select: { code: true } },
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

  // Each lesson is a distinct observation. Later submissions supersede missing records only in that lesson.
  const scopeKey = (r: { studentId: string; classId: string | null; sessionId: string | null }) =>
    JSON.stringify([r.studentId, r.classId, r.sessionId]);
  const collapsedMap = new Map<string, {
    row: (typeof rawResponses)[number];
    attemptCount: number;
  }>();

  for (const resp of rawResponses) {
    const q = questionMap.get(resp.questionId);
    if (questionVersionMode === "latest" && q?.currentVersionId && resp.questionVersionId !== q.currentVersionId) {
      continue;
    }
    const key = `${scopeKey(resp)}::${resp.questionId}`;
    const prev = collapsedMap.get(key);
    collapsedMap.set(key, {
      row: resp,
      attemptCount: (prev?.attemptCount ?? 0) + 1,
    });
  }

  const studentMetaMap = new Map<string, {
    sessionId: string | null;
    sessionCode: string | null;
    studentId: string;
    studentName: string;
    studentCode: string;
    classId: string | null;
    className: string | null;
  }>();

  for (const entry of collapsedMap.values()) {
    const { row } = entry;
    if (!matches(row) && !classifications.includes("not_collected")) {
      continue;
    }
    if (!studentMetaMap.has(scopeKey(row))) {
      studentMetaMap.set(scopeKey(row), {
        sessionId: row.sessionId, sessionCode: row.session?.code ?? null,
        studentId: row.student.id,
        studentName: row.student.name,
        studentCode: row.student.studentId,
        classId: row.classId,
        className: row.class ? (row.class.name ?? row.class.code) : null,
      });
    }
  }

  if ((!classifications.length || classifications.includes("not_collected")) && (classIds.length || studentIds.length || sessionIds.length || params.semesterId)) {
    const sessions = await prisma.classSession.findMany({
      where: { id: { in: sessionIds }, semester: { deletedAt: null } },
      select: { id: true, code: true, classId: true, semesterId: true },
    });
    const enrollments = await prisma.studentClassEnrollment.findMany({
      where: {
        semesterId: params.semesterId, rosterStatus: "ACTIVE", class: { deletedAt: null }, semester: { deletedAt: null },
        ...(classIds.length > 0 ? { classId: { in: classIds } } : {}),
        ...(studentIds.length > 0 ? { studentId: { in: studentIds } } : {}),
      },
      include: {
        student: { select: { id: true, name: true, studentId: true } },
        class: { select: { id: true, name: true, code: true } },
      },
    });
    const represented = new Set([...studentMetaMap.values()].map(r => JSON.stringify([r.studentId, r.classId])));
    for (const e of enrollments) {
      const targets = sessionIds.length
        ? sessions.filter(s => s.classId === e.classId && s.semesterId === e.semesterId)
        : represented.has(JSON.stringify([e.studentId, e.classId])) ? [] : [null];
      for (const session of targets) {
        const meta = {
          sessionId: session?.id ?? null, sessionCode: session?.code ?? null,
          studentId: e.student.id, studentName: e.student.name, studentCode: e.student.studentId,
          classId: e.classId, className: e.class.name ?? e.class.code,
        };
        if (!studentMetaMap.has(scopeKey(meta))) studentMetaMap.set(scopeKey(meta), meta);
      }
    }
  }

  const sortedStudents = Array.from(studentMetaMap.values()).sort((a, b) =>
    (a.className ?? "").localeCompare(b.className ?? "")
    || a.studentName.localeCompare(b.studentName)
    || a.studentId.localeCompare(b.studentId) || (a.sessionCode ?? "").localeCompare(b.sessionCode ?? ""));

  questions.sort((a,b) => a.id.localeCompare(b.id));
  const orderedQuestionIds = questions.map((q) => q.id);

  const rows: MatrixRow[] = sortedStudents.map((student) => {
    const cells: Record<string, MatrixCell> = {};
    for (const qId of orderedQuestionIds) {
      const q = questionMap.get(qId);
      const collapsed = collapsedMap.get(`${scopeKey(student)}::${qId}`);
      if (!collapsed) {
        if (!classifications.length || classifications.includes("not_collected")) {
          cells[qId] = makeUncollectedCell(qId, student.sessionId);
        }
        continue;
      }
      const { row, attemptCount } = collapsed;
      const classification = ResponseClassificationSchema.parse(row.classification);
      if (!matches(row)) {
        continue;
      }
      const submissionStatus = SubmissionStatusSchema.parse(row.submissionStatus);
      const layers = projectResponseLayers(row);
      cells[qId] = {
        responseId: row.id,
        sourceAppearanceId: row.sourceAppearanceId,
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
  }).filter(row => !classifications.length || Object.keys(row.cells).length > 0);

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
      semesterId: params.semesterId,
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

function selectionFingerprint(snapshot: QuestionResponseMatrixResult) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

function selectedIds(requested: string[] | undefined, available: string[]) {
  const ids = normalizeIdList(requested ?? available);
  const allowed = new Set(available);
  if (!ids.length || ids.some(id => !allowed.has(id))) throw new ServiceError("选区为空或超出原报表范围", 400);
  return ids;
}

function projectSelection(matrix: QuestionResponseMatrixResult, students: string[], questions: string[]) {
  const rows = matrix.rows.filter(r => students.includes(r.studentId)).map(r => ({
    ...r, cells: Object.fromEntries(Object.entries(r.cells).filter(([id]) => questions.includes(id))),
  })).filter(r => !matrix.filters.classifications.length || Object.keys(r.cells).length > 0);
  const filters = { ...matrix.filters, studentIds: students, questionIds: questions,
    classIds: normalizeIdList(rows.flatMap(r => r.classId ? [r.classId] : [])),
    sessionIds: matrix.filters.sessionIds.length ? normalizeIdList(rows.flatMap(r => r.sessionId ? [r.sessionId] : [])) : [] };
  return filterMatrixByRows({ ...matrix, filters, columns: matrix.columns.filter(c => questions.includes(c.questionId)) }, rows);
}

export async function createReportSelectionSnapshot(
  params: CreateSelectionSnapshotParams = {},
): Promise<SelectionSnapshotRecordView> {
  const reportKind = z.literal("question_response_matrix").parse(params.reportKind ?? "question_response_matrix");
  const denominatorMode = denominatorModeSchema.parse(params.denominatorMode ?? "submitted");

  const matrix = await buildQuestionResponseMatrix(params.filters ?? {});
  const selectedStudentIds = selectedIds(params.selectedStudentIds, matrix.rows.map(r => r.studentId));
  const selectedQuestionIds = selectedIds(params.selectedQuestionIds, matrix.columns.map(c => c.questionId));
  const snapshot = projectSelection(matrix, selectedStudentIds, selectedQuestionIds);
  if (snapshot.summary.studentCount !== selectedStudentIds.length) throw new ServiceError("所选学生在选定题目中无匹配记录", 400);
  if (selectedQuestionIds.some(id => !snapshot.rows.some(row => row.cells[id]))) {
    throw new ServiceError("所选题目在选区内没有匹配单元格", 400);
  }
  const dataFingerprint = selectionFingerprint(snapshot);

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
          snapshotSummaryJson: JSON.stringify(snapshot),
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
        snapshot,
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
    diffs.push(`已交人次: ${original.summary.submittedCount} -> ${current.summary.submittedCount}`);
  }
  if (original.summary.assignedCount !== current.summary.assignedCount) {
    diffs.push(`已布置人次: ${original.summary.assignedCount} -> ${current.summary.assignedCount}`);
  }
  if (original.summary.independentCorrectCount !== current.summary.independentCorrectCount) {
    diffs.push(`独立答对人次: ${original.summary.independentCorrectCount} -> ${current.summary.independentCorrectCount}`);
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

  const selectedStudentIds = normalizeIdList(selectedIds.studentIds ?? []);
  const selectedQuestionIds = normalizeIdList(selectedIds.questionIds ?? []);
  if (!selectedStudentIds.length || !selectedQuestionIds.length ||
      selectedStudentIds.some(id => !rawOriginalSnapshot.rows.some(r => r.studentId === id)) ||
      selectedQuestionIds.some(id => !rawOriginalSnapshot.columns.some(c => c.questionId === id))) {
    throw new ServiceError("选区记录无效，请重新圈选", 409);
  }
  // HTTP callers cannot supply permissions. The local teacher has the live, non-recycled
  // school scope. An internal restricted principal can only narrow that scope.
  const selected = projectSelection(rawOriginalSnapshot, selectedStudentIds, selectedQuestionIds);
  if (!rawOriginalSnapshot.summary.aggregation && selected.rows.some(row =>
    Object.values(row.cells).some(cell => cell.sessionId && cell.sessionId !== row.sessionId))) {
    throw new ServiceError("旧版选区合并了课次，无法核实证据归属，请重新圈选", 409);
  }
  const liveClasses = await prisma.class.findMany({
    where: { id: { in: selected.filters.classIds }, deletedAt: null, semester: { deletedAt: null } }, select: { id: true },
  });
  const active = new Set(liveClasses.map(c => c.id));
  const studentScope = authorization?.authorizedStudentIds;
  const classScope = authorization?.authorizedClassIds;
  const liveSessions = await prisma.classSession.findMany({
    where: { id: { in: normalizeIdList(selected.rows.flatMap(r => r.sessionId ? [r.sessionId] : [])) },
      semester: { deletedAt: null }, OR: [{ classId: null }, { class: { deletedAt: null } }] },
    select: { id: true, classId: true },
  });
  const sessions = new Map(liveSessions.map(r => [r.id, r.classId]));
  const rows = selected.rows.filter(row =>
    (!studentScope || studentScope.includes(row.studentId)) &&
    (!row.sessionId || sessions.get(row.sessionId) === row.classId) &&
    (row.classId ? active.has(row.classId) && (!classScope || classScope.includes(row.classId)) &&
      (!filters.classIds.length || filters.classIds.includes(row.classId)) : !classScope && !filters.classIds.length));
  const effectiveSelectedStudentIds = selectedStudentIds.filter(id => rows.some(r => r.studentId === id));
  if (!effectiveSelectedStudentIds.length) throw new ServiceError("无权访问该选区范围的学生数据", 403);
  const restrictedByAuthorization = rows.length !== selected.rows.length;
  const originalSnapshot = projectSelection({ ...selected, rows }, effectiveSelectedStudentIds, selectedQuestionIds);
  if (filters.sessionIds.length && !originalSnapshot.filters.sessionIds.length) {
    throw new ServiceError("历史选区缺少可授权课次，请重新圈选", 409);
  }
  const current = await buildQuestionResponseMatrix({
    ...originalSnapshot.filters,
    classIds: rows.some(row => !row.classId) ? [] : originalSnapshot.filters.classIds,
  });
  const pairs = new Set(rows.map(row => JSON.stringify([row.studentId, row.classId])));
  const scopedCurrent = filterMatrixByRows({ ...current, filters: originalSnapshot.filters },
    current.rows.filter(row => pairs.has(JSON.stringify([row.studentId, row.classId]))));
  const originalFingerprint = selectionFingerprint(originalSnapshot);
  const currentFingerprint = selectionFingerprint(scopedCurrent);
  const dataChangedSinceSnapshot = currentFingerprint !== originalFingerprint;

  return {
    selectionId: record.id,
    reportKind: record.reportKind,
    denominatorMode: denominatorModeSchema.parse(record.denominatorMode),
    filters: originalSnapshot.filters,
    selectedStudentIds: effectiveSelectedStudentIds,
    selectedQuestionIds,
    originalSnapshot,
    currentSnapshot: scopedCurrent,
    originalFingerprint,
    currentFingerprint,
    dataChangedSinceSnapshot,
    changeSummary: buildChangeSummary(originalSnapshot, scopedCurrent, dataChangedSinceSnapshot),
    restrictedByAuthorization,
    createdAt: record.createdAt.toISOString(),
  };
}
