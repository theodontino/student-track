import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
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
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":"pptx",
  "text/markdown":"md",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/x-ms-bmp": "bmp",
  "application/json": "json",
  "text/plain": "txt",
};

const execFileAsync = promisify(execFile);

export { isBmpMimeType } from "@/lib/question-bank/image-mime";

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

function parseDerivationMeta(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (/path|locator|dir|file/i.test(key)) continue;
      sanitized[key] = value;
    }
    return sanitized;
  } catch {
    return null;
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
  derivedFromAssetId?: string | null;
  derivationMetaJson?: string | null;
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
    derivedFromAssetId: record.derivedFromAssetId ?? null,
    derivationMeta: parseDerivationMeta(record.derivationMetaJson),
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

export type BmpDisplayDerivativeResult =
  | {
      status: "ready";
      sourceAssetId: string;
      sourceSha256: string;
      derivativeAsset: QuestionAssetDto;
      converter: string;
      created: boolean;
    }
  | {
      status: "missing";
      sourceAssetId: string;
      sourceSha256: string | null;
      reason: string;
    };

async function normalizePngBuffer(
  rawPng: Buffer,
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const canonical = await sharp(rawPng, { limitInputPixels: MAX_INPUT_PIXELS })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const meta = await sharp(canonical, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  if (!meta.width || !meta.height || meta.width < 1 || meta.height < 1) {
    throw new Error("Converted PNG lacks valid dimensions");
  }
  return { buffer: canonical, width: meta.width, height: meta.height };
}

async function convertBmpViaSips(inPath: string, outPath: string): Promise<Buffer> {
  await execFileAsync(
    "/usr/bin/sips",
    ["-s", "format", "png", inPath, "--out", outPath],
    { timeout: 15_000 },
  );
  return fs.readFile(outPath);
}

async function convertBmpViaPythonPil(inPath: string, outPath: string): Promise<Buffer> {
  const pyScript = [
    "import sys",
    "from PIL import Image",
    "with Image.open(sys.argv[1]) as im:",
    "    im.save(sys.argv[2], format='PNG')",
  ].join("\n");
  await execFileAsync("python3", ["-c", pyScript, inPath, outPath], { timeout: 15_000 });
  return fs.readFile(outPath);
}

async function convertBmpBufferToPng(
  bmpBuffer: Buffer,
): Promise<{ buffer: Buffer; width: number; height: number; converter: string }> {
  if (bmpBuffer.byteLength < 14 || bmpBuffer.subarray(0, 2).toString("ascii") !== "BM") {
    throw new Error("invalid_bmp_header");
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "st-bmp-conv-"));
  const inPath = path.join(tmpDir, "source.bmp");
  const outPath = path.join(tmpDir, "converted.png");
  try {
    await fs.writeFile(inPath, bmpBuffer, { mode: 0o600 });
    let lastError: unknown = null;

    if (process.platform === "darwin") {
      try {
        const sipsPng = await convertBmpViaSips(inPath, outPath);
        const normalized = await normalizePngBuffer(sipsPng);
        return { ...normalized, converter: "sips" };
      } catch (err) {
        lastError = err;
        await fs.rm(outPath, { force: true }).catch(() => undefined);
      }
    }

    try {
      const pilPng = await convertBmpViaPythonPil(inPath, outPath);
      const normalized = await normalizePngBuffer(pilPng);
      return { ...normalized, converter: "pillow" };
    } catch (err) {
      lastError = err;
    }

    const reason = lastError instanceof Error ? lastError.message : "bmp_conversion_failed";
    throw new Error(reason);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function findDisplayDerivativeForAsset(
  sourceAssetId: string,
): Promise<{ asset: QuestionAssetDto; buffer: Buffer } | null> {
  const derivative = await prisma.questionAsset.findFirst({
    where: { derivedFromAssetId: sourceAssetId, assetKind: "display_derivative" },
    orderBy: { createdAt: "desc" },
  });
  if (!derivative) return null;

  try {
    const { asset, buffer } = await readQuestionAsset(derivative.id);
    if (sha256Hex(buffer) !== asset.sha256) {
      return null;
    }
    return { asset, buffer };
  } catch (error) {
    if (error instanceof QuestionAssetNotFoundError || error instanceof QuestionAssetFileMissingError) {
      return null;
    }
    throw error;
  }
}

export async function ensureBmpDisplayDerivative(
  sourceAssetId: string,
): Promise<BmpDisplayDerivativeResult> {
  let sourceAsset: QuestionAssetDto;
  let sourceBuffer: Buffer;
  try {
    const loaded = await readQuestionAsset(sourceAssetId);
    sourceAsset = loaded.asset;
    sourceBuffer = loaded.buffer;
  } catch (error) {
    if (error instanceof QuestionAssetNotFoundError) {
      return { status: "missing", sourceAssetId, sourceSha256: null, reason: "source_asset_not_found" };
    }
    if (error instanceof QuestionAssetFileMissingError) {
      const rec = await prisma.questionAsset.findUnique({
        where: { id: sourceAssetId },
        select: { sha256: true },
      });
      return {
        status: "missing",
        sourceAssetId,
        sourceSha256: rec?.sha256 ?? null,
        reason: "source_file_missing",
      };
    }
    throw error;
  }

  if (sha256Hex(sourceBuffer) !== sourceAsset.sha256) {
    return {
      status: "missing",
      sourceAssetId,
      sourceSha256: sourceAsset.sha256,
      reason: "source_sha256_mismatch",
    };
  }

  const existingDeriv = await prisma.questionAsset.findFirst({
    where: { derivedFromAssetId: sourceAssetId, assetKind: "display_derivative" },
    orderBy: { createdAt: "desc" },
  });
  if (existingDeriv) {
    const meta = parseDerivationMeta(existingDeriv.derivationMetaJson);
    if (meta?.sourceSha256 === sourceAsset.sha256) {
      try {
        const loaded = await readQuestionAsset(existingDeriv.id);
        if (sha256Hex(loaded.buffer) === loaded.asset.sha256) {
          return {
            status: "ready",
            sourceAssetId,
            sourceSha256: sourceAsset.sha256,
            derivativeAsset: loaded.asset,
            converter: typeof meta.converter === "string" ? meta.converter : "cached",
            created: false,
          };
        }
      } catch (error) {
        if (!(error instanceof QuestionAssetNotFoundError || error instanceof QuestionAssetFileMissingError)) {
          throw error;
        }
      }
    }
  }

  let converted: { buffer: Buffer; width: number; height: number; converter: string };
  try {
    converted = await convertBmpBufferToPng(sourceBuffer);
  } catch (error) {
    return {
      status: "missing",
      sourceAssetId,
      sourceSha256: sourceAsset.sha256,
      reason: `bmp_conversion_failed: ${error instanceof Error ? error.message : "unknown"}`,
    };
  }

  const digest = sha256Hex(converted.buffer);
  const relativeLocator = path.posix.join(ASSET_SUBDIR, digest.slice(0, 2), `${digest}.png`);
  const destination = resolveSafeAssetPath(relativeLocator);
  const derivationMetaJson = JSON.stringify({
    converter: converted.converter,
    sourceSha256: sourceAsset.sha256,
    sourceMimeType: sourceAsset.mimeType,
    deterministic: true,
  });

  const existingBySha = await prisma.questionAsset.findUnique({ where: { sha256: digest } });
  if (existingBySha) {
    const existingPath = resolveSafeAssetPath(existingBySha.relativeLocator);
    await writeFileAtomic(existingPath, converted.buffer, digest);
    if (existingBySha.assetKind === "display_derivative" && !existingBySha.derivedFromAssetId) {
      const updated = await prisma.questionAsset.update({
        where: { id: existingBySha.id },
        data: { derivedFromAssetId: sourceAssetId, derivationMetaJson },
      });
      return {
        status: "ready",
        sourceAssetId,
        sourceSha256: sourceAsset.sha256,
        derivativeAsset: toQuestionAssetDto(updated),
        converter: converted.converter,
        created: false,
      };
    }
    return {
      status: "ready",
      sourceAssetId,
      sourceSha256: sourceAsset.sha256,
      derivativeAsset: toQuestionAssetDto(existingBySha),
      converter: converted.converter,
      created: false,
    };
  }

  await writeFileAtomic(destination, converted.buffer, digest);
  const createdRow = await prisma.questionAsset.upsert({
    where: { sha256: digest },
    create: {
      assetKind: "display_derivative",
      mimeType: "image/png",
      sizeBytes: converted.buffer.byteLength,
      width: converted.width,
      height: converted.height,
      sha256: digest,
      relativeLocator,
      derivedFromAssetId: sourceAssetId,
      derivationMetaJson,
    },
    update: {},
  });

  return {
    status: "ready",
    sourceAssetId,
    sourceSha256: sourceAsset.sha256,
    derivativeAsset: toQuestionAssetDto(createdRow),
    converter: converted.converter,
    created: true,
  };
}
