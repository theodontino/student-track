import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  ArchiveBatchResponsesInputSchema,
  BatchCorrectSplitQuestionsInputSchema,
  CreatePaperIntakeBatchInputSchema,
  PaperIntakeBatchStatusSchema,
  PaperReceiptStatusSchema,
  SplitPaperBatchInputSchema,
  UpdatePaperIntakeReceiptsInputSchema,
  type ArchiveBatchResponsesInput,
  type BatchCorrectSplitQuestionsInput,
  type CreatePaperIntakeBatchInput,
  type PaperIntakeBatchSummaryDto,
  type PaperIntakeLedgerDto,
  type PaperReceiptCountsDto,
  type PaperReceiptStatus,
  type SplitCheckpointSlotDto,
  type SplitCheckpointSummaryDto,
  type SplitFailedSlotDto,
  type SplitPaperBatchInput,
  type SplitQuestionSummaryDto,
  type StudentPaperReceiptDto,
  type UpdatePaperIntakeReceiptsInput,
} from "@/lib/contracts/paper-intake";
import type { QuestionCreatedBy, RegionRect } from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import {
  normalizeQuestionNo,
  parseSourceMaterial,
  sanitizeStudentAnswerLeak,
  type ParsedPageInfo,
  type ParsedQuestionCandidate,
  type ParsedTextLine,
} from "@/lib/question-bank/paper-parser";
import { decodeBase64Strict } from "@/lib/question-bank/route-helpers";
import { readQuestionAsset, storeQuestionAsset } from "@/services/question-asset-storage";
import {
  StudentAnswerLeakError,
  captureQuestionFromMaterial,
  parseStoredMaterialMeta,
  reviseQuestionVersion,
  type StoredMaterialPagesMeta,
} from "@/services/question-capture-service";
import {
  recordQuestionResponses,
  type RecordQuestionResponseInput,
  type RecordQuestionResponseReceipt,
} from "@/services/question-response-service";
import { ServiceError } from "@/services/service-error";

export interface SplitSlotPlanItem {
  questionNo: string;
  sectionTitle: string | null;
  sharedStemText: string | null;
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
  regions: RegionRect[];
  diagramAssetIds: string[];
  forceManualRegion?: boolean;
}

interface StoredSplitCheckpoint {
  version: number;
  slotPlan: SplitSlotPlanItem[];
  completedSlots: Record<string, SplitCheckpointSlotDto>;
  failedSlots: Record<string, SplitFailedSlotDto>;
}

const ALL_RECEIPT_STATUSES: PaperReceiptStatus[] = [
  "received",
  "missing_pages",
  "blurry",
  "unclaimed",
  "missing_paper",
];

type BatchIntakeDb = PrismaClient | Prisma.TransactionClient;

async function getPersistedBatchSlotQuestionIdsForStudent(
  db: BatchIntakeDb,
  batchId: string,
  studentId: string,
  splitSlots: SplitCheckpointSlotDto[],
): Promise<Set<string>> {
  if (splitSlots.length === 0) {
    return new Set();
  }
  const slotQuestionIds = new Set(splitSlots.map((s) => s.questionId));
  const slotVersionIds = new Set(splitSlots.map((s) => s.questionVersionId));
  const rows = await db.studentQuestionResponse.findMany({
    where: {
      studentId,
      idempotencyKey: { startsWith: `batch:${batchId}:s:${studentId}:q:` },
    },
    select: {
      questionId: true,
      questionVersionId: true,
    },
  });
  const persisted = new Set<string>();
  for (const row of rows) {
    if (slotQuestionIds.has(row.questionId) || slotVersionIds.has(row.questionVersionId)) {
      persisted.add(row.questionId);
    }
  }
  return persisted;
}

async function countPersistedBatchResponsesForStudent(
  db: BatchIntakeDb,
  batchId: string,
  studentId: string,
  splitSlots: SplitCheckpointSlotDto[],
): Promise<number> {
  const persisted = await getPersistedBatchSlotQuestionIdsForStudent(
    db,
    batchId,
    studentId,
    splitSlots,
  );
  return persisted.size;
}

async function recomputeBatchArchiveStatus(
  db: BatchIntakeDb,
  batchId: string,
): Promise<{
  isSplitComplete: boolean;
  batchComplete: boolean;
  targetBatchStatus: "open" | "split_partial" | "split_complete" | "archived";
}> {
  const batch = await db.paperIntakeBatch.findUnique({
    where: { id: batchId },
    select: {
      id: true,
      status: true,
      splitCheckpointJson: true,
      receipts: {
        select: {
          id: true,
          studentId: true,
          status: true,
          archivedResponseCount: true,
        },
      },
    },
  });
  if (!batch) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const checkpoint = parseStoredCheckpoint(batch.splitCheckpointJson);
  const completedList = Object.values(checkpoint.completedSlots);

  const persistedByStudentId = new Map<string, Set<string>>();
  for (const r of batch.receipts) {
    const persisted = r.studentId
      ? await getPersistedBatchSlotQuestionIdsForStudent(db, batchId, r.studentId, completedList)
      : new Set<string>();
    if (r.studentId) {
      persistedByStudentId.set(r.studentId, persisted);
    }
    if (r.archivedResponseCount !== persisted.size) {
      await db.studentPaperReceipt.update({
        where: { id: r.id },
        data: { archivedResponseCount: persisted.size },
      });
    }
  }

  const persistedSlotsFor = (studentId: string): Set<string> =>
    persistedByStudentId.get(studentId) ?? new Set<string>();

  const isSplitComplete =
    checkpoint.slotPlan.length > 0
    && Object.keys(checkpoint.failedSlots).length === 0
    && completedList.length >= checkpoint.slotPlan.length;

  const hasSplitWork =
    completedList.length > 0 || Object.keys(checkpoint.failedSlots).length > 0;

  const batchComplete =
    isSplitComplete
    && batch.receipts.length > 0
    && batch.receipts.every(
      (r) =>
        r.status === "received"
        && r.studentId !== null
        && persistedSlotsFor(r.studentId).size >= completedList.length,
    );

  const targetBatchStatus = batchComplete
    ? "archived"
    : isSplitComplete
      ? "split_complete"
      : hasSplitWork
        ? "split_partial"
        : "open";

  if (batch.status !== targetBatchStatus) {
    await db.paperIntakeBatch.update({
      where: { id: batchId },
      data: { status: targetBatchStatus },
    });
  }

  return { isSplitComplete, batchComplete, targetBatchStatus };
}

function emptySplitCheckpoint(): StoredSplitCheckpoint {
  return { version: 1, slotPlan: [], completedSlots: {}, failedSlots: {} };
}

function parseJsonArray<T>(raw: string | null | undefined, fallback: T[] = []): T[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function parseStoredCheckpoint(raw: string | null | undefined): StoredSplitCheckpoint {
  if (!raw) return emptySplitCheckpoint();
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSplitCheckpoint>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        slotPlan: Array.isArray(parsed.slotPlan) ? parsed.slotPlan : [],
        completedSlots:
          parsed.completedSlots && typeof parsed.completedSlots === "object" && !Array.isArray(parsed.completedSlots)
            ? parsed.completedSlots
            : {},
        failedSlots:
          parsed.failedSlots && typeof parsed.failedSlots === "object" && !Array.isArray(parsed.failedSlots)
            ? parsed.failedSlots
            : {},
      };
    }
  } catch {
    // ignore malformed checkpoint
  }
  return emptySplitCheckpoint();
}

function checkpointQuestionIds(cp: StoredSplitCheckpoint): string[] {
  const orderedNos = cp.slotPlan.length > 0
    ? cp.slotPlan.map((s) => s.questionNo)
    : Object.keys(cp.completedSlots);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const no of orderedNos) {
    const qId = cp.completedSlots[no]?.questionId;
    if (qId && !seen.has(qId)) {
      seen.add(qId);
      ids.push(qId);
    }
  }
  for (const slot of Object.values(cp.completedSlots)) {
    if (slot.questionId && !seen.has(slot.questionId)) {
      seen.add(slot.questionId);
      ids.push(slot.questionId);
    }
  }
  return ids;
}

function toCheckpointSummary(cp: StoredSplitCheckpoint): SplitCheckpointSummaryDto {
  const totalSlots = cp.slotPlan.length > 0 ? cp.slotPlan.length : Object.keys(cp.completedSlots).length;
  const completedCount = Object.keys(cp.completedSlots).length;
  const failedCount = Object.keys(cp.failedSlots).length;
  return {
    totalSlots,
    completedSlots: cp.completedSlots,
    failedSlots: cp.failedSlots,
    questionIds: checkpointQuestionIds(cp),
    isComplete: totalSlots > 0 && completedCount === totalSlots && failedCount === 0,
  };
}

function dedupePages(pages: number[] | undefined): number[] {
  if (!pages) return [];
  return [...new Set(pages)].sort((a, b) => a - b);
}

function toReceiptDto(row: {
  id: string;
  batchId: string;
  studentId: string | null;
  claimedName: string | null;
  status: string;
  fileAssetId: string | null;
  expectedPages: number | null;
  receivedPagesJson: string;
  missingPagesJson: string;
  issueNote: string | null;
  archivedResponseCount: number;
  createdAt: Date;
  updatedAt: Date;
  student?: { name: string } | null;
}): StudentPaperReceiptDto {
  return {
    id: row.id,
    batchId: row.batchId,
    studentId: row.studentId,
    studentName: row.student?.name ?? null,
    claimedName: row.claimedName,
    status: PaperReceiptStatusSchema.parse(row.status),
    fileAssetId: row.fileAssetId,
    expectedPages: row.expectedPages,
    receivedPages: parseJsonArray<number>(row.receivedPagesJson),
    missingPages: parseJsonArray<number>(row.missingPagesJson),
    issueNote: row.issueNote,
    archivedResponseCount: row.archivedResponseCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildReceiptCounts(receipts: StudentPaperReceiptDto[]): PaperReceiptCountsDto {
  const counts: PaperReceiptCountsDto = {
    received: 0,
    missing_pages: 0,
    blurry: 0,
    unclaimed: 0,
    missing_paper: 0,
    total: receipts.length,
  };
  for (const r of receipts) {
    counts[r.status] += 1;
  }
  return counts;
}

function groupReceiptsByStatus(
  receipts: StudentPaperReceiptDto[],
): Record<PaperReceiptStatus, StudentPaperReceiptDto[]> {
  const grouped: Record<PaperReceiptStatus, StudentPaperReceiptDto[]> = {
    received: [],
    missing_pages: [],
    blurry: [],
    unclaimed: [],
    missing_paper: [],
  };
  for (const r of receipts) {
    grouped[r.status].push(r);
  }
  return grouped;
}

async function loadSplitQuestions(
  cp: StoredSplitCheckpoint,
): Promise<SplitQuestionSummaryDto[]> {
  const slots = cp.slotPlan.length > 0
    ? cp.slotPlan.map((s) => cp.completedSlots[s.questionNo]).filter((s): s is SplitCheckpointSlotDto => Boolean(s))
    : Object.values(cp.completedSlots);
  if (slots.length === 0) return [];

  const qIds = [...new Set(slots.map((s) => s.questionId))];
  const rows = await prisma.question.findMany({
    where: { id: { in: qIds } },
    include: { versions: { orderBy: { versionNumber: "asc" } } },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));

  const result: SplitQuestionSummaryDto[] = [];
  for (const slot of slots) {
    const q = byId.get(slot.questionId);
    if (!q) continue;
    const current = q.versions.find((v) => v.id === q.currentVersionId)
      ?? q.versions.find((v) => v.id === slot.questionVersionId)
      ?? q.versions[q.versions.length - 1];
    if (!current) continue;
    result.push({
      questionNo: slot.questionNo,
      questionId: q.id,
      currentVersionId: current.id,
      appearanceId: slot.appearanceId,
      versionNumber: current.versionNumber,
      sharedStemText: current.sharedStemText,
      stemText: current.stemText,
      options: parseJsonArray<string>(current.optionsJson),
      answerText: current.answerText,
      analysisText: current.analysisText,
    });
  }
  return result;
}

export async function getPaperIntakeLedger(batchId: string): Promise<PaperIntakeLedgerDto> {
  const row = await prisma.paperIntakeBatch.findUnique({
    where: { id: batchId },
    include: {
      sourceMaterial: { select: { id: true, title: true } },
      class: { select: { id: true, name: true, code: true } },
      receipts: {
        include: { student: { select: { name: true } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!row) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const receipts = row.receipts.map(toReceiptDto);
  const cp = parseStoredCheckpoint(row.splitCheckpointJson);
  const splitQuestions = await loadSplitQuestions(cp);

  const batchSummary: PaperIntakeBatchSummaryDto = {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    title: row.title,
    sourceMaterialId: row.sourceMaterialId,
    sourceMaterialTitle: row.sourceMaterial.title,
    classId: row.classId,
    className: row.class ? (row.class.name ?? row.class.code) : null,
    sessionId: row.sessionId,
    status: PaperIntakeBatchStatusSchema.parse(row.status),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };

  return {
    batch: batchSummary,
    counts: buildReceiptCounts(receipts),
    receipts,
    receiptsByStatus: groupReceiptsByStatus(receipts),
    splitCheckpoint: toCheckpointSummary(cp),
    splitQuestions,
  };
}

export interface ListPaperIntakeBatchesFilter {
  classId?: string;
  sessionId?: string;
  status?: string;
  sourceMaterialId?: string;
}

export async function listPaperIntakeBatches(
  filter: ListPaperIntakeBatchesFilter = {},
): Promise<Array<{
  batch: PaperIntakeBatchSummaryDto;
  counts: PaperReceiptCountsDto;
  splitCheckpoint: SplitCheckpointSummaryDto;
}>> {
  const statusFilter = filter.status ? PaperIntakeBatchStatusSchema.parse(filter.status) : undefined;
  const rows = await prisma.paperIntakeBatch.findMany({
    where: {
      ...(filter.classId ? { classId: filter.classId } : {}),
      ...(filter.sessionId ? { sessionId: filter.sessionId } : {}),
      ...(filter.sourceMaterialId ? { sourceMaterialId: filter.sourceMaterialId } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    include: {
      sourceMaterial: { select: { id: true, title: true } },
      class: { select: { id: true, name: true, code: true } },
      receipts: { select: { status: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  return rows.map((row) => {
    const counts: PaperReceiptCountsDto = {
      received: 0,
      missing_pages: 0,
      blurry: 0,
      unclaimed: 0,
      missing_paper: 0,
      total: row.receipts.length,
    };
    for (const r of row.receipts) {
      const s = PaperReceiptStatusSchema.parse(r.status);
      counts[s] += 1;
    }
    const cp = parseStoredCheckpoint(row.splitCheckpointJson);
    return {
      batch: {
        id: row.id,
        idempotencyKey: row.idempotencyKey,
        title: row.title,
        sourceMaterialId: row.sourceMaterialId,
        sourceMaterialTitle: row.sourceMaterial.title,
        classId: row.classId,
        className: row.class ? (row.class.name ?? row.class.code) : null,
        sessionId: row.sessionId,
        status: PaperIntakeBatchStatusSchema.parse(row.status),
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
      counts,
      splitCheckpoint: toCheckpointSummary(cp),
    };
  });
}

async function resolveOptionalReceiptAsset(
  fileBase64?: string,
  fileMimeType?: string,
  fileAssetId?: string | null,
): Promise<string | null> {
  if (fileBase64) {
    const buffer = decodeBase64Strict(fileBase64, "学生试卷");
    const asset = await storeQuestionAsset(buffer, "source_material", fileMimeType ?? "image/png");
    return asset.id;
  }
  if (fileAssetId) {
    const found = await prisma.questionAsset.findUnique({
      where: { id: fileAssetId },
      select: { id: true },
    });
    if (!found) {
      throw new ServiceError(`试卷文件资产不存在: ${fileAssetId}`, 404);
    }
    return found.id;
  }
  return null;
}

export async function createPaperIntakeBatch(
  input: CreatePaperIntakeBatchInput,
): Promise<{ deduplicated: boolean; ledger: PaperIntakeLedgerDto }> {
  const parsed = CreatePaperIntakeBatchInputSchema.parse(input);

  const existing = await prisma.paperIntakeBatch.findUnique({
    where: { idempotencyKey: parsed.idempotencyKey },
    select: { id: true },
  });
  if (existing) {
    return { deduplicated: true, ledger: await getPaperIntakeLedger(existing.id) };
  }

  const material = await prisma.sourceMaterial.findUnique({
    where: { id: parsed.sourceMaterialId },
    select: { id: true },
  });
  if (!material) {
    throw new ServiceError(`原卷材料不存在: ${parsed.sourceMaterialId}`, 404);
  }

  const session = parsed.sessionId
    ? await prisma.classSession.findUnique({
        where: { id: parsed.sessionId },
        select: { id: true, classId: true, semester: { select: { deletedAt: true } } },
      })
    : null;
  if (parsed.sessionId && (!session || session.semester.deletedAt)) {
    throw new ServiceError("课次不存在或已回收", 404);
  }
  if (session && parsed.classId && session.classId && parsed.classId !== session.classId) {
    throw new ServiceError("课次与班级不一致", 409);
  }
  const effectiveClassId = parsed.classId ?? session?.classId ?? null;

  if (effectiveClassId) {
    const klass = await prisma.class.findFirst({
      where: { id: effectiveClassId, deletedAt: null, semester: { deletedAt: null } },
      select: { id: true },
    });
    if (!klass) {
      throw new ServiceError("班级或学期不存在或已回收", 404);
    }
  }

  const suppliedStudentIds = new Set<string>();
  for (const r of parsed.receipts) {
    if (r.studentId) {
      if (suppliedStudentIds.has(r.studentId)) {
        throw new ServiceError(`同一批次不能为同一学生重复提交收件记录: ${r.studentId}`, 400);
      }
      suppliedStudentIds.add(r.studentId);
    }
  }
  if (suppliedStudentIds.size > 0) {
    const foundStudents = await prisma.student.findMany({
      where: { id: { in: [...suppliedStudentIds] } },
      select: { id: true },
    });
    const foundSet = new Set(foundStudents.map((s) => s.id));
    for (const sid of suppliedStudentIds) {
      if (!foundSet.has(sid)) {
        throw new ServiceError(`学生不存在: ${sid}`, 404);
      }
    }
  }

  const resolvedAssetIds = await Promise.all(
    parsed.receipts.map((r) => resolveOptionalReceiptAsset(r.fileBase64, r.fileMimeType, r.fileAssetId)),
  );

  const rosterStudentIds: string[] = [];
  if (effectiveClassId) {
    const enrollments = await prisma.studentClassEnrollment.findMany({
      where: { classId: effectiveClassId, rosterStatus: "ACTIVE" },
      select: { studentId: true },
      orderBy: { createdAt: "asc" },
    });
    const seenRoster = new Set<string>();
    for (const e of enrollments) {
      if (!seenRoster.has(e.studentId)) {
        seenRoster.add(e.studentId);
        rosterStudentIds.push(e.studentId);
      }
    }
  }

  try {
    const createdBatch = await prisma.$transaction(async (tx) => {
      const batch = await tx.paperIntakeBatch.create({
        data: {
          idempotencyKey: parsed.idempotencyKey,
          title: parsed.title,
          sourceMaterialId: parsed.sourceMaterialId,
          classId: effectiveClassId,
          sessionId: parsed.sessionId ?? null,
          status: "open",
          splitCheckpointJson: JSON.stringify(emptySplitCheckpoint()),
          createdBy: parsed.createdBy,
        },
      });

      const receiptRows: Prisma.StudentPaperReceiptCreateManyInput[] = parsed.receipts.map((r, idx) => ({
        batchId: batch.id,
        studentId: r.studentId ?? null,
        claimedName: r.claimedName ?? null,
        status: r.status,
        fileAssetId: resolvedAssetIds[idx],
        expectedPages: r.expectedPages ?? parsed.expectedPages ?? null,
        receivedPagesJson: JSON.stringify(dedupePages(r.receivedPages)),
        missingPagesJson: JSON.stringify(dedupePages(r.missingPages)),
        issueNote: r.issueNote ?? null,
      }));

      for (const sid of rosterStudentIds) {
        if (!suppliedStudentIds.has(sid)) {
          receiptRows.push({
            batchId: batch.id,
            studentId: sid,
            claimedName: null,
            status: "missing_paper",
            fileAssetId: null,
            expectedPages: parsed.expectedPages ?? null,
            receivedPagesJson: "[]",
            missingPagesJson: "[]",
            issueNote: "未收到试卷",
          });
        }
      }

      if (receiptRows.length > 0) {
        await tx.studentPaperReceipt.createMany({ data: receiptRows });
      }
      return batch;
    });

    return { deduplicated: false, ledger: await getPaperIntakeLedger(createdBatch.id) };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await prisma.paperIntakeBatch.findUnique({
        where: { idempotencyKey: parsed.idempotencyKey },
        select: { id: true },
      });
      if (raced) {
        return { deduplicated: true, ledger: await getPaperIntakeLedger(raced.id) };
      }
    }
    throw error;
  }
}

export async function updatePaperIntakeReceipts(
  batchId: string,
  input: UpdatePaperIntakeReceiptsInput,
): Promise<{ ledger: PaperIntakeLedgerDto }> {
  const parsed = UpdatePaperIntakeReceiptsInputSchema.parse(input);
  const batch = await prisma.paperIntakeBatch.findUnique({
    where: { id: batchId },
    select: { id: true },
  });
  if (!batch) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const targetStudentIds = [...new Set(
    parsed.updates.map((u) => u.studentId).filter((id): id is string => Boolean(id)),
  )];
  if (targetStudentIds.length > 0) {
    const found = await prisma.student.findMany({
      where: { id: { in: targetStudentIds } },
      select: { id: true },
    });
    const foundSet = new Set(found.map((s) => s.id));
    for (const sid of targetStudentIds) {
      if (!foundSet.has(sid)) {
        throw new ServiceError(`学生不存在: ${sid}`, 404);
      }
    }
  }

  const resolvedAssets = await Promise.all(
    parsed.updates.map((u) =>
      u.fileBase64 || u.fileAssetId !== undefined
        ? resolveOptionalReceiptAsset(u.fileBase64, u.fileMimeType, u.fileAssetId)
        : Promise.resolve(undefined),
    ),
  );

  await prisma.$transaction(async (tx) => {
    const batchRow = await tx.paperIntakeBatch.findUnique({
      where: { id: batchId },
      select: { splitCheckpointJson: true },
    });
    const checkpoint = parseStoredCheckpoint(batchRow?.splitCheckpointJson);
    const completedList = Object.values(checkpoint.completedSlots);

    for (let i = 0; i < parsed.updates.length; i += 1) {
      const u = parsed.updates[i];
      const existing = await tx.studentPaperReceipt.findUnique({
        where: { id: u.receiptId },
      });
      if (!existing || existing.batchId !== batchId) {
        throw new ServiceError(`收件记录不存在或不属于该批次: ${u.receiptId}`, 404);
      }

      const persistedCount = existing.studentId
        ? await countPersistedBatchResponsesForStudent(tx, batchId, existing.studentId, completedList)
        : 0;
      if (persistedCount > 0 || existing.archivedResponseCount > 0) {
        if (u.studentId !== undefined && u.studentId !== existing.studentId) {
          throw new ServiceError("该收件记录已有归档作答，禁止直接改绑学生，请走人工纠错流程", 409);
        }
        if (resolvedAssets[i] !== undefined && resolvedAssets[i] !== existing.fileAssetId) {
          throw new ServiceError("该收件记录已有归档作答，禁止直接替换原卷文件，请走人工纠错流程", 409);
        }
      }

      const nextStudentId = u.studentId !== undefined ? u.studentId : existing.studentId;
      let nextStatus = u.status ?? PaperReceiptStatusSchema.parse(existing.status);
      if (existing.status === "unclaimed" && u.studentId && !u.status) {
        nextStatus = "received";
      }
      if (nextStatus === "unclaimed" && nextStudentId) {
        throw new ServiceError("unclaimed 状态不能绑定 studentId", 400);
      }
      if (nextStatus !== "unclaimed" && !nextStudentId) {
        throw new ServiceError(`${nextStatus} 状态必须绑定 studentId`, 400);
      }

      if (u.studentId && u.studentId !== existing.studentId) {
        const conflicting = await tx.studentPaperReceipt.findMany({
          where: { batchId, studentId: u.studentId, id: { not: existing.id } },
        });
        const nonMissing = conflicting.find((c) => c.status !== "missing_paper");
        if (nonMissing) {
          throw new ServiceError(`学生 ${u.studentId} 在本批次已有收件记录`, 409);
        }
        const missingIds = conflicting.filter((c) => c.status === "missing_paper").map((c) => c.id);
        if (missingIds.length > 0) {
          await tx.studentPaperReceipt.deleteMany({ where: { id: { in: missingIds } } });
        }
      }

      await tx.studentPaperReceipt.update({
        where: { id: existing.id },
        data: {
          studentId: nextStudentId,
          ...(u.claimedName !== undefined ? { claimedName: u.claimedName } : {}),
          status: nextStatus,
          ...(resolvedAssets[i] !== undefined ? { fileAssetId: resolvedAssets[i] } : {}),
          ...(u.expectedPages !== undefined ? { expectedPages: u.expectedPages } : {}),
          ...(u.receivedPages !== undefined ? { receivedPagesJson: JSON.stringify(dedupePages(u.receivedPages)) } : {}),
          ...(u.missingPages !== undefined ? { missingPagesJson: JSON.stringify(dedupePages(u.missingPages)) } : {}),
          ...(u.issueNote !== undefined ? { issueNote: u.issueNote } : {}),
          archivedResponseCount: nextStudentId
            ? await countPersistedBatchResponsesForStudent(tx, batchId, nextStudentId, completedList)
            : 0,
        },
      });
    }

    await recomputeBatchArchiveStatus(tx, batchId);
  });

  return { ledger: await getPaperIntakeLedger(batchId) };
}

const MAJOR_ANCHOR_RE = /^\s*(?:第\s*(\d{1,3})\s*题(?:[：:．.、\s]|$)|(\d{1,3})\s*[．.、]\s*(?=[^\d]|$))/;
const SUB_Q_LINE_RE = /^\s*[（(](\d{1,3})[）)]\s*(.+)$/;
const SECTION_LINE_RE = /^\s*(考点\s*\d+|[一二三四五六七八九十]+、)\s*\S/;
const SHARED_HEADER_RE = /^\s*【\s*(?:阅读|共用题干|材料)\s*】/;
const SHARED_RANGE_RE = /(?:回答|完成|第)\s*(?:第\s*)?(\d{1,3})\s*[～~\-－—到至]\s*(?:第\s*)?(\d{1,3})\s*题/;
const ANSWER_RE = /(?:【\s*答\s*案\s*】|^\s*答案[：:])/m;
const ANALYSIS_RE = /(?:【\s*(?:详解|分析|解析|解答|点评|点睛)\s*】|^\s*(?:解析|详解|分析)[：:])/m;
const OPTION_LINE_RE = /^\s*([A-J])\s*[．.、]\s*/;
const OPTION_INLINE_RE = /(?:^|\s)([A-J])\s*[．.、]\s*/g;
const MD_IMG_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

function buildRegionsForBlock(lines: ParsedTextLine[], pages: ParsedPageInfo[]): RegionRect[] {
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

function splitTextBlockParts(rawText: string): {
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
} {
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
  const keptStemLines: string[] = [];
  let curOptKey = "";
  let curOptBuf: string[] = [];
  for (const ln of stemPart.split("\n")) {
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
  return {
    stemText: stem,
    options,
    answerText: answerText.trim() || null,
    analysisText: analysisText.trim() || null,
  };
}

function splitLinesWithJumps(pages: ParsedPageInfo[]): ParsedQuestionCandidate[] {
  const lines = pages.flatMap((p) => p.textLines);
  const anchors: { idx: number; num: number; label: string; sectionIdx: number; sectionTitle: string | null }[] = [];
  const sharedBlocks: { startIdx: number; endIdx: number; range: [number, number] | null; sectionIdx: number }[] = [];
  let expected = 1;
  let sectionIdx = 0;
  let currentSection: string | null = null;
  let sawAnswerSinceAnchor = false;

  for (let i = 0; i < lines.length; i += 1) {
    const txt = lines[i].text.trim();
    if (SECTION_LINE_RE.test(txt) && txt.length < 50) {
      currentSection = txt;
      continue;
    }
    if (SHARED_HEADER_RE.test(txt) || SHARED_RANGE_RE.test(txt)) {
      const rMatch = txt.match(SHARED_RANGE_RE);
      const range: [number, number] | null = rMatch ? [Number(rMatch[1]), Number(rMatch[2])] : null;
      sharedBlocks.push({ startIdx: i, endIdx: i + 1, range, sectionIdx });
      continue;
    }
    if (sharedBlocks.length > 0 && sharedBlocks[sharedBlocks.length - 1].endIdx === i && !MAJOR_ANCHOR_RE.test(txt)) {
      const rMatch = txt.match(SHARED_RANGE_RE);
      if (rMatch && !sharedBlocks[sharedBlocks.length - 1].range) {
        sharedBlocks[sharedBlocks.length - 1].range = [Number(rMatch[1]), Number(rMatch[2])];
      }
      sharedBlocks[sharedBlocks.length - 1].endIdx = i + 1;
      continue;
    }
    if (ANSWER_RE.test(txt) || ANALYSIS_RE.test(txt)) {
      sawAnswerSinceAnchor = true;
    }
    const m = txt.match(MAJOR_ANCHOR_RE);
    if (!m) continue;
    const num = Number(m[1] ?? m[2]);
    if (num < 1 || num > 200) continue;
    const isSequential = num === expected || (expected === 1 && num <= 20);
    const isForwardJump = num > expected && (sawAnswerSinceAnchor || num - expected >= 2);
    if (isSequential || isForwardJump) {
      anchors.push({ idx: i, num, label: m[0].trim(), sectionIdx, sectionTitle: currentSection });
      expected = num + 1;
      sawAnswerSinceAnchor = false;
    } else if (num === 1 && expected > 2) {
      sectionIdx += 1;
      anchors.push({ idx: i, num, label: m[0].trim(), sectionIdx, sectionTitle: currentSection });
      expected = 2;
      sawAnswerSinceAnchor = false;
    }
  }

  const sharedSet = new Set<number>();
  const sharedTexts: { lines: ParsedTextLine[]; text: string; range: [number, number] | null; sectionIdx: number; anchorIdx: number }[] = [];
  for (const sb of sharedBlocks) {
    for (let k = sb.startIdx; k < sb.endIdx; k += 1) sharedSet.add(k);
    const cleaned = lines.slice(sb.startIdx, sb.endIdx).map((l) => l.text.replace(SHARED_HEADER_RE, "").trim()).filter(Boolean).join("\n");
    if (cleaned) {
      sharedTexts.push({ lines: lines.slice(sb.startIdx, sb.endIdx), text: cleaned, range: sb.range, sectionIdx: sb.sectionIdx, anchorIdx: sb.endIdx });
    }
  }

  return anchors.map((item, pos) => {
    const end = anchors[pos + 1]?.idx ?? lines.length;
    const chunk = lines.slice(item.idx, end).filter((_, offset) => !sharedSet.has(item.idx + offset));
    const rawClean = sanitizeStudentAnswerLeak(chunk.map((c) => c.text).join("\n"));
    const split = splitTextBlockParts(rawClean.cleanText);
    const matchedShared = sharedTexts.find((st) => st.sectionIdx === item.sectionIdx && (
      st.range ? item.num >= st.range[0] && item.num <= st.range[1] : st.anchorIdx === item.idx
    ));
    const sharedClean = matchedShared ? sanitizeStudentAnswerLeak(matchedShared.text) : { cleanText: "" };
    const sharedLines = matchedShared?.lines ?? [];
    const regions = [...buildRegionsForBlock(sharedLines, pages), ...buildRegionsForBlock(chunk, pages)];
    const pageNums = [...sharedLines, ...chunk].map((c) => c.page);
    const pageStart = pageNums.length > 0 ? Math.min(...pageNums) : 1;
    const pageEnd = pageNums.length > 0 ? Math.max(...pageNums) : 1;
    const diagramRefs = [...new Set([...`${sharedClean.cleanText}\n${rawClean.cleanText}`.matchAll(MD_IMG_RE)].map((m) => m[1]))];
    return {
      qSeq: pos + 1,
      questionNo: String(item.num),
      rawLabel: item.label,
      sectionIdx: item.sectionIdx,
      sectionTitle: item.sectionTitle,
      sharedStemText: sharedClean.cleanText || null,
      stemText: split.stemText,
      options: split.options,
      answerText: split.answerText,
      analysisText: split.analysisText,
      analysisStatus: split.analysisText ? "complete" : "pending_supplement",
      pageStart,
      pageEnd,
      hasCrossPage: pageEnd > pageStart,
      hasSharedStem: Boolean(sharedClean.cleanText),
      regions,
      diagramRefs,
      hasLeakMarkers: rawClean.leakedMarkers.length > 0,
    };
  });
}

function splitKeyedSubText(text: string | null): Map<number, string> {
  const out = new Map<number, string>();
  if (!text || !text.trim()) return out;
  const markerRe = /(?:^|[\n；;])\s*[（(](\d{1,3})[）)]\s*/g;
  const hits = [...text.matchAll(markerRe)];
  if (hits.length === 0) return out;
  for (let i = 0; i < hits.length; i += 1) {
    const num = Number(hits[i][1]);
    const start = (hits[i].index ?? 0) + hits[i][0].length;
    const end = hits[i + 1]?.index ?? text.length;
    const val = text.slice(start, end).replace(/[；;\s]+$/g, "").trim();
    if (val && !out.has(num)) out.set(num, val);
  }
  return out;
}

function expandSubQuestions(
  candidate: ParsedQuestionCandidate,
  embeddedImageAssetMap: Record<string, string>,
): SplitSlotPlanItem[] {
  const diagramAssetIds = [...new Set(
    candidate.diagramRefs
      .map((ref) => embeddedImageAssetMap[ref])
      .filter((id): id is string => Boolean(id)),
  )];

  const stemLines = candidate.stemText.split("\n");
  const introLines: string[] = [];
  const subGroups: { num: number; lines: string[] }[] = [];
  let expectedSub = 1;

  for (const line of stemLines) {
    const subM = line.match(SUB_Q_LINE_RE);
    if (subM && Number(subM[1]) === expectedSub) {
      subGroups.push({ num: expectedSub, lines: [subM[2].trim()] });
      expectedSub += 1;
    } else if (subGroups.length > 0) {
      subGroups[subGroups.length - 1].lines.push(line.trim());
    } else {
      introLines.push(line);
    }
  }

  const introStem = introLines.join("\n").trim();
  const shouldExpand = subGroups.length >= 2 || (subGroups.length === 1 && Boolean(introStem));
  if (!shouldExpand) {
    return [{
      questionNo: normalizeQuestionNo(candidate.questionNo),
      sectionTitle: candidate.sectionTitle,
      sharedStemText: candidate.sharedStemText,
      stemText: candidate.stemText,
      options: candidate.options,
      answerText: candidate.answerText,
      analysisText: candidate.analysisText,
      regions: candidate.regions,
      diagramAssetIds,
    }];
  }

  const combinedSharedStem = [candidate.sharedStemText, introStem].filter(Boolean).join("\n").trim() || null;
  const subAnswers = splitKeyedSubText(candidate.answerText);
  const subAnalyses = splitKeyedSubText(candidate.analysisText);
  const majorNo = normalizeQuestionNo(candidate.questionNo);

  return subGroups.map((sub) => {
    const rawSubText = sub.lines.filter(Boolean).join("\n").trim();
    const subParts = splitTextBlockParts(rawSubText);
    return {
      questionNo: `${majorNo}(${sub.num})`,
      sectionTitle: candidate.sectionTitle,
      sharedStemText: combinedSharedStem,
      stemText: subParts.stemText || rawSubText,
      options: subParts.options,
      answerText: subAnswers.get(sub.num) ?? subParts.answerText ?? null,
      analysisText: subAnalyses.get(sub.num) ?? subParts.analysisText ?? null,
      regions: candidate.regions,
      diagramAssetIds,
    };
  });
}

async function extractSplitSlotsFromMaterial(
  sourceMaterial: {
    id: string;
    title: string;
    sourceKind: string;
    fileAssetId: string;
    mimeType: string;
    pagesJson: string;
  },
  meta: StoredMaterialPagesMeta,
): Promise<SplitSlotPlanItem[]> {
  let pages = meta.pages;
  let candidates = meta.questions;
  let needsManualRegion = meta.needsManualRegion;
  let embeddedMap = meta.embeddedImageAssetMap;

  if (pages.length === 0 && candidates.length === 0 && !needsManualRegion) {
    const { buffer } = await readQuestionAsset(sourceMaterial.fileAssetId);
    const pageImages: Buffer[] = [];
    for (const rasterId of meta.pageRasterAssetIds) {
      const loaded = await readQuestionAsset(rasterId);
      pageImages.push(loaded.buffer);
    }
    const parsed = await parseSourceMaterial({
      buffer,
      mimeType: sourceMaterial.mimeType,
      title: sourceMaterial.title,
      pageImages: pageImages.length > 0 ? pageImages : undefined,
    });
    pages = parsed.pages;
    candidates = parsed.questions;
    needsManualRegion = parsed.needsManualRegion;
    if (parsed.embeddedImages.length > 0 && Object.keys(embeddedMap).length === 0) {
      const nextMap: Record<string, string> = {};
      for (const img of parsed.embeddedImages) {
        const asset = await storeQuestionAsset(img.buffer, "diagram_crop", img.mimeType);
        nextMap[img.key] = asset.id;
      }
      embeddedMap = nextMap;
    }
  }

  if (needsManualRegion && candidates.length === 0) {
    return [{
      questionNo: "1",
      sectionTitle: null,
      sharedStemText: null,
      stemText: "",
      options: [],
      answerText: null,
      analysisText: null,
      regions: [],
      diagramAssetIds: [],
      forceManualRegion: true,
    }];
  }

  const jumpCandidates = pages.length > 0 ? splitLinesWithJumps(pages) : [];
  const effectiveCandidates = jumpCandidates.length > candidates.length ? jumpCandidates : candidates;

  const slots: SplitSlotPlanItem[] = [];
  for (const cand of effectiveCandidates) {
    slots.push(...expandSubQuestions(cand, embeddedMap));
  }
  return slots;
}

export interface SplitPaperIntakeBatchResult {
  alreadySplit: boolean;
  createdCount: number;
  resumedCount: number;
  skippedCompletedCount: number;
  failedCount: number;
  questionIds: string[];
  ledger: PaperIntakeLedgerDto;
}

export async function splitPaperIntakeBatch(
  batchId: string,
  input: SplitPaperBatchInput = {},
  internalOptions?: {
    onBeforeCaptureSlot?: (slotIndex: number, slot: SplitSlotPlanItem) => void | Promise<void>;
  },
): Promise<SplitPaperIntakeBatchResult> {
  const parsed = SplitPaperBatchInputSchema.parse(input ?? {});
  const batch = await prisma.paperIntakeBatch.findUnique({
    where: { id: batchId },
    include: { sourceMaterial: true },
  });
  if (!batch) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const checkpoint = parseStoredCheckpoint(batch.splitCheckpointJson);
  const priorSummary = toCheckpointSummary(checkpoint);
  if (batch.status === "split_complete" || priorSummary.isComplete) {
    return {
      alreadySplit: true,
      createdCount: 0,
      resumedCount: 0,
      skippedCompletedCount: priorSummary.totalSlots,
      failedCount: 0,
      questionIds: priorSummary.questionIds,
      ledger: await getPaperIntakeLedger(batchId),
    };
  }

  const meta = parseStoredMaterialMeta(batch.sourceMaterial.pagesJson);
  if (checkpoint.slotPlan.length === 0) {
    const extracted = await extractSplitSlotsFromMaterial(batch.sourceMaterial, meta);
    if (extracted.length === 0) {
      throw new ServiceError("原卷未能解析出任何可拆分题目", 422);
    }
    checkpoint.slotPlan = extracted;
    await prisma.paperIntakeBatch.update({
      where: { id: batchId },
      data: { splitCheckpointJson: JSON.stringify(checkpoint) },
    });
  }

  const isResuming =
    Object.keys(checkpoint.completedSlots).length > 0
    || Object.keys(checkpoint.failedSlots).length > 0;
  let createdCount = 0;
  let resumedCount = 0;
  let skippedCompletedCount = 0;
  const createdBy: QuestionCreatedBy = parsed.createdBy ?? "agent";

  for (let slotIndex = 0; slotIndex < checkpoint.slotPlan.length; slotIndex += 1) {
    const slot = checkpoint.slotPlan[slotIndex];
    const existingSlot = checkpoint.completedSlots[slot.questionNo];
    if (existingSlot?.questionId) {
      skippedCompletedCount += 1;
      continue;
    }

    if (internalOptions?.onBeforeCaptureSlot) {
      await internalOptions.onBeforeCaptureSlot(slotIndex, slot);
    }

    const useRegions = slot.regions.length > 0 && meta.pageRasterAssetIds.length > 0
      ? slot.regions
      : undefined;

    const result = await captureQuestionFromMaterial({
      materialId: batch.sourceMaterialId,
      questionNo: slot.questionNo,
      forceManualRegion: slot.forceManualRegion,
      regions: useRegions,
      subject: parsed.subject,
      level: parsed.level,
      sectionTitle: slot.sectionTitle ?? undefined,
      maxScore: parsed.maxScoreByQuestionNo?.[slot.questionNo],
      sharedStemOverride: slot.sharedStemText,
      stemOverride: slot.forceManualRegion ? undefined : slot.stemText,
      optionsOverride: slot.options,
      answerOverride: slot.answerText,
      analysisOverride: slot.analysisText,
      diagramAssetIds: slot.diagramAssetIds,
      createdBy,
    });

    if (result.status === "needs_manual_region") {
      checkpoint.failedSlots[slot.questionNo] = {
        questionNo: slot.questionNo,
        reason: result.reason,
        draftId: result.draftId,
      };
      await prisma.paperIntakeBatch.update({
        where: { id: batchId },
        data: {
          status: "split_partial",
          splitCheckpointJson: JSON.stringify(checkpoint),
        },
      });
      continue;
    }

    checkpoint.completedSlots[slot.questionNo] = {
      questionNo: slot.questionNo,
      questionId: result.question.id,
      questionVersionId: result.version.id,
      appearanceId: result.appearance.id,
      sharedStemText: result.version.sharedStemText,
    };
    delete checkpoint.failedSlots[slot.questionNo];

    if (!result.deduplicated) {
      createdCount += 1;
    }
    if (isResuming) {
      resumedCount += 1;
    }

    const allDone = Object.keys(checkpoint.completedSlots).length === checkpoint.slotPlan.length
      && Object.keys(checkpoint.failedSlots).length === 0;
    await prisma.paperIntakeBatch.update({
      where: { id: batchId },
      data: {
        status: allDone ? "split_complete" : "split_partial",
        splitCheckpointJson: JSON.stringify(checkpoint),
      },
    });
  }

  const finalSummary = toCheckpointSummary(checkpoint);
  return {
    alreadySplit: false,
    createdCount,
    resumedCount,
    skippedCompletedCount,
    failedCount: Object.keys(checkpoint.failedSlots).length,
    questionIds: finalSummary.questionIds,
    ledger: await getPaperIntakeLedger(batchId),
  };
}

export interface BatchCorrectQuestionReceipt {
  questionId: string;
  status: "updated" | "conflict" | "error";
  versionId?: string;
  versionNumber?: number;
  error?: string;
}

export async function batchCorrectSplitQuestions(
  batchId: string,
  input: BatchCorrectSplitQuestionsInput,
): Promise<{
  receipts: BatchCorrectQuestionReceipt[];
  updatedCount: number;
  conflictCount: number;
  errorCount: number;
  ledger: PaperIntakeLedgerDto;
}> {
  const parsed = BatchCorrectSplitQuestionsInputSchema.parse(input);
  const batch = await prisma.paperIntakeBatch.findUnique({
    where: { id: batchId },
    select: { id: true, splitCheckpointJson: true },
  });
  if (!batch) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const checkpoint = parseStoredCheckpoint(batch.splitCheckpointJson);
  const allowedQuestionIds = new Set(
    Object.values(checkpoint.completedSlots).map((s) => s.questionId),
  );

  const receipts: BatchCorrectQuestionReceipt[] = [];
  let checkpointDirty = false;

  for (const item of parsed.corrections) {
    if (!allowedQuestionIds.has(item.questionId)) {
      receipts.push({
        questionId: item.questionId,
        status: "error",
        error: "题目不属于本批次拆题产物",
      });
      continue;
    }

    try {
      const revised = await reviseQuestionVersion({
        questionId: item.questionId,
        expectedVersionId: item.expectedVersionId,
        changeKind: item.changeKind,
        stemText: item.stemText,
        sharedStemText: item.sharedStemText,
        options: item.options,
        answerText: item.answerText,
        analysisText: item.analysisText,
        changeNote: item.changeNote,
        createdBy: parsed.createdBy,
      });

      for (const slot of Object.values(checkpoint.completedSlots)) {
        if (slot.questionId === item.questionId) {
          slot.questionVersionId = revised.version.id;
          slot.sharedStemText = revised.version.sharedStemText;
          checkpointDirty = true;
        }
      }

      receipts.push({
        questionId: item.questionId,
        status: "updated",
        versionId: revised.version.id,
        versionNumber: revised.version.versionNumber,
      });
    } catch (error) {
      if (error instanceof ServiceError && error.status === 409) {
        receipts.push({ questionId: item.questionId, status: "conflict", error: error.message });
      } else if (error instanceof ServiceError || error instanceof StudentAnswerLeakError) {
        receipts.push({ questionId: item.questionId, status: "error", error: error.message });
      } else {
        receipts.push({
          questionId: item.questionId,
          status: "error",
          error: error instanceof Error ? error.message : "题目修订失败",
        });
      }
    }
  }

  if (checkpointDirty) {
    await prisma.paperIntakeBatch.update({
      where: { id: batchId },
      data: { splitCheckpointJson: JSON.stringify(checkpoint) },
    });
  }

  return {
    receipts,
    updatedCount: receipts.filter((r) => r.status === "updated").length,
    conflictCount: receipts.filter((r) => r.status === "conflict").length,
    errorCount: receipts.filter((r) => r.status === "error").length,
    ledger: await getPaperIntakeLedger(batchId),
  };
}

export interface IsolatedReceiptInfo {
  receiptId: string;
  studentId: string | null;
  studentName: string | null;
  claimedName: string | null;
  status: PaperReceiptStatus;
  reason: string;
}

export interface SkippedArchiveStudent {
  studentId: string;
  receiptId: string | null;
  status: PaperReceiptStatus | "no_receipt";
  reason: string;
}

const ISOLATION_REASON_MAP: Partial<Record<PaperReceiptStatus, string>> = {
  unclaimed: "试卷尚未认领，已隔离等待认领",
  missing_paper: "学生缺卷，已隔离未归档作答",
  blurry: "试卷模糊待重拍，已隔离",
};

export interface ArchiveBatchResponsesSummary {
  totalResponses: number;
  createdCount: number;
  deduplicatedCount: number;
  conflictCount: number;
  errorCount: number;
  /** Number of students whose submitted responses all succeeded in THIS call (`callStatus` scope, distinct from `batchComplete`). */
  archivedStudentCount: number;
  partialStudentCount: number;
  failedStudentCount: number;
  skippedStudentCount: number;
}

export async function archiveBatchStudentResponses(
  batchId: string,
  input: ArchiveBatchResponsesInput,
  internalOptions?: {
    onBeforeStudentArchive?: (studentIndex: number, studentId: string) => void | Promise<void>;
  },
): Promise<{
  callStatus: "completed" | "partial" | "failed";
  batchComplete: boolean;
  /** Number of students whose submitted responses all succeeded in THIS call (`callStatus` scope, distinct from `batchComplete`). */
  archivedStudentCount: number;
  partialStudentCount: number;
  failedStudentCount: number;
  summary: ArchiveBatchResponsesSummary;
  skippedStudents: SkippedArchiveStudent[];
  isolatedReceipts: IsolatedReceiptInfo[];
  responseReceipts: RecordQuestionResponseReceipt[];
  ledger: PaperIntakeLedgerDto;
}> {
  const parsed = ArchiveBatchResponsesInputSchema.parse(input);
  const batch = await prisma.paperIntakeBatch.findUnique({
    where: { id: batchId },
    include: {
      receipts: {
        include: { student: { select: { name: true } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!batch) {
    throw new ServiceError(`收卷批次不存在: ${batchId}`, 404);
  }

  const checkpoint = parseStoredCheckpoint(batch.splitCheckpointJson);
  const completedList = Object.values(checkpoint.completedSlots);
  if (completedList.length === 0) {
    throw new ServiceError("批次尚未完成拆题，无法归档学生作答", 409);
  }

  const slotByNo = new Map<string, SplitCheckpointSlotDto>();
  const slotByQuestionId = new Map<string, SplitCheckpointSlotDto>();
  for (const slot of completedList) {
    slotByNo.set(slot.questionNo, slot);
    slotByNo.set(normalizeQuestionNo(slot.questionNo), slot);
    slotByQuestionId.set(slot.questionId, slot);
  }

  let effectiveSessionId = batch.sessionId;
  let effectiveOccurredAt = parsed.occurredAt;
  if (parsed.sessionId) {
    if (batch.sessionId && batch.sessionId !== parsed.sessionId) {
      throw new ServiceError("传入课次与批次绑定课次不一致", 409);
    }
    const session = await prisma.classSession.findUnique({
      where: { id: parsed.sessionId },
      select: { id: true, classId: true, date: true },
    });
    if (!session) {
      throw new ServiceError("课次不存在", 404);
    }
    if (batch.classId && session.classId !== batch.classId) {
      throw new ServiceError("传入课次所属班级与批次班级不一致", 409);
    }
    effectiveSessionId = parsed.sessionId;
    if (!effectiveOccurredAt) {
      effectiveOccurredAt = session.date;
    }
  } else {
    effectiveSessionId = parsed.sessionId !== undefined ? parsed.sessionId : batch.sessionId;
    if (!effectiveOccurredAt && effectiveSessionId) {
      const sess = await prisma.classSession.findUnique({
        where: { id: effectiveSessionId },
        select: { date: true },
      });
      effectiveOccurredAt = sess?.date;
    }
  }
  if (!effectiveOccurredAt) {
    effectiveOccurredAt = new Date().toISOString().slice(0, 10);
  }

  const isolatedReceipts: IsolatedReceiptInfo[] = [];
  const receiptById = new Map(batch.receipts.map((r) => [r.id, r]));
  const receiptByStudentId = new Map<string, (typeof batch.receipts)[number]>();

  for (const r of batch.receipts) {
    if (r.studentId) {
      receiptByStudentId.set(r.studentId, r);
    }
    const status = PaperReceiptStatusSchema.parse(r.status);
    const reason = ISOLATION_REASON_MAP[status];
    if (reason) {
      isolatedReceipts.push({
        receiptId: r.id,
        studentId: r.studentId,
        studentName: r.student?.name ?? null,
        claimedName: r.claimedName,
        status,
        reason,
      });
    }
  }

  const skippedStudents: SkippedArchiveStudent[] = [];
  const responseReceipts: RecordQuestionResponseReceipt[] = [];
  let archivedStudentCount = 0;
  let partialStudentCount = 0;
  let failedStudentCount = 0;
  let createdCount = 0;
  let deduplicatedCount = 0;
  let conflictCount = 0;
  let errorCount = 0;

  for (let studentIdx = 0; studentIdx < parsed.items.length; studentIdx += 1) {
    const item = parsed.items[studentIdx];
    const receipt = item.receiptId
      ? receiptById.get(item.receiptId)
      : receiptByStudentId.get(item.studentId);

    if (item.receiptId && !receipt) {
      throw new ServiceError(`收件记录不存在或不属于该批次: ${item.receiptId}`, 404);
    }
    if (!receipt) {
      skippedStudents.push({
        studentId: item.studentId,
        receiptId: null,
        status: "no_receipt",
        reason: "学生在本批次中无收件记录，已拒绝归档",
      });
      continue;
    }
    if (!receipt.studentId) {
      skippedStudents.push({
        studentId: item.studentId,
        receiptId: receipt.id,
        status: "unclaimed",
        reason: "收件记录尚未认领绑定学生，已拒绝归档",
      });
      continue;
    }
    if (receipt.studentId !== item.studentId) {
      throw new ServiceError("收件记录绑定的学生与作答提交学生不一致", 409);
    }

    const rStatus = PaperReceiptStatusSchema.parse(receipt.status);
    const isoReason = ISOLATION_REASON_MAP[rStatus];
    if (isoReason) {
      skippedStudents.push({
        studentId: item.studentId,
        receiptId: receipt.id,
        status: rStatus,
        reason: isoReason,
      });
      continue;
    }

    if (internalOptions?.onBeforeStudentArchive) {
      await internalOptions.onBeforeStudentArchive(studentIdx, item.studentId);
    }

    const mappedInputs: RecordQuestionResponseInput[] = item.responses.map((resp) => {
      const slotByNoMatch = resp.questionNo
        ? (slotByNo.get(resp.questionNo) ?? slotByNo.get(normalizeQuestionNo(resp.questionNo)))
        : undefined;
      const slotByIdMatch = resp.questionId ? slotByQuestionId.get(resp.questionId) : undefined;

      if (
        resp.questionNo
        && resp.questionId
        && (!slotByNoMatch || !slotByIdMatch || slotByNoMatch.questionId !== slotByIdMatch.questionId)
      ) {
        throw new ServiceError(`题号 ${resp.questionNo} 与题目 ID ${resp.questionId} 指向不同拆题槽位`, 400);
      }

      const slot = slotByNoMatch ?? slotByIdMatch;
      if (!slot) {
        throw new ServiceError(
          `题目 ${resp.questionNo ?? resp.questionId ?? "(未知)"} 不属于本批次已拆题记录`,
          400,
        );
      }

      return {
        idempotencyKey: `batch:${batch.id}:s:${item.studentId}:q:${slot.questionNo}`,
        questionId: slot.questionId,
        questionVersionId: slot.questionVersionId,
        sourceAppearanceId: slot.appearanceId,
        studentId: item.studentId,
        classId: batch.classId ?? null,
        sessionId: effectiveSessionId ?? null,
        occurredAt: effectiveOccurredAt,
        submissionStatus: resp.submissionStatus,
        assistLevel: resp.assistLevel,
        outcome: resp.outcome,
        initialAnswerText: resp.initialAnswerText ?? null,
        revisedAnswerText: resp.revisedAnswerText ?? null,
        prompts: resp.prompts,
        score: resp.score ?? null,
        maxScore: resp.maxScore ?? null,
        teacherComment: resp.teacherComment ?? null,
        initialImageAssetId: resp.initialImageAssetId ?? null,
      };
    });

    const studentReceipts = await recordQuestionResponses(mappedInputs);
    responseReceipts.push(...studentReceipts);
    const studentCreated = studentReceipts.filter((r) => r.status === "created").length;
    const studentDeduplicated = studentReceipts.filter((r) => r.status === "deduplicated").length;
    const studentConflict = studentReceipts.filter((r) => r.status === "conflict").length;
    const studentError = studentReceipts.filter((r) => r.status === "error").length;

    createdCount += studentCreated;
    deduplicatedCount += studentDeduplicated;
    conflictCount += studentConflict;
    errorCount += studentError;

    const studentSucceeded = studentCreated + studentDeduplicated;
    const studentFailures = studentConflict + studentError;
    if (studentReceipts.length > 0 && studentFailures === 0 && studentSucceeded > 0) {
      archivedStudentCount += 1;
    } else if (studentSucceeded > 0) {
      partialStudentCount += 1;
    } else {
      failedStudentCount += 1;
    }

    const persistedCount = await countPersistedBatchResponsesForStudent(
      prisma,
      batch.id,
      item.studentId,
      completedList,
    );
    await prisma.studentPaperReceipt.update({
      where: { id: receipt.id },
      data: { archivedResponseCount: persistedCount },
    });
  }

  const { batchComplete } = await recomputeBatchArchiveStatus(prisma, batchId);

  const summary: ArchiveBatchResponsesSummary = {
    totalResponses: responseReceipts.length,
    createdCount,
    deduplicatedCount,
    conflictCount,
    errorCount,
    archivedStudentCount,
    partialStudentCount,
    failedStudentCount,
    skippedStudentCount: skippedStudents.length,
  };

  const callStatus: "completed" | "partial" | "failed" =
    failedStudentCount === 0
    && partialStudentCount === 0
    && skippedStudents.length === 0
    && conflictCount + errorCount === 0
    && archivedStudentCount > 0
      ? "completed"
      : archivedStudentCount === 0 && partialStudentCount === 0
        ? "failed"
        : "partial";

  return {
    callStatus,
    batchComplete,
    archivedStudentCount,
    partialStudentCount,
    failedStudentCount,
    summary,
    skippedStudents,
    isolatedReceipts,
    responseReceipts,
    ledger: await getPaperIntakeLedger(batchId),
  };
}

export { ALL_RECEIPT_STATUSES };
