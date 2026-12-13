import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  QuestionAssetKindSchema,
  type QuestionAssetDto,
  type QuestionAssetKind,
  type RegionRect,
} from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import { studentMediaRoot } from "@/services/student-media-storage";

const ASSET_SUBDIR = "question-assets";
const MAX_ASSET_BYTES = 100 * 1024 * 1024;
const MAX_INPUT_PIXELS = 100_000_000;

const MIME_EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "application/json": "json",
  "text/plain": "txt",
};

const PROBEABLE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/svg+xml",
]);

export class QuestionAssetNotFoundError extends Error {
  readonly assetId: string;

  constructor(assetId: string) {
    super(`QuestionAsset not found: ${assetId}`);
    this.name = "QuestionAssetNotFoundError";
    this.assetId = assetId;
  }
}

export class QuestionAssetFileMissingError extends Error {
  readonly assetId: string;
  readonly filename: string;

  constructor(assetId: string, filename: string) {
    super(`QuestionAsset file missing for ${assetId}: ${filename}`);
    this.name = "QuestionAssetFileMissingError";
    this.assetId = assetId;
    this.filename = filename;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function extensionForMime(mimeType: string): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = MIME_EXTENSIONS[normalized];
  if (!ext) {
    throw new Error(`Unsupported question asset mimeType: ${mimeType}`);
  }
  return ext;
}

function resolveSafeAssetPath(relativeLocator: string): string {
  const prefix = `${ASSET_SUBDIR}/`;
  if (!relativeLocator.startsWith(prefix) || relativeLocator.includes("..") || path.posix.isAbsolute(relativeLocator)) {
    throw new Error("Invalid question asset locator");
  }
  const root = studentMediaRoot();
  const destination = path.resolve(root, ...relativeLocator.split("/"));
  const rel = path.relative(root, destination);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Question asset path escapes media root");
  }
  return destination;
}

async function writeFileAtomic(destination: string, bytes: Uint8Array, expectedSha256: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  try {
    const existing = await fs.readFile(destination);
    if (sha256Hex(existing) === expectedSha256) {
      return;
    }
    throw new Error("Question asset hash collision on disk");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  const tempPath = `${destination}.tmp-${randomUUID()}`;
  const handle = await fs.open(tempPath, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tempPath, destination);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

async function probeImageDimensions(
  buffer: Buffer,
  mimeType: string,
): Promise<{ width?: number; height?: number }> {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!PROBEABLE_IMAGE_MIMES.has(normalized)) {
    return {};
  }
  try {
    const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    return {
      width: meta.width && meta.width > 0 ? meta.width : undefined,
      height: meta.height && meta.height > 0 ? meta.height : undefined,
    };
  } catch {
    return {};
  }
}

export function toQuestionAssetDto(record: {
  id: string;
  assetKind: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  sha256: string;
  createdAt: Date;
}): QuestionAssetDto {
  return {
    id: record.id,
    assetKind: QuestionAssetKindSchema.parse(record.assetKind),
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    width: record.width,
    height: record.height,
    sha256: record.sha256,
    createdAt: record.createdAt.toISOString(),
  };
}

export async function storeQuestionAsset(
  buffer: Buffer,
  assetKind: QuestionAssetKind,
  mimeType: string,
  meta?: { width?: number; height?: number },
): Promise<QuestionAssetDto> {
  const validKind = QuestionAssetKindSchema.parse(assetKind);
  if (buffer.byteLength < 1 || buffer.byteLength > MAX_ASSET_BYTES) {
    throw new Error("Question asset size out of bounds");
  }

  const ext = extensionForMime(mimeType);
  const digest = sha256Hex(buffer);
  const relativeLocator = path.posix.join(ASSET_SUBDIR, digest.slice(0, 2), `${digest}.${ext}`);
  const destination = resolveSafeAssetPath(relativeLocator);

  const existing = await prisma.questionAsset.findUnique({ where: { sha256: digest } });
  if (existing) {
    const existingPath = resolveSafeAssetPath(existing.relativeLocator);
    await writeFileAtomic(existingPath, buffer, digest);
    return toQuestionAssetDto(existing);
  }

  const probed = await probeImageDimensions(buffer, mimeType);
  const width = meta?.width ?? probed.width ?? null;
  const height = meta?.height ?? probed.height ?? null;

  await writeFileAtomic(destination, buffer, digest);

  const stored = await prisma.questionAsset.upsert({
    where: { sha256: digest },
    create: {
      assetKind: validKind,
      mimeType,
      sizeBytes: buffer.byteLength,
      width,
      height,
      sha256: digest,
      relativeLocator,
    },
    update: {},
  });

  return toQuestionAssetDto(stored);
}

export async function readQuestionAsset(
  assetId: string,
): Promise<{ asset: QuestionAssetDto; buffer: Buffer }> {
  const record = await prisma.questionAsset.findUnique({ where: { id: assetId } });
  if (!record) {
    throw new QuestionAssetNotFoundError(assetId);
  }

  const filePath = resolveSafeAssetPath(record.relativeLocator);
  try {
    const buffer = await fs.readFile(filePath);
    return { asset: toQuestionAssetDto(record), buffer };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new QuestionAssetFileMissingError(assetId, path.basename(record.relativeLocator));
    }
    throw error;
  }
}

export async function cropRegion(
  assetId: string,
  rect: RegionRect,
  assetKind: QuestionAssetKind = "question_crop",
): Promise<QuestionAssetDto> {
  const { buffer } = await readQuestionAsset(assetId);
  const image = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS });
  const metadata = await image.metadata();
  const imgWidth = metadata.width ?? 0;
  const imgHeight = metadata.height ?? 0;
  if (imgWidth < 1 || imgHeight < 1) {
    throw new Error(`Cannot crop asset without dimensions: ${assetId}`);
  }

  if (rect.x < 0 || rect.y < 0 || Math.round(rect.x) + Math.round(rect.w) > imgWidth ||
    Math.round(rect.y) + Math.round(rect.h) > imgHeight) throw new Error("裁剪区域超出原图");
  const left = Math.max(0, Math.min(imgWidth - 1, Math.round(rect.x)));
  const top = Math.max(0, Math.min(imgHeight - 1, Math.round(rect.y)));
  const width = Math.max(1, Math.min(imgWidth - left, Math.round(rect.w)));
  const height = Math.max(1, Math.min(imgHeight - top, Math.round(rect.h)));

  const cropped = await image
    .extract({ left, top, width, height })
    .png()
    .toBuffer();

  return storeQuestionAsset(cropped, assetKind, "image/png", { width, height });
}

export async function stitchVertical(
  assetIds: string[],
  kind: QuestionAssetKind = "question_crop",
): Promise<QuestionAssetDto> {
  if (assetIds.length === 0) {
    throw new Error("stitchVertical requires at least one assetId");
  }

  const layers: { buffer: Buffer; width: number; height: number }[] = [];
  for (const id of assetIds) {
    const { buffer } = await readQuestionAsset(id);
    const pngBuf = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).png().toBuffer();
    const meta = await sharp(pngBuf, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if (!meta.width || !meta.height) {
      throw new Error(`Image asset has invalid dimensions: ${id}`);
    }
    layers.push({ buffer: pngBuf, width: meta.width, height: meta.height });
  }

  const totalWidth = Math.max(...layers.map((item) => item.width));
  const totalHeight = layers.reduce((sum, item) => sum + item.height, 0);

  let offsetY = 0;
  const composites = layers.map((item) => {
    const entry = { input: item.buffer, left: 0, top: offsetY };
    offsetY += item.height;
    return entry;
  });

  const stitched = await sharp({
    create: {
      width: totalWidth,
      height: totalHeight,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();

  return storeQuestionAsset(stitched, kind, "image/png", {
    width: totalWidth,
    height: totalHeight,
  });
}
