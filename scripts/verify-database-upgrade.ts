import "dotenv/config";
import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sqliteFileUrl } from "../src/lib/sqlite-file-url";
import { createDatabaseBackup, restoreDatabaseBackup, verifyDatabaseBackup } from "../src/services/database-backup-service";

const WINDOWS_WORKER_TEMP_ENV = "STUDENT_TRACK_INTERNAL_UPGRADE_TEMP";
const TEMPORARY_DIRECTORY_PREFIX = "student-track-upgrade-";

// These tables contain business evidence or audit text. Foreign-key columns
// that are intentionally remapped by the semester migration are omitted from
// their fingerprints; identities, counts and evidence content must remain.
const PRESERVED_COLUMNS: Record<string, string[]> = {
  Semester: ["id", "name", "startDate", "endDate", "createdAt", "feedbackScriptLibraryName", "feedbackScriptLibraryJson", "feedbackScriptLibraryUpdatedAt"],
  Student: ["id", "studentId", "name", "gender", "createdAt", "updatedAt"],
  Label: ["id", "name"],
  StudentLabel: ["studentId", "labelId"],
  ClassSession: ["id", "code", "semesterId", "semesterNumber", "date", "createdAt"],
  SessionMetric: ["id", "studentId", "date", "scoreA", "scoreB", "scoreC", "scoreD", "operator", "createdAt"],
  SessionMetricHistory: ["id", "metricId", "studentId", "date", "scoreA", "scoreB", "scoreC", "scoreD", "operator", "archivedAt", "changeType"],
  Attendance: ["id", "studentId", "present", "createdAt"],
  Event: ["id", "studentId", "type", "description", "rawText", "createdAt"],
  Communication: ["id", "studentId", "target", "summary", "sourceKey", "createdAt"],
  DraftRecord: ["id", "rawText", "parsedResult", "reviewResult", "status", "sessionCode", "studentId", "createdAt"],
  SystemLog: ["id", "action", "targetType", "targetId", "targetName", "detail", "createdAt"],
  // `purpose` is renamed to `outputRequirement` by a later migration; use
  // common columns here and assert the renamed value separately.
  FeedbackPlan: ["id", "type", "status", "semesterId", "sessionId", "rangeStartSessionId", "rangeEndSessionId", "inputFingerprint", "planRevision", "createdAt", "updatedAt", "approvedAt", "exportedAt"],
  FeedbackPlanItem: ["id", "planId", "studentId", "status", "evidenceSnapshot", "compositionSnapshot", "auditSnapshot", "finalText", "finalTextHash", "selectedGenerationId", "reviewMode", "itemRevision", "createdAt", "updatedAt", "approvedAt", "exportedAt"],
  TeacherTask: ["id", "planId", "planItemId", "studentId", "action", "promiseExcerpt", "dueType", "dueDate", "estimatedMinutes", "status", "sourceHash", "createdAt", "approvedAt", "completedAt", "updatedAt"],
  GenerationRecord: ["id", "taskType", "stage", "lifecycle", "studentId", "operationKey", "sourceRefs", "sourceFingerprint", "promptVersion", "modelName", "modelRole", "modelProfileId", "modelSettings", "inputRevision", "parentGenerationId", "feedbackPlanItemId", "variantKey", "inputSnapshot", "outputSnapshot", "finalText", "warmSnapshot", "generatedAt", "adoptedAt", "compactedAt", "purgedAt", "staleAt", "createdAt", "updatedAt"],
  TeachingMemory: ["id", "scopeType", "semesterKey", "memoryTier", "content", "sourceRefs", "sourceFingerprint", "effectiveThrough", "generatedAt", "confirmedAt", "createdAt", "updatedAt"],
  MemoryCompactionRun: ["id", "semesterId", "fromSessionId", "toSessionId", "phase", "status", "sourceFingerprint", "affectedCount", "resultJson", "rollbackPayload", "undoUntil", "failureCode", "createdAt", "completedAt", "updatedAt"],
};

const FEEDBACK_PLAN_129_COLUMNS = [
  "id",
  "type",
  "outputRequirement",
  "status",
  "semesterId",
  "classId",
  "sessionId",
  "rangeStartSessionId",
  "rangeEndSessionId",
  "inputFingerprint",
  "inputSnapshot",
  "generationMode",
  "generationStartedAt",
  "generationCompletedAt",
  "generationElapsedMs",
  "generationRunStartedAt",
  "planRevision",
  "createdAt",
  "updatedAt",
  "approvedAt",
  "exportedAt",
  "archivedAt",
  "batchId",
  "batchOrder",
];

const FEEDBACK_PLAN_BATCH_129_COLUMNS = [
  "id",
  "requestKey",
  "semesterId",
  "type",
  "outputRequirement",
  "generationMode",
  "status",
  "currentPlanId",
  "failedPlanId",
  "sharedLessonRevisionId",
  "planRevision",
  "createdAt",
  "updatedAt",
  "archivedAt",
];

const FEEDBACK_129_PRESERVED_COLUMNS: Record<string, string[]> = {
  FeedbackPlan: FEEDBACK_PLAN_129_COLUMNS,
  FeedbackPlanBatch: FEEDBACK_PLAN_BATCH_129_COLUMNS,
};

const FEEDBACK_1210_PRESERVED_COLUMNS: Record<string, string[]> = {
  FeedbackPlan: [...FEEDBACK_PLAN_129_COLUMNS, "displayName", "basedOnPlanId"],
  FeedbackPlanBatch: [...FEEDBACK_PLAN_BATCH_129_COLUMNS, "displayName", "basedOnBatchId"],
};

type Inspection = {
  integrity: string[];
  foreignKeys: string[];
  rowCounts: Record<string, number>;
  contentFingerprints: Record<string, string>;
  columns: Record<string, string[]>;
};

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function stableValue(value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  return value;
}

async function existingTables(client: ReturnType<typeof createClient>) {
  const result = await client.execute("SELECT name FROM sqlite_master WHERE type='table'");
  return new Set(result.rows.map((row) => String(row.name)));
}

async function tableRowCount(client: ReturnType<typeof createClient>, table: string) {
  const result = await client.execute(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`);
  return Number(result.rows[0]?.count ?? 0);
}

async function inspect(
  databasePath: string,
  preservedColumns: Record<string, string[]> = PRESERVED_COLUMNS,
): Promise<Inspection> {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const tables = await existingTables(client);
    const rowCounts: Record<string, number> = {};
    const contentFingerprints: Record<string, string> = {};
    const columns: Record<string, string[]> = {};
    for (const [table, requestedColumns] of Object.entries(preservedColumns)) {
      if (!tables.has(table)) continue;
      const info = await client.execute(`PRAGMA table_info(${quoteIdentifier(table)})`);
      const available = new Set(info.rows.map((row) => String(row.name)));
      const selected = requestedColumns.filter((column) => available.has(column));
      if (selected.length === 0) continue;
      columns[table] = selected;
      const count = await client.execute(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`);
      rowCounts[table] = Number(count.rows[0]?.count ?? 0);
      const rows = await client.execute(`SELECT ${selected.map(quoteIdentifier).join(", ")} FROM ${quoteIdentifier(table)}`);
      const canonicalRows = rows.rows.map((row) => JSON.stringify(
        Object.fromEntries(selected.map((column) => [column, stableValue(row[column])])),
      )).sort();
      contentFingerprints[table] = createHash("sha256").update(canonicalRows.join("\n")).digest("hex");
    }
    const integrity = await client.execute("PRAGMA integrity_check");
    const foreignKeys = await client.execute("PRAGMA foreign_key_check");
    return {
      integrity: integrity.rows.map((row) => String(row.integrity_check)),
      foreignKeys: foreignKeys.rows.map((row) => JSON.stringify(row)),
      rowCounts,
      contentFingerprints,
      columns,
    };
  } finally {
    client.close();
  }
}

function assertPreserved(before: Inspection, after: Inspection, label: string) {
  if (before.integrity.join(",") !== "ok" || after.integrity.join(",") !== "ok") throw new Error(`${label} integrity_check 失败`);
  if (before.foreignKeys.length || after.foreignKeys.length) throw new Error(`${label} foreign_key_check 失败`);
  for (const table of Object.keys(before.rowCounts)) {
    if (before.rowCounts[table] !== after.rowCounts[table]) throw new Error(`${label} ${table} 行数变化：${before.rowCounts[table]} -> ${after.rowCounts[table]}`);
    if (before.contentFingerprints[table] !== after.contentFingerprints[table]) throw new Error(`${label} ${table} 证据内容指纹变化`);
  }
}

function assertColumnsAvailable(
  inspection: Inspection,
  expectedColumns: Record<string, string[]>,
  label: string,
) {
  for (const [table, expected] of Object.entries(expectedColumns)) {
    const available = new Set(inspection.columns[table] ?? []);
    const missing = expected.filter((column) => !available.has(column));
    if (missing.length) throw new Error(`${label} ${table} 缺少待比较旧列：${missing.join(", ")}`);
  }
}

async function assertNewSchema(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const tables = await existingTables(client);
    for (const table of ["StudentClassEnrollment", "Class", "Student", "FeedbackPlan", "FeedbackPlanBatch"]) {
      if (!tables.has(table)) throw new Error(`缺少新表 ${table}`);
    }
    const studentColumns = new Set((await client.execute("PRAGMA table_info(\"Student\")")).rows.map((row) => String(row.name)));
    const semesterColumns = new Set((await client.execute("PRAGMA table_info(\"Semester\")")).rows.map((row) => String(row.name)));
    const classColumns = new Set((await client.execute("PRAGMA table_info(\"Class\")")).rows.map((row) => String(row.name)));
    const draftColumns = new Set((await client.execute("PRAGMA table_info(\"DraftRecord\")")).rows.map((row) => String(row.name)));
    const classGroupColumns = new Set((await client.execute("PRAGMA table_info(\"ClassGroup\")")).rows.map((row) => String(row.name)));
    if (studentColumns.has("classId") || studentColumns.has("rosterStatus") || studentColumns.has("statusEffectiveAt")) throw new Error("Student 仍包含全局班级或花名册字段");
    if (!classColumns.has("semesterId") || !classColumns.has("deletedAt")) throw new Error("Class 缺少 semesterId 或回收站字段");
    if (!semesterColumns.has("deletedAt")) throw new Error("Semester 缺少回收站字段");
    if (!draftColumns.has("intakeRunId")) throw new Error("DraftRecord 缺少录入运行关联字段");
    if (!classGroupColumns.has("leadClassId")) throw new Error("ClassGroup 缺少主班字段");
    const planInfo = await client.execute("PRAGMA table_info(\"FeedbackPlan\")");
    const batchInfo = await client.execute("PRAGMA table_info(\"FeedbackPlanBatch\")");
    const metricInfo = await client.execute("PRAGMA table_info(\"SessionMetric\")");
    const metricHistoryInfo = await client.execute("PRAGMA table_info(\"SessionMetricHistory\")");
    for (const info of [metricInfo, metricHistoryInfo]) {
      for (const column of ["scoreA", "scoreB", "scoreC", "scoreD"]) {
        const field = info.rows.find((row) => row.name === column);
        if (!field || Number(field.notnull) !== 0 || field.dflt_value !== null) throw new Error(`${column} 必须可为空且无补分默认值`);
      }
      for (const column of ["rawScore", "maxScore", "assessmentStatus", "conversionRuleVersion"]) {
        if (!info.rows.some((row) => row.name === column)) throw new Error(`缺少原始成绩字段 ${column}`);
      }
    }
    const invalidNumbering = await client.execute(`SELECT id FROM ClassSession WHERE type != 'REGULAR' OR lessonNumber IS NULL OR lessonNumber != semesterNumber LIMIT 1`);
    if (invalidNumbering.rows.length) throw new Error("旧课次必须保持正常课及原有共享课次号");
    const invalidCounters = await client.execute(`SELECT id FROM Class WHERE nextLessonNumber != COALESCE((SELECT MAX(lessonNumber) FROM ClassSession WHERE classId = Class.id), 0) + 1`);
    if (invalidCounters.rows.length) throw new Error("班级稳定授课编号计数器回填不正确");
    if (!tables.has("ClassSessionConfigHistory")) throw new Error("缺少课次配置历史");
    const transcriptDefaults = await client.execute("SELECT id FROM ClassSession WHERE transcriptFactsSnapshot IS NOT NULL LIMIT 1");
    const transcriptEventDefaults = await client.execute("SELECT id FROM Event WHERE transcriptDraftId IS NOT NULL OR transcriptCandidateId IS NOT NULL LIMIT 1");
    if (transcriptDefaults.rows.length || transcriptEventDefaults.rows.length) throw new Error("升级不得将旧事实推断成逐字稿来源");
    const planColumns = new Set(planInfo.rows.map((row) => String(row.name)));
    const batchColumns = new Set(batchInfo.rows.map((row) => String(row.name)));
    const planItemColumns = new Set((await client.execute("PRAGMA table_info(\"FeedbackPlanItem\")")).rows.map((row) => String(row.name)));
    if (!["displayName", "basedOnPlanId", "outputRequirement", "inputSnapshot", "archivedAt", "generationMode", "generationStartedAt", "generationCompletedAt", "generationElapsedMs", "generationRunStartedAt"].every((column) => planColumns.has(column))) {
      throw new Error("FeedbackPlan 缺少命名、来源、快照、归档、生成模式或计时字段");
    }
    if (!["displayName", "basedOnBatchId"].every((column) => batchColumns.has(column))) {
      throw new Error("FeedbackPlanBatch 缺少命名或来源字段");
    }
    if (!["generationError", "generationStartedAt", "generationCompletedAt", "generationDurationMs"].every((column) => planItemColumns.has(column))) {
      throw new Error("FeedbackPlanItem 缺少生成失败或计时字段");
    }
    for (const [table, info] of [["SessionMetric", metricInfo], ["SessionMetricHistory", metricHistoryInfo]] as const) {
      const scoreA = info.rows.find((row) => String(row.name) === "scoreA");
      if (String(scoreA?.type ?? "").toUpperCase() !== "REAL") throw new Error(`${table}.scoreA 不是 REAL`);
    }
    const batchStatus = batchInfo.rows.find((row) => String(row.name) === "status");
    const batchStatusDefault = String(batchStatus?.dflt_value ?? "").replaceAll("'", "").replaceAll('"', "");
    if (batchStatusDefault !== "draft") throw new Error(`FeedbackPlanBatch status 默认值不是 draft：${String(batchStatus?.dflt_value ?? "NULL")}`);
    const planForeignKeys = await client.execute("PRAGMA foreign_key_list(\"FeedbackPlan\")");
    const batchForeignKeys = await client.execute("PRAGMA foreign_key_list(\"FeedbackPlanBatch\")");
    const hasPlanSelfReference = planForeignKeys.rows.some((row) => (
      String(row.table) === "FeedbackPlan"
      && String(row.from) === "basedOnPlanId"
      && String(row.to) === "id"
      && String(row.on_delete).toUpperCase() === "SET NULL"
    ));
    const hasBatchSelfReference = batchForeignKeys.rows.some((row) => (
      String(row.table) === "FeedbackPlanBatch"
      && String(row.from) === "basedOnBatchId"
      && String(row.to) === "id"
      && String(row.on_delete).toUpperCase() === "SET NULL"
    ));
    if (!hasPlanSelfReference) throw new Error("FeedbackPlan 缺少 basedOnPlanId 自关联外键");
    if (!hasBatchSelfReference) throw new Error("FeedbackPlanBatch 缺少 basedOnBatchId 自关联外键");
    for (const retiredTable of ["WorkHistory", "FeedbackGenerationSelection"]) {
      if (tables.has(retiredTable)) throw new Error(`旧表 ${retiredTable} 未删除`);
    }
    const mismatched = await client.execute(`
      SELECT COUNT(*) AS count
      FROM StudentClassEnrollment e JOIN Class c ON c.id = e.classId
      WHERE c.semesterId <> e.semesterId
    `);
    if (Number(mismatched.rows[0]?.count ?? 0) !== 0) throw new Error("存在跨学期班级归属");
    const duplicate = await client.execute(`SELECT COUNT(*) AS count FROM (SELECT studentId, semesterId, COUNT(*) c FROM StudentClassEnrollment GROUP BY studentId, semesterId HAVING c > 1)`);
    if (Number(duplicate.rows[0]?.count ?? 0) !== 0) throw new Error("同一学生同一学期存在多个归属");
    const integrity = await client.execute("PRAGMA integrity_check");
    const foreignKeys = await client.execute("PRAGMA foreign_key_check");
    if (integrity.rows.map((row) => String(row.integrity_check)).join(",") !== "ok" || foreignKeys.rows.length) throw new Error("升级后 SQLite 完整性检查失败");
  } finally {
    client.close();
  }
}

async function migrationNames(projectRoot: string) {
  const directory = path.join(projectRoot, "prisma", "migrations");
  return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

async function applyMigrationFiles(projectRoot: string, databasePath: string, names: string[]) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    for (const name of names) {
      const sql = await readFile(path.join(projectRoot, "prisma", "migrations", name, "migration.sql"), "utf8");
      await client.executeMultiple(sql);
    }
  } finally {
    client.close();
  }
}

const ASSESSMENT_MIGRATION = "20261215190000_b4_assessment_versions";
const ASSESSMENT_TABLES = ["ScoringRuleVersion", "EventAssessment"];

// Preserve whitespace inside SQL literals and quoted identifiers. SQLite stores
// the original CREATE statements, including CHECKs and deferred foreign keys.
function normalizeSchemaSql(sql: string) {
  return sql.replace(/('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\])|\s+/g,
    (match, quoted: string | undefined) => quoted ?? match.replace(/\s+/g, " ")).trim().replace(/;$/, "");
}

async function assessmentSchema(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const result = await client.execute({
      sql: "SELECT type, name, sql FROM sqlite_master WHERE (tbl_name IN (?, ?) OR (type = 'trigger' AND name GLOB 'assessment_*')) AND type IN ('table', 'index', 'trigger') AND sql IS NOT NULL ORDER BY type, name",
      args: ASSESSMENT_TABLES,
    });
    const objects = new Map(result.rows.map((row) => [
      `${String(row.type)}:${String(row.name)}`,
      normalizeSchemaSql(String(row.sql)),
    ]));
    for (const table of ASSESSMENT_TABLES) {
      if (!objects.has(`table:${table}`)) throw new Error(`评分迁移缺少表 ${table}`);
    }
    return objects;
  } finally {
    client.close();
  }
}

function assertAssessmentSchema(expected: Map<string, string>, actual: Map<string, string>, label: string) {
  for (const [name, sql] of expected) {
    if (actual.get(name) !== sql) throw new Error(`${label} 评分表定义改变或丢失：${name}`);
  }
}

async function seedSyntheticLegacyDatabase(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.executeMultiple(`
      INSERT INTO "Semester" ("id", "name", "startDate", "endDate", "createdAt") VALUES
        ('semester-old', '固定旧学期', '2026-01-01', '2026-06-30', '2026-01-01T00:00:00.000Z'),
        ('semester-current', '固定当前学期', '2026-07-01', '2026-12-31', '2026-07-01T00:00:00.000Z');
      INSERT INTO "Class" ("id", "code", "name") VALUES
        ('class-shared', 'G3-01', '固定跨学期班'),
        ('class-orphan', 'G3-02', '固定无课次班'),
        ('class-history-only', 'G3-03', '固定仅历史活动当前名单班'),
        ('class-memory-only', 'G3-04', '固定仅记忆班');
      INSERT INTO "Student" ("id", "name", "classId", "studentId", "gender", "rosterStatus", "statusEffectiveAt", "createdAt", "updatedAt") VALUES
        ('student-history', '固定历史学生', 'class-shared', 'FIXED-HISTORY', '女', 'ACTIVE', '2026-07-01T00:00:00.000Z', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z'),
        ('student-inactive', '固定非活跃学生', 'class-shared', 'FIXED-INACTIVE', '男', 'INACTIVE', '2026-07-15T00:00:00.000Z', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z'),
        ('student-transfer', '固定转班学生', 'class-shared', 'FIXED-TRANSFER', '女', 'ACTIVE', '2026-07-15T00:00:00.000Z', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z'),
        ('student-roster-only', '固定当前名单学生', 'class-orphan', 'FIXED-ROSTER', '男', 'ACTIVE', '2026-07-15T00:00:00.000Z', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z'),
        ('student-current-fallback', '固定当前补录学生', 'class-history-only', 'FIXED-CURRENT-FALLBACK', '女', 'ACTIVE', '2026-07-15T00:00:00.000Z', '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:05.000Z');
      INSERT INTO "ClassSession" ("id", "code", "semesterId", "semesterNumber", "date", "classId", "createdAt") VALUES
        ('session-old', '2026030101', 'semester-old', 1, '2026-03-01', 'class-shared', '2026-03-01T00:00:00.000Z'),
        ('session-current', '2026080101', 'semester-current', 1, '2026-08-01', 'class-shared', '2026-08-01T00:00:00.000Z'),
        ('session-history-only', '2026040101', 'semester-old', 2, '2026-04-01', 'class-history-only', '2026-04-01T00:00:00.000Z');
      INSERT INTO "SessionMetric" ("id", "studentId", "date", "scoreA", "scoreB", "scoreC", "scoreD", "operator", "sessionId", "createdAt") VALUES
        ('metric-old', 'student-history', '2026-03-01', 4, 3, 5, 4, 'teacher', 'session-old', '2026-03-01T04:00:00.000Z'),
        ('metric-transfer', 'student-transfer', '2026-08-01', 5, 4, 4, 5, 'teacher', 'session-current', '2026-08-01T04:00:00.000Z');
      INSERT INTO "Attendance" ("id", "sessionId", "studentId", "present", "createdAt") VALUES
        ('attendance-old', 'session-old', 'student-history', 1, '2026-03-01T04:00:00.000Z'),
        ('attendance-inactive', 'session-current', 'student-inactive', 0, '2026-08-01T04:00:00.000Z');
      INSERT INTO "Event" ("id", "studentId", "sessionId", "type", "description", "rawText", "createdAt") VALUES
        ('event-old', 'student-history', 'session-old', '课堂表现', '固定历史表现', '固定历史原始事实', '2026-03-01T04:00:00.000Z');
      INSERT INTO "Communication" ("id", "studentId", "sessionId", "target", "summary", "sourceKey", "createdAt") VALUES
        ('communication-old', 'student-history', 'session-old', '母亲', '固定历史沟通摘要', 'fixed-source-key', '2026-03-01T04:00:00.000Z');
      INSERT INTO "FeedbackPlan" ("id", "type", "purpose", "status", "semesterId", "classId", "sessionId", "inputFingerprint", "planRevision", "createdAt", "updatedAt") VALUES
        ('plan-old', 'class_update', '固定历史反馈计划', 'approved', 'semester-old', 'class-shared', 'session-old', 'fixed-plan-fingerprint', 1, '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "FeedbackPlanItem" ("id", "planId", "studentId", "status", "evidenceSnapshot", "compositionSnapshot", "auditSnapshot", "finalText", "finalTextHash", "reviewMode", "itemRevision", "createdAt", "updatedAt") VALUES
        ('plan-item-old', 'plan-old', 'student-history', 'approved', '{"evidence":"固定证据"}', '{"modules":[]}', '{"ok":true}', '固定历史反馈文本', 'fixed-text-hash', 'teacher_edited', 2, '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "TeacherTask" ("id", "planId", "planItemId", "studentId", "classId", "action", "dueType", "dueSessionId", "status", "createdAt", "updatedAt") VALUES
        ('task-old', 'plan-old', 'plan-item-old', 'student-history', 'class-shared', '固定历史跟进', 'session', 'session-old', 'pending', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "GenerationRecord" ("id", "taskType", "stage", "lifecycle", "semesterId", "classId", "sessionId", "studentId", "sourceFingerprint", "promptVersion", "modelName", "modelSettings", "sourceRefs", "inputSnapshot", "outputSnapshot", "finalText", "generatedAt", "createdAt", "updatedAt") VALUES
        ('generation-old', 'feedback', 'draft', 'hot', 'semester-old', 'class-shared', 'session-old', 'student-history', 'fixed-generation-fingerprint', 'fixed-prompt', 'fixed-model', '{}', '[]', '{"source":"固定"}', '{"output":"固定"}', '固定生成文本', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "FeedbackGenerationSelection" ("id", "sessionId", "studentId", "selectedGenerationId", "selectedAt", "createdAt", "updatedAt") VALUES
        ('selection-old', 'session-old', 'student-history', 'generation-old', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "TeachingMemory" ("id", "scopeType", "scopeId", "semesterKey", "semesterId", "memoryTier", "status", "content", "sourceFingerprint", "createdAt", "updatedAt") VALUES
        ('memory-old', 'class', 'class-shared', 'semester-old', 'semester-old', 'semester', 'confirmed', '{"summary":"固定旧班记忆"}', 'fixed-memory-fingerprint', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z'),
        ('memory-only', 'class', 'class-memory-only', 'semester-old', 'semester-old', 'semester', 'confirmed', '{"summary":"固定仅记忆班"}', 'fixed-memory-only-fingerprint', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "MemoryCompactionRun" ("id", "classId", "semesterId", "phase", "status", "sourceFingerprint", "affectedCount", "resultJson", "createdAt", "updatedAt") VALUES
        ('compaction-old', 'class-shared', 'semester-old', 'hot-to-warm', 'succeeded', 'fixed-compaction-fingerprint', 1, '{"summary":"固定压缩"}', '2026-03-01T05:00:00.000Z', '2026-03-01T05:00:00.000Z');
      INSERT INTO "WorkHistory" ("id", "module", "key", "title", "state", "createdAt") VALUES
        ('history-fixed', 'feedback', '2026030101', '固定旧反馈历史', '{"students":[{"id":"student-history","feedback":"固定历史内容"}]}', '2026-03-01T06:00:00.000Z');
      INSERT INTO "SystemLog" ("id", "action", "targetType", "targetId", "targetName", "detail", "createdAt") VALUES
        ('log-fixed', 'score.updated', 'Student', 'student-history', '固定历史学生', '{"source":"fixed"}', '2026-03-01T06:00:00.000Z');
    `);
  } finally {
    client.close();
  }
}

async function seedSynthetic129FeedbackDatabase(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.executeMultiple(`
      INSERT INTO "Semester" ("id", "name", "startDate", "endDate", "createdAt") VALUES
        ('semester-129', '固定 1.2.9 学期', '2026-07-01', '2026-12-31', '2026-07-01T00:00:00.000Z');
      INSERT INTO "Class" ("id", "semesterId", "code", "name") VALUES
        ('class-129', 'semester-129', 'FIXED-129', '固定 1.2.9 班级');
      INSERT INTO "ClassSession" ("id", "code", "semesterId", "semesterNumber", "date", "classId", "commonMaterialSnapshot", "commonMaterialConfirmedAt", "createdAt") VALUES
        ('session-129', '2026083109', 'semester-129', 9, '2026-08-31', 'class-129', '{"summary":"固定公共材料"}', '2026-08-31T08:00:00.000Z', '2026-08-31T08:00:00.000Z');
      INSERT INTO "FeedbackPlanBatch" (
        "id", "requestKey", "semesterId", "type", "outputRequirement", "generationMode",
        "currentPlanId", "failedPlanId", "sharedLessonRevisionId", "planRevision",
        "createdAt", "updatedAt", "archivedAt"
      ) VALUES (
        'batch-129', 'fixed-129-request', 'semester-129', 'event_micro', '固定批次要求', 'fast',
        'plan-129', NULL, NULL, 7,
        '2026-08-31T08:10:00.000Z', '2026-08-31T08:20:00.000Z', NULL
      );
      INSERT INTO "FeedbackPlan" (
        "id", "type", "outputRequirement", "status", "semesterId", "classId", "sessionId",
        "rangeStartSessionId", "rangeEndSessionId", "inputFingerprint", "inputSnapshot",
        "generationMode", "generationStartedAt", "generationCompletedAt", "generationElapsedMs",
        "generationRunStartedAt", "planRevision", "createdAt", "updatedAt", "approvedAt",
        "exportedAt", "archivedAt", "batchId", "batchOrder"
      ) VALUES (
        'plan-129', 'event_micro', '固定计划要求', 'approved', 'semester-129', 'class-129', 'session-129',
        'session-129', 'session-129', 'fixed-129-fingerprint',
        '{"version":1,"semesterId":"semester-129","classId":"class-129","sessionId":"session-129","sessionCode":"2026083109","sourceFingerprint":"fixed-129-source","lessonMaterial":{"version":1,"groupFeedbackRaw":"固定 V1 班级素材","assessmentBriefRaw":"","lessonTitle":"固定 V1 课程","classroomContent":["固定内容"],"classroomFocus":[],"classroomExplanation":[],"homework":[],"assessmentFocus":[],"correctionAdvice":[],"otherNotes":[]},"generationPreferences":{"closureType":"positive_recognition","moduleKeys":["observed_moment"]}}',
        'fast', '2026-08-31T08:21:00.000Z', '2026-08-31T08:22:00.000Z', 61000,
        '2026-08-31T08:21:01.000Z', 11, '2026-08-31T08:10:00.000Z', '2026-08-31T08:30:00.000Z',
        '2026-08-31T08:25:00.000Z', '2026-08-31T08:30:00.000Z', NULL, 'batch-129', 1
      );
    `);
  } finally {
    client.close();
  }
}

async function assertNamedFeedbackPlanUpgradeSemantics(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const plans = await client.execute(`
      SELECT displayName, basedOnPlanId, status, inputSnapshot
      FROM FeedbackPlan
      WHERE id = 'plan-129'
    `);
    const plan = plans.rows[0];
    if (!plan) throw new Error("1.2.9 合成计划在升级后丢失");
    if (plan.displayName !== null || plan.basedOnPlanId !== null) throw new Error("旧计划的名称或来源字段默认值不为 NULL");
    if (String(plan.status) !== "approved") throw new Error(`旧计划状态被改写为 ${String(plan.status)}`);
    const snapshot = JSON.parse(String(plan.inputSnapshot)) as { version?: unknown };
    if (snapshot.version !== 1) throw new Error("旧计划的 V1 inputSnapshot 未保留");

    const batches = await client.execute(`
      SELECT displayName, basedOnBatchId, status
      FROM FeedbackPlanBatch
      WHERE id = 'batch-129'
    `);
    const batch = batches.rows[0];
    if (!batch) throw new Error("1.2.9 合成批次在升级后丢失");
    if (batch.displayName !== null || batch.basedOnBatchId !== null) throw new Error("旧批次的名称或来源字段默认值不为 NULL");
    if (String(batch.status) !== "ready") throw new Error(`旧批次状态被改写为 ${String(batch.status)}`);

    await client.execute({
      sql: `
        INSERT INTO FeedbackPlanBatch (
          id, displayName, basedOnBatchId, requestKey, semesterId, type, outputRequirement, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        "batch-129-derived",
        "修正批次",
        "batch-129",
        "fixed-129-derived-request",
        "semester-129",
        "event_micro",
        "修正批次要求",
        "2026-08-31T09:00:00.000Z",
      ],
    });
    const derivedBatch = await client.execute(`SELECT status, basedOnBatchId FROM FeedbackPlanBatch WHERE id = 'batch-129-derived'`);
    if (String(derivedBatch.rows[0]?.status) !== "draft") throw new Error("新建 FeedbackPlanBatch 未使用 draft 默认状态");
    if (String(derivedBatch.rows[0]?.basedOnBatchId) !== "batch-129") throw new Error("FeedbackPlanBatch 来源关系未写入");

    await client.execute({
      sql: `
        INSERT INTO FeedbackPlan (
          id, displayName, basedOnPlanId, type, outputRequirement, semesterId, classId,
          sessionId, inputFingerprint, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        "plan-129-derived",
        "修正计划",
        "plan-129",
        "event_micro",
        "修正计划要求",
        "semester-129",
        "class-129",
        "session-129",
        "fixed-129-derived-fingerprint",
        "2026-08-31T09:00:00.000Z",
      ],
    });
    const derivedPlan = await client.execute(`SELECT displayName, basedOnPlanId FROM FeedbackPlan WHERE id = 'plan-129-derived'`);
    if (String(derivedPlan.rows[0]?.displayName) !== "修正计划" || String(derivedPlan.rows[0]?.basedOnPlanId) !== "plan-129") {
      throw new Error("FeedbackPlan 名称或来源关系未写入");
    }
    const foreignKeys = await client.execute("PRAGMA foreign_key_check");
    if (foreignKeys.rows.length) throw new Error("命名计划与来源关系写入后 foreign_key_check 失败");
  } finally {
    client.close();
  }
}

async function assertSyntheticSemantics(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const classRows = await client.execute(`SELECT id, semesterId, code FROM Class WHERE code = 'G3-01' ORDER BY semesterId`);
    if (classRows.rows.length !== 2) throw new Error("跨学期班级未拆分为两个实体");
    const currentClass = classRows.rows.find((row) => row.semesterId === "semester-current");
    const oldClass = classRows.rows.find((row) => row.semesterId === "semester-old");
    if (!currentClass || !oldClass || String(currentClass.id) !== "class-shared" || String(oldClass.id) !== "class-shared--semester-old") throw new Error("班级 ID 保留/确定性拆分不符合预期");
    const enrollmentRows = await client.execute(`SELECT studentId, semesterId, classId, rosterStatus FROM StudentClassEnrollment ORDER BY studentId, semesterId`);
    const byKey = new Map(enrollmentRows.rows.map((row) => [`${row.studentId}:${row.semesterId}`, row]));
    if (String(byKey.get("student-history:semester-old")?.classId) !== "class-shared--semester-old") throw new Error("历史学生归属未映射到旧学期班级");
    if (String(byKey.get("student-history:semester-current")?.classId) !== "class-shared" || String(byKey.get("student-history:semester-current")?.rosterStatus) !== "ACTIVE") throw new Error("当前学生归属未继承");
    if (String(byKey.get("student-inactive:semester-current")?.rosterStatus) !== "INACTIVE") throw new Error("非活跃状态未按当前学期继承");
    if (!byKey.has("student-roster-only:semester-current")) throw new Error("无课次名单学生未补当前归属");
    if (!byKey.has("student-current-fallback:semester-current")) throw new Error("仅有历史活动的班级未补当前名单归属");
    const fallbackClasses = await client.execute(`SELECT id, semesterId FROM Class WHERE code = 'G3-03' ORDER BY semesterId`);
    if (fallbackClasses.rows.length !== 2 || !fallbackClasses.rows.some((row) => row.semesterId === "semester-current" && row.id === "class-history-only")) throw new Error("历史班级的当前名单映射不符合预期");
    const sessions = await client.execute(`SELECT id, classId FROM ClassSession ORDER BY id`);
    const sessionMap = new Map(sessions.rows.map((row) => [String(row.id), String(row.classId)]));
    if (sessionMap.get("session-old") !== "class-shared--semester-old" || sessionMap.get("session-current") !== "class-shared") throw new Error("历史课次班级映射错误");
    const memory = await client.execute(`SELECT scopeId, status FROM TeachingMemory WHERE id = 'memory-old'`);
    if (String(memory.rows[0]?.scopeId) !== "class-shared--semester-old" || String(memory.rows[0]?.status) !== "stale") throw new Error("跨学期班级记忆未标记 stale");
    const memoryOnly = await client.execute(`SELECT scopeId FROM TeachingMemory WHERE id = 'memory-only'`);
    if (String(memoryOnly.rows[0]?.scopeId) !== "class-memory-only") throw new Error("仅由教学记忆引用的班级学期映射错误");
    const plans = await client.execute(`SELECT outputRequirement, inputSnapshot, archivedAt FROM FeedbackPlan WHERE id = 'plan-old'`);
    if (String(plans.rows[0]?.outputRequirement) !== "固定历史反馈计划") throw new Error("反馈计划要求字段未从旧 purpose 保留");
    if (String(plans.rows[0]?.inputSnapshot) !== "{}" || plans.rows[0]?.archivedAt !== null) throw new Error("反馈计划新字段默认值不正确");
    const retired = await client.execute(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('WorkHistory', 'FeedbackGenerationSelection')`);
    if (retired.rows.length !== 0) throw new Error("旧反馈历史表仍然存在");
  } finally {
    client.close();
  }
}

async function verifySyntheticUpgrade(projectRoot: string, temporaryDirectory: string) {
  const databasePath = path.join(temporaryDirectory, "synthetic-old.db");
  const names = await migrationNames(projectRoot);
  const migrationName = "20260803123000_add_semester_classes_and_student_enrollments";
  const oldNames = names.filter((name) => name < migrationName);
  const newMigrations = names.filter((name) => name >= migrationName);
  if (!newMigrations.length) throw new Error("找不到学期班级迁移");
  await applyMigrationFiles(projectRoot, databasePath, oldNames);
  await seedSyntheticLegacyDatabase(databasePath);
  const legacyClient = createClient({ url: sqliteFileUrl(databasePath) });
  const workHistoryCount = await tableRowCount(legacyClient, "WorkHistory");
  legacyClient.close();
  if (workHistoryCount !== 1) throw new Error(`合成旧库 WorkHistory 行数异常：${workHistoryCount}`);
  const before = await inspect(databasePath);
  await applyMigrationFiles(projectRoot, databasePath, newMigrations);
  const after = await inspect(databasePath);
  assertPreserved(before, after, "固定合成旧库");
  await assertNewSchema(databasePath);
  await assertSyntheticSemantics(databasePath);
}

async function verifySynthetic129FeedbackUpgrade(projectRoot: string, temporaryDirectory: string) {
  const databasePath = path.join(temporaryDirectory, "synthetic-1.2.9-feedback.db");
  const names = await migrationNames(projectRoot);
  const migrationName = "20260902150000_add_named_feedback_plan_drafts";
  if (!names.includes(migrationName)) throw new Error("找不到 1.2.10 命名计划迁移");
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name < migrationName));
  await seedSynthetic129FeedbackDatabase(databasePath);
  const before = await inspect(databasePath, FEEDBACK_129_PRESERVED_COLUMNS);
  assertColumnsAvailable(before, FEEDBACK_129_PRESERVED_COLUMNS, "固定 1.2.9 反馈库");
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name >= migrationName));
  const after = await inspect(databasePath, FEEDBACK_129_PRESERVED_COLUMNS);
  assertColumnsAvailable(after, FEEDBACK_129_PRESERVED_COLUMNS, "升级后固定 1.2.9 反馈库");
  assertPreserved(before, after, "固定 1.2.9 反馈库");
  await assertNewSchema(databasePath);
  await assertNamedFeedbackPlanUpgradeSemantics(databasePath);
}

async function verifySynthetic1210FeedbackUpgrade(projectRoot: string, temporaryDirectory: string) {
  const databasePath = path.join(temporaryDirectory, "synthetic-1.2.10-feedback.db");
  const names = await migrationNames(projectRoot);
  const currentMigration = "20260903120000_add_academic_scope_recycle_bin";
  if (!names.includes(currentMigration)) throw new Error("找不到 1.3.0-beta.1 回收站迁移");
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name < currentMigration));
  await seedSynthetic129FeedbackDatabase(databasePath);
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.execute(`UPDATE FeedbackPlan SET displayName = '固定 1.2.10 计划' WHERE id = 'plan-129'`);
    await client.execute(`UPDATE FeedbackPlanBatch SET displayName = '固定 1.2.10 批次' WHERE id = 'batch-129'`);
  } finally {
    client.close();
  }
  const before = await inspect(databasePath, FEEDBACK_1210_PRESERVED_COLUMNS);
  assertColumnsAvailable(before, FEEDBACK_1210_PRESERVED_COLUMNS, "固定 1.2.10 反馈库");
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name >= currentMigration));
  const after = await inspect(databasePath, FEEDBACK_1210_PRESERVED_COLUMNS);
  assertColumnsAvailable(after, FEEDBACK_1210_PRESERVED_COLUMNS, "升级后固定 1.2.10 反馈库");
  assertPreserved(before, after, "固定 1.2.10 反馈库");
  await assertNewSchema(databasePath);
}

async function seedSyntheticBeta3FeedbackDatabase(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.executeMultiple(`
      INSERT INTO "Semester" ("id", "name", "startDate", "endDate")
      VALUES ('semester-beta3', '固定 beta.3 学期', '2026-07-01', '2026-12-31');
      INSERT INTO "Class" ("id", "semesterId", "code", "name")
      VALUES
        ('class-beta3', 'semester-beta3', 'BETA3-01', '固定 beta.3 一班'),
        ('class-beta3-2', 'semester-beta3', 'BETA3-02', '固定 beta.3 二班');
      INSERT INTO "ClassSession" ("id", "code", "semesterId", "semesterNumber", "date", "classId")
      VALUES ('session-beta3', '2026090401', 'semester-beta3', 1, '2026-09-04', 'class-beta3');

      INSERT INTO "FeedbackPlanBatch" (
        "id", "requestKey", "semesterId", "type", "outputRequirement",
        "generationApproach", "status", "updatedAt"
      ) VALUES
        ('batch-beta3-clean', 'request-beta3-clean', 'semester-beta3', 'event_micro', '干净批次', 'restricted', 'ready', '2026-09-04T00:00:00.000Z'),
        ('batch-beta3-mixed', 'request-beta3-mixed', 'semester-beta3', 'event_micro', '有痕迹批次', 'free', 'ready', '2026-09-04T00:00:00.000Z'),
        ('batch-beta3-export', 'request-beta3-export', 'semester-beta3', 'event_micro', '已有导出批次', 'restricted', 'ready', '2026-09-04T00:00:00.000Z');

      INSERT INTO "FeedbackPlan" (
        "id", "type", "outputRequirement", "status", "semesterId", "classId",
        "inputFingerprint", "generationApproach", "updatedAt", "batchId", "batchOrder"
      ) VALUES
        ('plan-beta3-clean', 'event_micro', '干净独立计划', 'ready', 'semester-beta3', 'class-beta3', 'fp-clean', 'legacy', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-batch-clean-1', 'event_micro', '干净批次计划一', 'ready', 'semester-beta3', 'class-beta3', 'fp-batch-clean-1', 'restricted', '2026-09-04T00:00:00.000Z', 'batch-beta3-clean', 1),
        ('plan-beta3-batch-clean-2', 'event_micro', '干净批次计划二', 'ready', 'semester-beta3', 'class-beta3-2', 'fp-batch-clean-2', 'restricted', '2026-09-04T00:00:00.000Z', 'batch-beta3-clean', 2),
        ('plan-beta3-mixed-clean', 'event_micro', '混合批次干净计划', 'ready', 'semester-beta3', 'class-beta3', 'fp-mixed-clean', 'free', '2026-09-04T00:00:00.000Z', 'batch-beta3-mixed', 1),
        ('plan-beta3-mixed-traced', 'event_micro', '混合批次有痕迹计划', 'ready', 'semester-beta3', 'class-beta3-2', 'fp-mixed-traced', 'free', '2026-09-04T00:00:00.000Z', 'batch-beta3-mixed', 2),
        ('plan-beta3-export-child', 'event_micro', '导出批次干净计划', 'ready', 'semester-beta3', 'class-beta3', 'fp-export-child', 'restricted', '2026-09-04T00:00:00.000Z', 'batch-beta3-export', 1),
        ('plan-beta3-generation', 'event_micro', '已有生成记录', 'ready', 'semester-beta3', 'class-beta3', 'fp-generation', 'restricted', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-text', 'event_micro', '已有正文', 'ready', 'semester-beta3', 'class-beta3', 'fp-text', 'free', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-approved', 'event_micro', '已有批准', 'ready', 'semester-beta3', 'class-beta3', 'fp-approved', 'legacy', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-export', 'event_micro', '已有导出', 'ready', 'semester-beta3', 'class-beta3', 'fp-export', 'legacy', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-started', 'event_micro', '已有启动时间', 'ready', 'semester-beta3', 'class-beta3', 'fp-started', 'restricted', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-empty-snapshot', 'event_micro', '空执行快照', 'ready', 'semester-beta3', 'class-beta3', 'fp-empty-snapshot', 'restricted', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-malformed', 'event_micro', '畸形执行快照', 'ready', 'semester-beta3', 'class-beta3', 'fp-malformed', 'restricted', '2026-09-04T00:00:00.000Z', NULL, NULL),
        ('plan-beta3-empty', 'event_micro', '零条目计划', 'ready', 'semester-beta3', 'class-beta3', 'fp-empty', 'restricted', '2026-09-04T00:00:00.000Z', NULL, NULL);

      UPDATE "FeedbackPlan" SET "generationStartedAt" = '2026-09-04T00:01:00.000Z'
      WHERE "id" = 'plan-beta3-started';

      INSERT INTO "FeedbackPlanItem" (
        "id", "planId", "status", "evidenceSnapshot", "updatedAt"
      ) VALUES
        ('item-beta3-clean', 'plan-beta3-clean', 'evidence_ready', '{"fact":"clean"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-batch-clean-1', 'plan-beta3-batch-clean-1', 'evidence_ready', '{"fact":"batch-1"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-batch-clean-2', 'plan-beta3-batch-clean-2', 'evidence_ready', '{"fact":"batch-2"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-mixed-clean', 'plan-beta3-mixed-clean', 'evidence_ready', '{"fact":"mixed-clean"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-mixed-traced', 'plan-beta3-mixed-traced', 'evidence_ready', '{"fact":"mixed-traced"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-export-child', 'plan-beta3-export-child', 'evidence_ready', '{"fact":"export-child"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-generation', 'plan-beta3-generation', 'evidence_ready', '{"fact":"generation"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-text', 'plan-beta3-text', 'evidence_ready', '{"fact":"text"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-approved', 'plan-beta3-approved', 'evidence_ready', '{"fact":"approved"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-export', 'plan-beta3-export', 'evidence_ready', '{"fact":"export"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-started', 'plan-beta3-started', 'evidence_ready', '{"fact":"started"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-empty-snapshot', 'plan-beta3-empty-snapshot', 'evidence_ready', '{"fact":"empty-snapshot"}', '2026-09-04T00:00:00.000Z'),
        ('item-beta3-malformed', 'plan-beta3-malformed', 'evidence_ready', '{"fact":"malformed"}', '2026-09-04T00:00:00.000Z');

      UPDATE "FeedbackPlanItem"
      SET "generationExecutionSnapshot" = '{"version":1,"attempts":[]}'
      WHERE "id" = 'item-beta3-mixed-traced';
      UPDATE "FeedbackPlanItem"
      SET "finalText" = '必须保留的历史正文', "finalTextHash" = 'fixed-text-hash'
      WHERE "id" = 'item-beta3-text';
      UPDATE "FeedbackPlanItem"
      SET "approvedAt" = '2026-09-04T00:02:00.000Z'
      WHERE "id" = 'item-beta3-approved';
      UPDATE "FeedbackPlanItem"
      SET "generationExecutionSnapshot" = ''
      WHERE "id" = 'item-beta3-empty-snapshot';
      UPDATE "FeedbackPlanItem"
      SET "generationExecutionSnapshot" = '{"version":'
      WHERE "id" = 'item-beta3-malformed';

      INSERT INTO "GenerationRecord" (
        "id", "taskType", "stage", "sourceFingerprint", "promptVersion", "modelName",
        "feedbackPlanItemId", "updatedAt"
      ) VALUES (
        'generation-beta3', 'feedback', 'plan-restricted', 'fixed-generation-fingerprint',
        'feedback-plan-v3-restricted', 'fixed-model', 'item-beta3-generation', '2026-09-04T00:03:00.000Z'
      );
      INSERT INTO "FeedbackExportRun" (
        "id", "planId", "mode", "itemManifest", "manifestHash"
      ) VALUES (
        'export-beta3', 'plan-beta3-export', 'approved_only', '[{"itemId":"item-beta3-export"}]', 'fixed-export-hash'
      );
      INSERT INTO "FeedbackPlanBatchExportRun" (
        "id", "batchId", "mode", "itemManifest", "manifestHash", "workbookSha256"
      ) VALUES (
        'batch-export-beta3', 'batch-beta3-export', 'approved_only',
        '[{"itemId":"item-beta3-export-child"}]', 'fixed-batch-export-hash', 'fixed-workbook-hash'
      );
      INSERT INTO "FeedbackIntakeRun" (
        "id", "sessionCode", "sourceFingerprint", "sourceManifest", "status",
        "appliedSummary", "issues", "planId", "updatedAt"
      ) VALUES (
        'intake-beta3', '2026090401', 'fixed-beta3-intake-fingerprint',
        '[{"name":"fixed.xlsx"}]', 'applied', '{"applied":true}', '[]',
        'plan-beta3-text', '2026-09-04T00:04:00.000Z'
      );
    `);
  } finally {
    client.close();
  }
}

async function beta3PreservedColumns(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const tables = [
      "FeedbackPlan",
      "FeedbackPlanItem",
      "FeedbackPlanBatch",
      "GenerationRecord",
      "FeedbackExportRun",
      "FeedbackPlanBatchExportRun",
      "FeedbackIntakeRun",
    ];
    const result: Record<string, string[]> = {};
    for (const table of tables) {
      const info = await client.execute(`PRAGMA table_info(${quoteIdentifier(table)})`);
      result[table] = info.rows
        .map((row) => String(row.name))
        .filter((column) => !((table === "FeedbackPlan" || table === "FeedbackPlanBatch") && column === "status"));
    }
    return result;
  } finally {
    client.close();
  }
}

async function verifySyntheticBeta3FeedbackUpgrade(projectRoot: string, temporaryDirectory: string) {
  const databasePath = path.join(temporaryDirectory, "synthetic-1.3.0-beta.3-feedback.db");
  const names = await migrationNames(projectRoot);
  const currentMigration = "20260905100000_retire_legacy_feedback_generation";
  if (!names.includes(currentMigration)) throw new Error("找不到 1.3.0-beta.4 旧生成退役迁移");
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name < currentMigration));
  await seedSyntheticBeta3FeedbackDatabase(databasePath);
  const preservedColumns = await beta3PreservedColumns(databasePath);
  const before = await inspect(databasePath, preservedColumns);
  await applyMigrationFiles(projectRoot, databasePath, names.filter((name) => name >= currentMigration));
  const after = await inspect(databasePath, preservedColumns);
  assertPreserved(before, after, "固定 1.3.0-beta.3 反馈库（状态列除外）");

  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    const plans = await client.execute(`SELECT id, status FROM FeedbackPlan WHERE id LIKE 'plan-beta3-%'`);
    const planStatuses = new Map(plans.rows.map((row) => [String(row.id), String(row.status)]));
    const expectedDraftPlans = new Set([
      "plan-beta3-clean",
      "plan-beta3-batch-clean-1",
      "plan-beta3-batch-clean-2",
      "plan-beta3-mixed-clean",
      "plan-beta3-export-child",
    ]);
    for (const [id, status] of planStatuses) {
      const expected = expectedDraftPlans.has(id) ? "draft" : "ready";
      if (status !== expected) throw new Error(`固定 beta.3 计划 ${id} 状态应为 ${expected}，实际为 ${status}`);
    }
    const batches = await client.execute(`SELECT id, status FROM FeedbackPlanBatch WHERE id LIKE 'batch-beta3-%'`);
    const batchStatuses = new Map(batches.rows.map((row) => [String(row.id), String(row.status)]));
    if (batchStatuses.get("batch-beta3-clean") !== "draft") throw new Error("全体子计划无痕迹的 beta.3 批次未回到 draft");
    if (batchStatuses.get("batch-beta3-mixed") !== "ready") throw new Error("含生成痕迹子计划的 beta.3 批次被误改");
    if (batchStatuses.get("batch-beta3-export") !== "ready") throw new Error("含导出记录的 beta.3 批次被误改");
    const intakeRun = await client.execute(`SELECT planId FROM FeedbackIntakeRun WHERE id = 'intake-beta3'`);
    if (String(intakeRun.rows[0]?.planId) !== "plan-beta3-text") throw new Error("beta.3 IntakeRun 历史 planId 未原值保留");
  } finally {
    client.close();
  }
  await assertNewSchema(databasePath);
}

async function seedSyntheticAssessmentLegacyDatabase(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.executeMultiple(`
      INSERT INTO "Semester" ("id", "name", "startDate", "endDate")
        VALUES ('assessment-semester', '固定合成学期', '2026-01-01', '2026-06-30');
      INSERT INTO "Student" ("id", "studentId", "name", "gender", "updatedAt")
        VALUES ('assessment-student', 'synthetic-assessment', '固定合成学生', '未知', '2026-01-01');
      INSERT INTO "ClassSession" ("id", "code", "semesterId", "semesterNumber", "date")
        VALUES ('assessment-session', 'synthetic-assessment-session', 'assessment-semester', 1, '2026-01-01');
      INSERT INTO "Event" ("id", "studentId", "sessionId", "type", "description", "rawText")
        VALUES ('assessment-event', 'assessment-student', 'assessment-session', '课堂表现', '固定合成事件', '固定合成原文');
    `);
  } finally {
    client.close();
  }
}

async function seedSyntheticAssessmentDatabase(databasePath: string) {
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await client.executeMultiple(`
      INSERT INTO "ScoringRuleVersion" ("id", "version", "algorithmVersion", "configJson", "contentHash")
        VALUES ('assessment-rule', 'synthetic-v1', 'synthetic-v1', '{}', '${"a".repeat(64)}');
      INSERT INTO "EventAssessment" (
        "id", "studentId", "episodeKey", "eventId", "sourceHash", "sourceVersion", "dimension",
        "revision", "rulesId", "rubricVersion", "assessorKind", "status", "createdAt"
      ) VALUES (
        'assessment-record', 'assessment-student', 'event:assessment-event', 'assessment-event', '${"b".repeat(64)}',
        'synthetic-v1', 'initiative', 1, 'assessment-rule', 'synthetic-v1', 'simulation', 'pending', 1797292800000
      );
    `);
  } finally {
    client.close();
  }
}

async function verifyAssessmentDeploy(projectRoot: string, temporaryDirectory: string, databasePath: string, names: string[]) {
  const isolatedRoot = path.join(temporaryDirectory, "assessment-prisma");
  const migrationsPath = path.join(isolatedRoot, "migrations");
  await mkdir(migrationsPath, { recursive: true });
  await copyFile(path.join(projectRoot, "prisma", "migrations", "migration_lock.toml"), path.join(migrationsPath, "migration_lock.toml"));
  const configPath = path.join(isolatedRoot, "prisma.config.mjs");
  await writeFile(configPath, `export default ${JSON.stringify({
    schema: path.join(projectRoot, "prisma", "schema.prisma"),
    migrations: { path: migrationsPath },
    datasource: { url: sqliteFileUrl(databasePath) },
  })};\n`);
  const addMigrations = async (selected: string[]) => {
    for (const name of selected) {
      await cp(path.join(projectRoot, "prisma", "migrations", name), path.join(migrationsPath, name), { recursive: true });
    }
  };
  const deploy = () => {
    const result = spawnSync(process.execPath, [path.join(projectRoot, "node_modules", "prisma", "build", "index.js"), "migrate", "deploy", "--config", configPath], {
      cwd: projectRoot,
      env: { ...process.env, DATABASE_URL: sqliteFileUrl(databasePath) },
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`隔离 Prisma 升级失败：${result.stderr}\n${result.stdout}`);
  };
  const empty = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    await empty.execute("PRAGMA user_version = 0");
  } finally {
    empty.close();
  }
  await addMigrations(names.filter((name) => name < ASSESSMENT_MIGRATION));
  deploy();
  await seedSyntheticAssessmentLegacyDatabase(databasePath);
  const legacyColumns = {
    Semester: ["id", "name", "startDate", "endDate"],
    Student: ["id", "studentId", "name", "gender"],
    ClassSession: ["id", "code", "semesterId", "semesterNumber", "date"],
    Event: ["id", "studentId", "sessionId", "type", "description", "rawText"],
  };
  const legacy = await inspect(databasePath, legacyColumns);
  assertColumnsAvailable(legacy, legacyColumns, "评分迁移前合成旧库");
  for (const table of Object.keys(legacyColumns)) {
    if (legacy.rowCounts[table] !== 1) throw new Error(`评分迁移前合成旧库 ${table} 行数异常`);
  }
  await addMigrations([ASSESSMENT_MIGRATION]);
  deploy();
  const upgraded = await inspect(databasePath, legacyColumns);
  assertColumnsAvailable(upgraded, legacyColumns, "评分迁移后合成旧库");
  assertPreserved(legacy, upgraded, "评分迁移前合成旧库");
  return { addMigrations, deploy };
}

async function verifyAssessmentUpgrade(projectRoot: string, temporaryDirectory: string) {
  const databasePath = path.join(temporaryDirectory, "assessment-upgrade.db");
  const names = await migrationNames(projectRoot);
  if (!names.includes(ASSESSMENT_MIGRATION)) throw new Error("找不到评分版本迁移");
  const { addMigrations, deploy } = await verifyAssessmentDeploy(projectRoot, temporaryDirectory, databasePath, names);
  const expectedSchema = await assessmentSchema(databasePath);
  await seedSyntheticAssessmentDatabase(databasePath);
  const columns: Record<string, string[]> = {};
  const client = createClient({ url: sqliteFileUrl(databasePath) });
  try {
    for (const table of ASSESSMENT_TABLES) {
      const info = await client.execute(`PRAGMA table_info(${quoteIdentifier(table)})`);
      columns[table] = info.rows.map((row) => String(row.name));
      if (await tableRowCount(client, table) === 0) throw new Error(`合成评分库 ${table} 缺少样本`);
    }
  } finally {
    client.close();
  }
  const before = await inspect(databasePath, columns);
  const laterMigrations = names.filter((name) => name > ASSESSMENT_MIGRATION);
  if (laterMigrations.length) {
    await addMigrations(laterMigrations);
    deploy();
  }
  const after = await inspect(databasePath, columns);
  assertPreserved(before, after, "评分版本后续升级");
  assertColumnsAvailable(after, columns, "评分版本后续升级");
  // SQLite inserts ADD COLUMN fields immediately before the original table constraints.
  if (laterMigrations.includes("20261216020000_rc_evaluation_production")) {
    const table = "table:EventAssessment";
    const anchor = '"invalidated" BOOLEAN NOT NULL DEFAULT false,';
    expectedSchema.set(table, expectedSchema.get(table)!.replace(anchor,
      anchor + ' "productionJson" TEXT, "effectiveReason" TEXT,'));
    expectedSchema.set("trigger:assessment_production_immutable", normalizeSchemaSql(
      `CREATE TRIGGER assessment_production_immutable BEFORE UPDATE OF productionJson ON EventAssessment
       BEGIN SELECT RAISE(ABORT,'immutable production provenance'); END;`));
    expectedSchema.set("trigger:assessment_effective_reason_immutable", normalizeSchemaSql(
      `CREATE TRIGGER assessment_effective_reason_immutable BEFORE UPDATE OF effectiveReason ON EventAssessment
       WHEN OLD.status!='pending' OR NEW.status!='effective'
       BEGIN SELECT RAISE(ABORT,'immutable effective reason'); END;`));
  }
  assertAssessmentSchema(expectedSchema, await assessmentSchema(databasePath), "评分版本后续升级");

  const archiveDir = path.join(temporaryDirectory, "assessment-archives");
  const mediaRoot = path.join(temporaryDirectory, "assessment-media");
  const backup = await createDatabaseBackup({ databasePath, archiveDir, mediaRoot, prefix: "assessment" });
  await verifyDatabaseBackup(backup.backupPath);
  const restoredPath = path.join(temporaryDirectory, "assessment-restored.db");
  // The restore service creates a pre-restore backup, so initialize its isolated target first.
  await copyFile(backup.backupPath, restoredPath);
  const target = createClient({ url: sqliteFileUrl(restoredPath) });
  try {
    // Reproduce a Prisma rebuild losing the custom partial index on the disposable restore target.
    await target.execute("DROP INDEX assessment_effective");
  } finally {
    target.close();
  }
  const damaged = await assessmentSchema(restoredPath);
  let detected = false;
  try {
    assertAssessmentSchema(expectedSchema, damaged, "模拟后续迁移");
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("index:assessment_effective")) throw error;
    detected = true;
  }
  if (!detected) throw new Error("未发现评分有效版本唯一索引丢失");
  await restoreDatabaseBackup({ backupPath: backup.backupPath, databasePath: restoredPath, archiveDir, mediaRoot });
  assertPreserved(before, await inspect(restoredPath, columns), "评分版本备份恢复");
  assertAssessmentSchema(expectedSchema, await assessmentSchema(restoredPath), "评分版本备份恢复");
}

async function verifyUpgrade(temporaryDirectory: string) {
  const projectRoot = process.cwd();
  // Automated checks never open the teaching database, even to make a copy.
  await verifySyntheticUpgrade(projectRoot, temporaryDirectory);
  await verifySynthetic129FeedbackUpgrade(projectRoot, temporaryDirectory);
  await verifySynthetic1210FeedbackUpgrade(projectRoot, temporaryDirectory);
  await verifySyntheticBeta3FeedbackUpgrade(projectRoot, temporaryDirectory);
  await verifyAssessmentUpgrade(projectRoot, temporaryDirectory);
  console.log("数据库升级验证通过：全新迁移链、固定合成旧库和固定 1.2.9/1.2.10/beta.3 反馈库、评分版本升级及备份恢复通过完整性检查；未读取真实教学数据库。");
}

function checkedWorkerDirectory(value: string) {
  const resolved = path.resolve(value);
  const temporaryRoot = path.resolve(os.tmpdir());
  const relative = path.relative(temporaryRoot, resolved);
  if (
    !path.basename(resolved).startsWith(TEMPORARY_DIRECTORY_PREFIX)
    || relative.startsWith("..")
    || path.isAbsolute(relative)
  ) {
    throw new Error(`Windows 数据库验证临时目录无效：${resolved}`);
  }
  return resolved;
}

async function main() {
  const workerDirectory = process.env[WINDOWS_WORKER_TEMP_ENV]?.trim();
  if (process.platform === "win32" && !workerDirectory) {
    const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
    try {
      const worker = spawnSync(process.execPath, [
        "--import",
        "tsx",
        fileURLToPath(import.meta.url),
      ], {
        cwd: process.cwd(),
        env: { ...process.env, [WINDOWS_WORKER_TEMP_ENV]: temporaryDirectory },
        stdio: "inherit",
      });
      if (worker.error) throw worker.error;
      if (worker.status !== 0) process.exitCode = worker.status ?? 1;
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
    return;
  }

  const temporaryDirectory = workerDirectory
    ? checkedWorkerDirectory(workerDirectory)
    : await mkdtemp(path.join(os.tmpdir(), TEMPORARY_DIRECTORY_PREFIX));
  try {
    await verifyUpgrade(temporaryDirectory);
  } finally {
    if (!workerDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : "数据库副本升级验证失败");
  process.exitCode = 1;
});
