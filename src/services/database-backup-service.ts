import { createClient } from "@libsql/client";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStudentTrackArchiveRoot } from "@/lib/runtime-paths";
import { sqliteFileUrl } from "@/lib/sqlite-file-url";
import { studentMediaRoot } from "@/services/student-media-storage";

const REQUIRED_TABLES = [
  "Class",
  "Student",
  "Semester",
  "ClassSession",
  "SessionMetric",
  "Attendance",
  "_prisma_migrations",
] as const;

const COUNTED_TABLES = ["Student", "Semester", "ClassSession", "SessionMetric", "Attendance"] as const;

export interface DatabaseVerification {
  integrity: "ok";
  tables: string[];
  rowCounts: Record<string, number>;
}

export interface DatabaseBackupManifest {
  formatVersion: 1;
  createdAt: string;
  databaseFile: string;
  sizeBytes: number;
  sha256: string;
  verification: DatabaseVerification;
  media?: {
    directory: string;
    files: Array<{ path: string; sizeBytes: number; sha256: string }>;
  };
}

export interface DatabaseBackupResult {
  backupPath: string;
  manifestPath: string;
  manifest: DatabaseBackupManifest;
}

function databaseUrlForPath(databasePath: string) {
  return sqliteFileUrl(databasePath);
}

function escapeSqlString(value: string) {
  return value.replaceAll("'", "''");
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function sha256(filePath: string) {
  return createHash("sha256").update(await readFile(/* turbopackIgnore: true */ filePath)).digest("hex");
}

async function fileExists(path: string) {
  try { await stat(/* turbopackIgnore: true */ path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function mediaFiles(root: string, current = root): Promise<string[]> {
  if (!(await fileExists(root))) return [];
  const entries = await readdir(/* turbopackIgnore: true */ current, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const target = join(current, entry.name);
    if (entry.isDirectory()) files.push(...await mediaFiles(root, target));
    else if (entry.isFile()) files.push(target);
  }
  return files.sort();
}

async function copyMediaSnapshot(sourceRoot: string, destinationRoot: string) {
  await rm(/* turbopackIgnore: true */ destinationRoot, { recursive: true, force: true });
  const files = await mediaFiles(sourceRoot);
  const manifest: Array<{ path: string; sizeBytes: number; sha256: string }> = [];
  for (const source of files) {
    const relativePath = relative(sourceRoot, source).split("\\").join("/");
    const destination = resolve(/* turbopackIgnore: true */ destinationRoot, ...relativePath.split("/"));
    await mkdir(/* turbopackIgnore: true */ dirname(destination), { recursive: true });
    await copyFile(/* turbopackIgnore: true */ source, destination);
    const info = await stat(/* turbopackIgnore: true */ destination);
    manifest.push({ path: relativePath, sizeBytes: info.size, sha256: await sha256(destination) });
  }
  return manifest;
}

async function verifyMediaSnapshot(root: string, expected: NonNullable<DatabaseBackupManifest["media"]>["files"]) {
  const actualFiles = await mediaFiles(root);
  const actualPaths = actualFiles.map((file) => relative(root, file).split("\\").join("/")).sort();
  const expectedPaths = expected.map((file) => file.path).sort();
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) throw new Error("媒体备份文件清单不匹配");
  for (const item of expected) {
    if (!item.path || item.path.includes("..") || isAbsolute(item.path)) throw new Error("媒体备份路径无效");
    const target = resolve(/* turbopackIgnore: true */ root, ...item.path.split("/"));
    const info = await stat(/* turbopackIgnore: true */ target);
    if (info.size !== item.sizeBytes || await sha256(target) !== item.sha256) {
      throw new Error(`媒体备份校验失败: ${item.path}`);
    }
  }
}

export function resolveDatabasePath(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl?.startsWith("file:")) {
    throw new Error("当前备份工具仅支持本地 SQLite file: DATABASE_URL");
  }
  if (databaseUrl.startsWith("file://")) return fileURLToPath(new URL(databaseUrl));
  const value = databaseUrl.slice("file:".length);
  return resolve(/* turbopackIgnore: true */ process.cwd(), value);
}

/**
 * Opens a SQLite database independently and verifies file integrity, required
 * schema tables, and a small set of row counts without modifying the database.
 */
export async function verifyDatabaseFile(databasePath: string): Promise<DatabaseVerification> {
  const absolutePath = resolve(/* turbopackIgnore: true */ databasePath);
  const client = createClient({ url: databaseUrlForPath(absolutePath) });
  try {
    const integrityResult = await client.execute("PRAGMA integrity_check");
    const integrityValues = integrityResult.rows.map((row) => String(row.integrity_check));
    if (integrityValues.length !== 1 || integrityValues[0] !== "ok") {
      throw new Error(`SQLite 完整性检查失败: ${integrityValues.join("; ") || "无结果"}`);
    }

    const tableResult = await client.execute("SELECT name FROM sqlite_master WHERE type = 'table'");
    const tables = tableResult.rows.map((row) => String(row.name)).sort();
    const missingTables = REQUIRED_TABLES.filter((table) => !tables.includes(table));
    if (missingTables.length > 0) {
      throw new Error(`备份缺少核心表: ${missingTables.join(", ")}`);
    }

    const rowCounts: Record<string, number> = {};
    for (const table of COUNTED_TABLES) {
      const result = await client.execute(`SELECT COUNT(*) AS count FROM "${table}"`);
      rowCounts[table] = Number(result.rows[0]?.count ?? 0);
    }

    return { integrity: "ok", tables, rowCounts };
  } finally {
    client.close();
  }
}

/**
 * Creates a consistent SQLite snapshot using VACUUM INTO, verifies it, and
 * writes a checksum manifest next to the database file.
 */
export async function createDatabaseBackup(options: {
  databasePath?: string;
  archiveDir?: string;
  prefix?: string;
  mediaRoot?: string;
} = {}): Promise<DatabaseBackupResult> {
  const databasePath = resolve(/* turbopackIgnore: true */ options.databasePath ?? resolveDatabasePath());
  const archiveDir = resolve(/* turbopackIgnore: true */ options.archiveDir ?? resolveStudentTrackArchiveRoot());
  const prefix = options.prefix ?? "student-track";
  await mkdir(/* turbopackIgnore: true */ archiveDir, { recursive: true });

  const backupPath = resolve(/* turbopackIgnore: true */ archiveDir, `${prefix}_${timestamp()}.db`);
  const manifestPath = `${backupPath}.json`;
  const mediaRoot = resolve(/* turbopackIgnore: true */ options.mediaRoot ?? studentMediaRoot());
  const mediaPath = `${backupPath}.media`;
  const client = createClient({ url: databaseUrlForPath(databasePath) });
  try {
    await client.execute(`VACUUM INTO '${escapeSqlString(backupPath)}'`);
  } finally {
    client.close();
  }

  const verification = await verifyDatabaseFile(backupPath);
  const mediaSnapshot = await copyMediaSnapshot(mediaRoot, mediaPath);
  const fileStat = await stat(/* turbopackIgnore: true */ backupPath);
  const manifest: DatabaseBackupManifest = {
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    databaseFile: basename(backupPath),
    sizeBytes: fileStat.size,
    sha256: await sha256(backupPath),
    verification,
    ...(mediaSnapshot.length ? { media: { directory: basename(mediaPath), files: mediaSnapshot } } : {}),
  };
  if (!mediaSnapshot.length) await rm(/* turbopackIgnore: true */ mediaPath, { recursive: true, force: true });
  await writeFile(/* turbopackIgnore: true */ manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { backupPath, manifestPath, manifest };
}

/**
 * Verifies a backup and its checksum manifest. This is also the non-destructive
 * restore drill used in routine maintenance.
 */
export async function verifyDatabaseBackup(backupPath: string): Promise<DatabaseBackupManifest> {
  const absolutePath = resolve(/* turbopackIgnore: true */ backupPath);
  const manifestPath = `${absolutePath}.json`;
  let manifest: DatabaseBackupManifest;
  try {
    manifest = JSON.parse(await readFile(/* turbopackIgnore: true */ manifestPath, "utf8")) as DatabaseBackupManifest;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    const verification = await verifyDatabaseFile(absolutePath);
    const fileStat = await stat(/* turbopackIgnore: true */ absolutePath);
    manifest = {
      formatVersion: 1,
      createdAt: fileStat.mtime.toISOString(),
      databaseFile: basename(absolutePath),
      sizeBytes: fileStat.size,
      sha256: await sha256(absolutePath),
      verification,
    };
    await writeFile(/* turbopackIgnore: true */ manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    return manifest;
  }
  if (manifest.formatVersion !== 1 || manifest.databaseFile !== basename(absolutePath)) {
    throw new Error("备份清单格式或文件名不匹配");
  }
  const checksum = await sha256(absolutePath);
  if (checksum !== manifest.sha256) throw new Error("备份校验和不匹配，文件可能已损坏");
  if (manifest.media) {
    if (manifest.media.directory !== basename(`${absolutePath}.media`)) throw new Error("媒体备份目录不匹配");
    await verifyMediaSnapshot(`${absolutePath}.media`, manifest.media.files);
  }

  const verification = await verifyDatabaseFile(absolutePath);
  return { ...manifest, verification };
}

/**
 * Restores a verified backup from the configured archives directory. The live
 * application must be stopped first. A pre-restore backup is created, and is
 * used to roll back automatically if post-restore verification fails.
 */
export async function restoreDatabaseBackup(options: {
  backupPath: string;
  databasePath?: string;
  archiveDir?: string;
  mediaRoot?: string;
}) {
  const databasePath = resolve(/* turbopackIgnore: true */ options.databasePath ?? resolveDatabasePath());
  const archiveDir = resolve(/* turbopackIgnore: true */ options.archiveDir ?? resolveStudentTrackArchiveRoot());
  const backupPath = resolve(/* turbopackIgnore: true */ options.backupPath);
  const mediaRoot = resolve(/* turbopackIgnore: true */ options.mediaRoot ?? studentMediaRoot());
  const relativeBackupPath = relative(archiveDir, backupPath);
  if (relativeBackupPath.startsWith("..") || isAbsolute(relativeBackupPath)) {
    throw new Error("只能恢复 archives 目录中的备份");
  }

  const restoredManifest = await verifyDatabaseBackup(backupPath);
  const preRestore = await createDatabaseBackup({
    databasePath,
    archiveDir,
    prefix: "pre-restore",
    mediaRoot,
  });
  const temporaryPath = resolve(/* turbopackIgnore: true */ dirname(databasePath), `.${basename(databasePath)}.restore-${Date.now()}`);
  const temporaryMediaPath = resolve(/* turbopackIgnore: true */ dirname(mediaRoot), `.${basename(mediaRoot)}.restore-${Date.now()}`);
  const previousMediaPath = resolve(/* turbopackIgnore: true */ dirname(mediaRoot), `.${basename(mediaRoot)}.pre-restore-${Date.now()}`);
  let movedPreviousMedia = false;

  try {
    await copyFile(/* turbopackIgnore: true */ backupPath, temporaryPath);
    if (process.platform === "win32") {
      // The native SQLite client can retain a delete lock briefly after close
      // on Windows, while replacing the file contents remains available.
      await copyFile(/* turbopackIgnore: true */ temporaryPath, databasePath);
      await rm(/* turbopackIgnore: true */ temporaryPath, { force: true });
    } else {
      await rename(/* turbopackIgnore: true */ temporaryPath, databasePath);
    }
    await rm(/* turbopackIgnore: true */ `${databasePath}-wal`, { force: true });
    await rm(/* turbopackIgnore: true */ `${databasePath}-shm`, { force: true });
    if (restoredManifest.media) {
      await copyMediaSnapshot(`${backupPath}.media`, temporaryMediaPath);
      await verifyMediaSnapshot(temporaryMediaPath, restoredManifest.media.files);
      await mkdir(/* turbopackIgnore: true */ dirname(mediaRoot), { recursive: true });
      if (await fileExists(mediaRoot)) {
        await rename(/* turbopackIgnore: true */ mediaRoot, previousMediaPath);
        movedPreviousMedia = true;
      }
      await rename(/* turbopackIgnore: true */ temporaryMediaPath, mediaRoot);
    }
    const verification = await verifyDatabaseFile(databasePath);
    if (restoredManifest.media) await verifyMediaSnapshot(mediaRoot, restoredManifest.media.files);
    if (movedPreviousMedia) await rm(/* turbopackIgnore: true */ previousMediaPath, { recursive: true, force: true });
    return { restoredManifest, preRestore, verification };
  } catch (error) {
    await rm(/* turbopackIgnore: true */ temporaryPath, { force: true });
    await rm(/* turbopackIgnore: true */ temporaryMediaPath, { recursive: true, force: true });
    if (movedPreviousMedia) {
      await rm(/* turbopackIgnore: true */ mediaRoot, { recursive: true, force: true });
      await rename(/* turbopackIgnore: true */ previousMediaPath, mediaRoot);
    }
    await copyFile(/* turbopackIgnore: true */ preRestore.backupPath, databasePath);
    await rm(/* turbopackIgnore: true */ `${databasePath}-wal`, { force: true });
    await rm(/* turbopackIgnore: true */ `${databasePath}-shm`, { force: true });
    await verifyDatabaseFile(databasePath);
    throw error;
  }
}
