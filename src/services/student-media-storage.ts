import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { resolveStudentTrackRuntimePath } from "@/lib/runtime-paths";

const MEDIA_PREFIX = "student-media";
const AUDIO_MIME_EXTENSIONS: Record<string, string> = {
  "audio/aac": ".aac",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
};
const IMAGE_FORMATS: Record<string, { extension: string; mimeType: string }> = {
  jpeg: { extension: ".jpg", mimeType: "image/jpeg" },
  png: { extension: ".png", mimeType: "image/png" },
  webp: { extension: ".webp", mimeType: "image/webp" },
  heif: { extension: ".heic", mimeType: "image/heic" },
  tiff: { extension: ".tiff", mimeType: "image/tiff" },
};

export function studentMediaRoot() {
  return path.resolve(resolveStudentTrackRuntimePath(
    MEDIA_PREFIX,
    "STUDENT_TRACK_MEDIA_ROOT",
    path.join(os.homedir(), "Library", "Application Support", "Student Track", MEDIA_PREFIX),
  ));
}

function mediaDestination(relativeLocator: string) {
  const prefix = `${MEDIA_PREFIX}/`;
  if (!relativeLocator.startsWith(prefix)) throw new Error("媒体定位符不在受控目录内");
  const relativeMediaPath = relativeLocator.slice(prefix.length);
  if (!relativeMediaPath || relativeMediaPath.includes("..") || path.posix.isAbsolute(relativeMediaPath)) {
    throw new Error("媒体定位符无效");
  }
  const root = studentMediaRoot();
  const destination = path.resolve(root, ...relativeMediaPath.split("/"));
  const relative = path.relative(root, destination);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("媒体路径越界");
  return destination;
}

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeContentAddressed(relativeLocator: string, bytes: Uint8Array) {
  const destination = mediaDestination(relativeLocator);
  await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  try {
    const existing = await fs.readFile(destination);
    if (sha256(existing) !== sha256(bytes)) throw new Error("媒体哈希路径发生内容冲突");
    return { destination, created: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = `${destination}.incoming-${randomUUID()}`;
  const handle = await fs.open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
  return { destination, created: true };
}

export async function readStudentMedia(relativeLocator: string) {
  return fs.readFile(mediaDestination(relativeLocator));
}

export async function writeRecordingSegment(input: {
  recordingId: string;
  segmentIndex: number;
  mimeType: string;
  expectedSha256: string;
  bytes: Uint8Array;
}) {
  if (!/^[a-z0-9_-]{1,200}$/i.test(input.recordingId)) throw new Error("录音档案 ID 无效");
  if (!Number.isInteger(input.segmentIndex) || input.segmentIndex < 0 || input.segmentIndex > 10_000) throw new Error("录音分片序号无效");
  if (input.bytes.byteLength < 1 || input.bytes.byteLength > 6 * 1024 * 1024) throw new Error("录音分片大小无效");
  const extension = AUDIO_MIME_EXTENSIONS[input.mimeType];
  if (!extension) throw new Error("不支持的录音格式");
  const actualSha256 = sha256(input.bytes);
  if (actualSha256 !== input.expectedSha256) throw new Error("录音分片 SHA-256 不匹配");
  const storedName = `${String(input.segmentIndex).padStart(5, "0")}-${actualSha256}${extension}`;
  const relativeLocator = path.posix.join(MEDIA_PREFIX, "recordings", input.recordingId, storedName);
  const written = await writeContentAddressed(relativeLocator, input.bytes);
  return {
    sha256: actualSha256,
    relativeLocator,
    discard: async () => {
      if (written.created) await fs.rm(written.destination, { force: true });
    },
  };
}

export async function writeStudentPhoto(bytes: Uint8Array) {
  if (bytes.byteLength < 1 || bytes.byteLength > 20 * 1024 * 1024) throw new Error("学生照片大小必须在 1B 到 20MB 之间");
  const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "warning" }).rotate();
  const metadata = await image.metadata();
  const format = metadata.format ? IMAGE_FORMATS[metadata.format] : undefined;
  if (!format || !metadata.width || !metadata.height) throw new Error("不支持或无法识别的学生照片");

  const originalSha256 = sha256(bytes);
  const originalLocator = path.posix.join(MEDIA_PREFIX, "photos", "original", `${originalSha256}${format.extension}`);
  const avatarBytes = await image
    .clone()
    .resize(160, 160, { fit: "cover", position: "centre" })
    .jpeg({ quality: 85, chromaSubsampling: "4:2:0" })
    .toBuffer();
  const avatarSha256 = sha256(avatarBytes);
  const avatarLocator = path.posix.join(MEDIA_PREFIX, "photos", "avatar", `${avatarSha256}.jpg`);

  const original = await writeContentAddressed(originalLocator, bytes);
  try {
    const avatar = await writeContentAddressed(avatarLocator, avatarBytes);
    return {
      mimeType: format.mimeType,
      width: metadata.width,
      height: metadata.height,
      sha256: originalSha256,
      relativeLocator: originalLocator,
      avatarSha256,
      avatarRelativeLocator: avatarLocator,
      discard: async () => {
        if (original.created) await fs.rm(original.destination, { force: true });
        if (avatar.created) await fs.rm(avatar.destination, { force: true });
      },
    };
  } catch (error) {
    if (original.created) await fs.rm(original.destination, { force: true });
    throw error;
  }
}

export async function removeStudentMedia(relativeLocators: string[]) {
  for (const locator of [...new Set(relativeLocators)]) {
    await fs.rm(mediaDestination(locator), { force: true });
  }
}
