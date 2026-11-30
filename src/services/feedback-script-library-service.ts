import * as XLSX from "xlsx";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { parseLessonFeedbackMaterial, type LessonFeedbackMaterial } from "@/lib/feedback-materials";
import type {
  FeedbackScriptConflictAction,
  FeedbackScriptConflictDecisions,
  FeedbackScriptEntry,
  FeedbackScriptLibraryAppendPreview,
  FeedbackScriptLibraryConflict,
  FeedbackScriptLibraryImportPayload,
  FeedbackScriptLibrary,
  FeedbackScriptLibraryResponse,
} from "@/lib/feedback-script-library";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { ServiceError } from "@/services/service-error";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 100;
const MAX_CELL_LENGTH = 20_000;
const MAX_TOTAL_TEXT_LENGTH = 500_000;

export class FeedbackScriptLibraryConflictError extends ServiceError {
  readonly preview: FeedbackScriptLibraryAppendPreview;

  constructor(preview: FeedbackScriptLibraryAppendPreview) {
    super(`有 ${preview.conflicts.length} 个课次与现有公共材料重复，请逐项选择跳过或替换`, 409);
    this.preview = preview;
  }
}

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeHeader(value: unknown) {
  return clean(value).replace(/[\s：:]/g, "");
}

function columnName(index: number) {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function findHeaderIndex(headers: string[], candidates: string[]) {
  return headers.findIndex((header) => candidates.includes(header));
}

function parseLessonNumber(value: unknown) {
  const match = clean(value).match(/(?:第\s*)?(\d{1,3})(?:\s*(?:节|课|次))?/);
  return match ? Number(match[1]) : null;
}

function safeCell(value: unknown, label: string) {
  const text = clean(value);
  if (text.length > MAX_CELL_LENGTH) throw new Error(`${label}内容过长，请精简后重试`);
  return text;
}

function removeRenewalPlaceholder(value: string, lessonNumber: number, warnings: string[]) {
  if (!/续班话术/.test(value)) return value;
  warnings.push(`第 ${lessonNumber} 课引用了“续班话术”，本次未导入该私反馈占位内容。`);
  return "";
}

export function parseFeedbackScriptWorkbook(buffer: ArrayBuffer): FeedbackScriptLibraryImportPayload {
  if (buffer.byteLength === 0) throw new Error("上传文件为空");
  if (buffer.byteLength > MAX_FILE_BYTES) throw new Error("话术库文件不能超过 5MB");

  const workbook = XLSX.read(buffer, { type: "array", cellDates: false });
  let selected: { rows: unknown[][]; headerRowIndex: number } | null = null;

  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
      header: 1,
      defval: "",
      raw: false,
    });
    const headerRowIndex = rows.slice(0, 10).findIndex((row) => {
      const headers = row.map(normalizeHeader);
      return headers.some((header) => ["课次", "课次/进度", "进度"].includes(header))
        && headers.includes("群反馈");
    });
    if (headerRowIndex >= 0) {
      selected = { rows, headerRowIndex };
      break;
    }
  }

  if (!selected) throw new Error("未找到包含“课次”和“群反馈”的表头");
  const { rows, headerRowIndex } = selected;
  const headers = (rows[headerRowIndex] ?? []).map(normalizeHeader);
  const lessonIndex = findHeaderIndex(headers, ["课次", "课次/进度", "进度"]);
  const topicIndex = findHeaderIndex(headers, ["课程主题", "教研内容", "课程内容", "课题", "主题"]);
  const groupIndex = findHeaderIndex(headers, ["群反馈"]);
  const assessmentIndex = findHeaderIndex(headers, ["统一测评说明", "统一出门测说明", "出门测统一说明", "测评说明"]);
  const perfectIndex = findHeaderIndex(headers, ["全对的私反馈", "全对私反馈"]);
  const errorIndex = findHeaderIndex(headers, ["有错误的私反馈", "有错的私反馈", "错误私反馈"]);
  const noteIndex = findHeaderIndex(headers, ["备注"]);

  if (lessonIndex < 0 || groupIndex < 0 || perfectIndex < 0 || errorIndex < 0) {
    throw new Error("表头需包含：课次、群反馈、全对的私反馈、有错误的私反馈");
  }

  const knownIndexes = new Set([
    lessonIndex,
    topicIndex,
    groupIndex,
    assessmentIndex,
    perfectIndex,
    errorIndex,
    noteIndex,
    findHeaderIndex(headers, ["主备人"]),
  ].filter((index) => index >= 0));
  const warnings: string[] = [];
  const maxColumns = Math.max(headers.length, ...rows.slice(headerRowIndex + 1).map((row) => row.length));
  for (let index = 0; index < maxColumns; index++) {
    if (knownIndexes.has(index)) continue;
    if (rows.slice(headerRowIndex + 1).some((row) => clean(row[index]))) {
      const label = headers[index] || `未命名列 ${columnName(index)}`;
      warnings.push(`${label}含有内容，但不是支持的话术列，已跳过。`);
    }
  }

  const entries: FeedbackScriptEntry[] = [];
  const seenLessons = new Set<number>();
  let totalTextLength = 0;
  for (let rowIndex = headerRowIndex + 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? [];
    const lessonRaw = clean(row[lessonIndex]);
    if (!lessonRaw && !row.some((value) => clean(value))) continue;
    const lessonNumber = parseLessonNumber(lessonRaw);
    if (lessonNumber === null || lessonNumber <= 0) {
      warnings.push(`第 ${rowIndex + 1} 行课次无法识别，已跳过。`);
      continue;
    }
    if (seenLessons.has(lessonNumber)) throw new Error(`第 ${lessonNumber} 课重复，请合并后重试`);
    seenLessons.add(lessonNumber);

    const topic = topicIndex >= 0 ? safeCell(row[topicIndex], `第 ${lessonNumber} 课教研内容`) : "";
    const groupFeedback = safeCell(row[groupIndex], `第 ${lessonNumber} 课群反馈`);
    const assessmentBrief = assessmentIndex >= 0 ? safeCell(row[assessmentIndex], `第 ${lessonNumber} 课统一测评说明`) : "";
    const perfectPrivateFeedback = removeRenewalPlaceholder(
      safeCell(row[perfectIndex], `第 ${lessonNumber} 课全对私反馈`),
      lessonNumber,
      warnings,
    );
    const errorPrivateFeedback = removeRenewalPlaceholder(
      safeCell(row[errorIndex], `第 ${lessonNumber} 课有错误私反馈`),
      lessonNumber,
      warnings,
    );
    const note = noteIndex >= 0 ? safeCell(row[noteIndex], `第 ${lessonNumber} 课备注`) : "";
    totalTextLength += topic.length + groupFeedback.length + assessmentBrief.length + perfectPrivateFeedback.length + errorPrivateFeedback.length + note.length;
    if (totalTextLength > MAX_TOTAL_TEXT_LENGTH) throw new Error("话术库文字总量过大，请拆分或精简后重试");
    const parsedMaterial = parseLessonFeedbackMaterial(groupFeedback, assessmentBrief);
    entries.push({
      lessonNumber,
      topic,
      groupFeedback,
      perfectPrivateFeedback,
      errorPrivateFeedback,
      note,
      material: {
        ...parsedMaterial,
        lessonTitle: topic || parsedMaterial.lessonTitle,
        scriptLessonNumber: lessonNumber,
        perfectPrivateTemplate: perfectPrivateFeedback || undefined,
        errorPrivateTemplate: errorPrivateFeedback || undefined,
      },
    });
    if (entries.length > MAX_ENTRIES) throw new Error(`话术库最多支持 ${MAX_ENTRIES} 个课次`);
  }

  if (entries.length === 0) throw new Error("没有识别到可导入的课次");
  entries.sort((left, right) => left.lessonNumber - right.lessonNumber);
  const title = rows.slice(0, headerRowIndex)
    .flatMap((row) => row.map(clean))
    .find(Boolean);
  return {
    version: 2,
    name: title?.slice(0, 200) || "学期话术库",
    entries,
    warnings: [...new Set(warnings)],
  };
}

function ensureUniqueEntries(entries: FeedbackScriptEntry[]) {
  const seen = new Set<number>();
  for (const entry of entries) {
    if (!Number.isInteger(entry.lessonNumber) || entry.lessonNumber <= 0) {
      throw new Error("话术库课次必须是正整数");
    }
    if (seen.has(entry.lessonNumber)) throw new Error(`第 ${entry.lessonNumber} 课重复，请合并后重试`);
    seen.add(entry.lessonNumber);
  }
  return entries;
}

function materialFromEntry(entry: FeedbackScriptEntry, updatedAt: string): LessonFeedbackMaterial {
  const parsed = entry.material && entry.material.version === 1
    ? entry.material
    : parseLessonFeedbackMaterial(entry.groupFeedback, "");
  return {
    ...parsed,
    lessonTitle: entry.topic || parsed.lessonTitle,
    scriptLessonNumber: entry.lessonNumber,
    perfectPrivateTemplate: parsed.perfectPrivateTemplate ?? (entry.perfectPrivateFeedback || undefined),
    errorPrivateTemplate: parsed.errorPrivateTemplate ?? (entry.errorPrivateFeedback || undefined),
    semesterScriptSource: { lessonNumber: entry.lessonNumber, libraryUpdatedAt: updatedAt },
  };
}

function normalizeLibrary(
  parsed: { version?: number; name?: string; entries?: FeedbackScriptEntry[]; warnings?: string[] },
  updatedAt: string,
): FeedbackScriptLibrary {
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
  ensureUniqueEntries(rawEntries);
  const entries = rawEntries.map((entry) => ({
    lessonNumber: entry.lessonNumber,
    topic: entry.topic ?? "",
    groupFeedback: entry.groupFeedback ?? "",
    perfectPrivateFeedback: entry.perfectPrivateFeedback ?? "",
    errorPrivateFeedback: entry.errorPrivateFeedback ?? "",
    note: entry.note ?? "",
    material: materialFromEntry(entry, updatedAt),
  }));
  if (!entries.length) throw new Error("已保存的话术库格式无效，请重新上传");
  return {
    version: 2,
    name: parsed.name || "学期公共材料库",
    entries,
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
    updatedAt,
  };
}

function parseStoredLibrary(semester: {
  feedbackScriptLibraryName: string | null;
  feedbackScriptLibraryJson: string | null;
  feedbackScriptLibraryUpdatedAt: Date | null;
}): FeedbackScriptLibrary | null {
  if (!semester.feedbackScriptLibraryJson || !semester.feedbackScriptLibraryUpdatedAt) return null;
  const parsed = JSON.parse(semester.feedbackScriptLibraryJson) as FeedbackScriptLibraryImportPayload;
  if (![1, 2].includes(parsed.version) || !Array.isArray(parsed.entries)) throw new Error("已保存的话术库格式无效，请重新上传");
  const normalized = normalizeLibrary(parsed, semester.feedbackScriptLibraryUpdatedAt.toISOString());
  return { ...normalized, name: semester.feedbackScriptLibraryName || normalized.name };
}

function toImportPayload(parsed: {
  version?: number;
  name?: string;
  entries?: FeedbackScriptEntry[];
  warnings?: string[];
}): FeedbackScriptLibraryImportPayload {
  if (![1, 2].includes(parsed.version ?? 1) || !Array.isArray(parsed.entries)) {
    throw new Error("导入材料预览格式无效，请重新选择文件");
  }
  ensureUniqueEntries(parsed.entries);
  if (parsed.entries.length === 0) throw new Error("没有识别到可导入的课次");
  return {
    version: parsed.version === 2 ? 2 : 1,
    name: String(parsed.name ?? "学期公共材料库").trim().slice(0, 200) || "学期公共材料库",
    entries: parsed.entries,
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map((warning) => String(warning)).slice(0, 200) : [],
  };
}

function parseImportPayload(raw: unknown): FeedbackScriptLibraryImportPayload {
  if (!raw || typeof raw !== "object") throw new Error("导入材料预览格式无效，请重新选择文件");
  return toImportPayload(raw as { version?: number; name?: string; entries?: FeedbackScriptEntry[]; warnings?: string[] });
}

function createAppendPreview(
  existing: FeedbackScriptLibrary | null,
  incoming: FeedbackScriptLibraryImportPayload,
): FeedbackScriptLibraryAppendPreview {
  const existingByLesson = new Map((existing?.entries ?? []).map((entry) => [entry.lessonNumber, entry]));
  const additions: FeedbackScriptEntry[] = [];
  const conflicts: FeedbackScriptLibraryConflict[] = [];
  for (const entry of incoming.entries) {
    const old = existingByLesson.get(entry.lessonNumber);
    if (old) conflicts.push({ lessonNumber: entry.lessonNumber, existing: old, incoming: entry });
    else additions.push(entry);
  }
  return { existing, incoming, additions, conflicts };
}

function normalizeConflictDecisions(raw: unknown): FeedbackScriptConflictDecisions {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const result: FeedbackScriptConflictDecisions = {};
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as { lessonNumber?: unknown; action?: unknown; decision?: unknown };
      const lessonNumber = Number(candidate.lessonNumber);
      const action = candidate.action ?? candidate.decision;
      if (Number.isInteger(lessonNumber) && (action === "skip" || action === "replace")) result[lessonNumber] = action;
    }
    return result;
  }
  if (typeof raw !== "object") return {};
  const result: FeedbackScriptConflictDecisions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const lessonNumber = Number(key);
    if (Number.isInteger(lessonNumber) && (value === "skip" || value === "replace")) result[lessonNumber] = value;
  }
  return result;
}

export function previewFeedbackScriptLibraryAppend(
  existing: FeedbackScriptLibrary | null,
  parsed: FeedbackScriptLibraryImportPayload,
) {
  return createAppendPreview(existing, toImportPayload(parsed));
}

type FeedbackScriptLibrarySource = ArrayBuffer | FeedbackScriptLibraryImportPayload;

function parseImportSource(source: FeedbackScriptLibrarySource) {
  return source instanceof ArrayBuffer ? parseFeedbackScriptWorkbook(source) : parseImportPayload(source);
}

async function readLibraryForSemester(
  db: PrismaClient | Prisma.TransactionClient,
  semesterId: string,
) {
  const semester = await db.semester.findUnique({
    where: { id: semesterId },
    select: {
      feedbackScriptLibraryName: true,
      feedbackScriptLibraryJson: true,
      feedbackScriptLibraryUpdatedAt: true,
    },
  });
  if (!semester) throw new ServiceError("学期不存在", 404);
  return parseStoredLibrary(semester);
}

/** Parse a candidate in memory and compare it with the current library. */
export async function previewFeedbackScriptLibraryAppendForSemester(
  db: PrismaClient | Prisma.TransactionClient,
  semesterId: string,
  source: FeedbackScriptLibrarySource,
) {
  await assertSemesterAvailable(semesterId, db);
  return previewFeedbackScriptLibraryAppend(await readLibraryForSemester(db, semesterId), parseImportSource(source));
}

/**
 * Append a normalized candidate after every conflicting lesson has an explicit
 * skip/replace decision. The candidate can be the in-memory preview payload,
 * so the original workbook never needs to be persisted or uploaded twice.
 */
export async function appendFeedbackScriptLibrary(
  prisma: PrismaClient,
  semesterId: string,
  source: FeedbackScriptLibrarySource,
  decisions?: FeedbackScriptConflictDecisions | Array<{ lessonNumber: number; action: FeedbackScriptConflictAction }>,
  sessionCode?: string,
): Promise<FeedbackScriptLibraryResponse> {
  const incoming = parseImportSource(source);
  const normalizedDecisions = normalizeConflictDecisions(decisions);
  const updated = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(semesterId, tx);
    const semester = await tx.semester.findUnique({
      where: { id: semesterId },
      select: {
        feedbackScriptLibraryName: true,
        feedbackScriptLibraryJson: true,
        feedbackScriptLibraryUpdatedAt: true,
      },
    });
    if (!semester) throw new ServiceError("学期不存在", 404);
    const existing = parseStoredLibrary(semester);
    const preview = createAppendPreview(existing, incoming);
    const missing = preview.conflicts.filter((conflict) => normalizedDecisions[conflict.lessonNumber] === undefined);
    if (missing.length > 0) {
      throw new FeedbackScriptLibraryConflictError({ ...preview, conflicts: missing });
    }

    const updatedAt = new Date();
    const replacementLessons = new Set(
      preview.conflicts
        .filter((conflict) => normalizedDecisions[conflict.lessonNumber] === "replace")
        .map((conflict) => conflict.lessonNumber),
    );
    const materializedIncoming = (entry: FeedbackScriptEntry) => ({
      lessonNumber: entry.lessonNumber,
      topic: entry.topic ?? "",
      groupFeedback: entry.groupFeedback ?? "",
      perfectPrivateFeedback: entry.perfectPrivateFeedback ?? "",
      errorPrivateFeedback: entry.errorPrivateFeedback ?? "",
      note: entry.note ?? "",
      material: materialFromEntry(entry, updatedAt.toISOString()),
    });
    const mergedEntries = [
      ...(existing?.entries ?? [])
        .filter((entry) => !replacementLessons.has(entry.lessonNumber))
        .map((entry) => entry),
      ...incoming.entries
        .filter((entry) => !preview.conflicts.some((conflict) => conflict.lessonNumber === entry.lessonNumber)
          || normalizedDecisions[entry.lessonNumber] === "replace")
        .map(materializedIncoming),
    ].sort((left, right) => left.lessonNumber - right.lessonNumber);

    const nextName = existing?.name || incoming.name;
    const nextWarnings = [...new Set([...(existing?.warnings ?? []), ...incoming.warnings])];
    return tx.semester.update({
      where: { id: semesterId },
      data: {
        feedbackScriptLibraryName: nextName,
        feedbackScriptLibraryJson: JSON.stringify({ version: 2, name: nextName, entries: mergedEntries, warnings: nextWarnings }),
        feedbackScriptLibraryUpdatedAt: updatedAt,
      },
      select: {
        feedbackScriptLibraryName: true,
        feedbackScriptLibraryJson: true,
        feedbackScriptLibraryUpdatedAt: true,
      },
    });
  });
  return {
    library: parseStoredLibrary(updated),
    recommendedLessonNumber: await recommendedLessonNumber(prisma, semesterId, sessionCode),
  };
}

export async function replaceFeedbackScriptLibrary(
  prisma: PrismaClient,
  semesterId: string,
  source: FeedbackScriptLibrarySource,
  sessionCode?: string,
): Promise<FeedbackScriptLibraryResponse> {
  const parsed = parseImportSource(source);
  const updatedAt = new Date();
  const normalized = normalizeLibrary(parsed, updatedAt.toISOString());
  const updated = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(semesterId, tx);
    const existing = await tx.semester.findUnique({ where: { id: semesterId }, select: { id: true } });
    if (!existing) throw new ServiceError("学期不存在", 404);
    return tx.semester.update({
      where: { id: semesterId },
      data: {
        feedbackScriptLibraryName: normalized.name,
        feedbackScriptLibraryJson: JSON.stringify({ version: normalized.version, name: normalized.name, entries: normalized.entries, warnings: normalized.warnings }),
        feedbackScriptLibraryUpdatedAt: updatedAt,
      },
      select: { feedbackScriptLibraryName: true, feedbackScriptLibraryJson: true, feedbackScriptLibraryUpdatedAt: true },
    });
  });
  return {
    library: parseStoredLibrary(updated),
    recommendedLessonNumber: await recommendedLessonNumber(prisma, semesterId, sessionCode),
  };
}

async function recommendedLessonNumber(prisma: PrismaClient | Prisma.TransactionClient, semesterId: string, sessionCode?: string) {
  if (!sessionCode) return null;
  const session = await prisma.classSession.findUnique({
    where: { code: sessionCode },
    select: { semesterId: true, type: true, lessonNumber: true, groupLessonSession: { select: { groupLesson: { select: { sequence: true } } } } },
  });
  return session?.semesterId === semesterId && session.type === "REGULAR"
    ? session.groupLessonSession?.groupLesson.sequence ?? session.lessonNumber
    : null;
}

export async function getFeedbackScriptLibrary(
  prisma: PrismaClient | Prisma.TransactionClient,
  semesterId: string,
  sessionCode?: string,
): Promise<FeedbackScriptLibraryResponse> {
  await assertSemesterAvailable(semesterId, prisma);
  const semester = await prisma.semester.findUnique({
    where: { id: semesterId },
    select: {
      feedbackScriptLibraryName: true,
      feedbackScriptLibraryJson: true,
      feedbackScriptLibraryUpdatedAt: true,
    },
  });
  if (!semester) throw new Error("学期不存在");
  return {
    library: parseStoredLibrary(semester),
    recommendedLessonNumber: await recommendedLessonNumber(prisma, semesterId, sessionCode),
  };
}

export async function saveFeedbackScriptLibrary(
  prisma: PrismaClient,
  semesterId: string,
  buffer: ArrayBuffer,
  sessionCode?: string,
  replaceExisting = false,
): Promise<FeedbackScriptLibraryResponse> {
  const parsed = parseFeedbackScriptWorkbook(buffer);
  const updatedAt = new Date();
  const normalized = normalizeLibrary(parsed, updatedAt.toISOString());
  const updated = await prisma.$transaction(async (tx) => {
    await assertSemesterAvailable(semesterId, tx);
    const existing = await tx.semester.findUnique({
      where: { id: semesterId },
      select: { id: true, feedbackScriptLibraryJson: true },
    });
    if (!existing) throw new ServiceError("学期不存在", 404);
    if (existing.feedbackScriptLibraryJson && !replaceExisting) {
      throw new ServiceError("当前学期已有公共材料库，整体替换前需要明确确认", 409);
    }
    return tx.semester.update({
      where: { id: semesterId },
      data: {
        feedbackScriptLibraryName: parsed.name,
        feedbackScriptLibraryJson: JSON.stringify({
          version: normalized.version,
          name: normalized.name,
          entries: normalized.entries,
          warnings: normalized.warnings,
        }),
        feedbackScriptLibraryUpdatedAt: updatedAt,
      },
      select: {
        feedbackScriptLibraryName: true,
        feedbackScriptLibraryJson: true,
        feedbackScriptLibraryUpdatedAt: true,
      },
    });
  });
  return {
    library: parseStoredLibrary(updated),
    recommendedLessonNumber: await recommendedLessonNumber(prisma, semesterId, sessionCode),
  };
}

export function createFeedbackScriptLibraryTemplate() {
  const worksheet = XLSX.utils.aoa_to_sheet([
    ["学期公共材料导入模板（示例内容请按需替换或删除）"],
    ["课次", "课程主题", "群反馈", "统一测评说明", "全对的私反馈", "有错误的私反馈", "备注"],
    [1, "示例课程主题", "示例群反馈", "示例统一测评说明", "示例全对私反馈", "示例有错误私反馈", "示例备注"],
  ]);
  worksheet["!cols"] = [
    { wch: 10 },
    { wch: 24 },
    { wch: 42 },
    { wch: 32 },
    { wch: 36 },
    { wch: 36 },
    { wch: 24 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "学期公共材料");
  return new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx" }));
}

export async function getFeedbackScriptMaterial(
  db: PrismaClient | Prisma.TransactionClient,
  semesterId: string,
  lessonNumber: number,
) {
  const response = await getFeedbackScriptLibrary(db, semesterId);
  const entry = response.library?.entries.find((item) => item.lessonNumber === lessonNumber);
  return entry?.material ?? null;
}
