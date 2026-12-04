import { createHash } from "node:crypto";
import { z } from "zod";
import { assertProductCapability } from "@/lib/product-capability-guard";
import { ServiceError } from "@/services/service-error";
import { createStudentPhotoCandidate } from "@/services/student-media-service";

const HandoffSchema = z.object({
  id: z.string().trim().min(1).max(200),
  fileId: z.string().trim().min(1).max(200),
  studentId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  mimeType: z.string().trim().min(1).max(200),
  sizeBytes: z.number().int().min(1).max(20 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().min(1),
  state: z.literal("ready_for_student_track"),
}).strict();

const ListSchema = z.object({
  items: z.array(HandoffSchema).max(200),
  total: z.number().int().min(0),
}).strict();

const ContentSchema = HandoffSchema.extend({
  imageBase64: z.string().min(4).max(28 * 1024 * 1024),
}).strict();

function wcgBaseUrl() {
  const raw = process.env.WECOMCATCH_API_BASE_URL?.trim() || "http://127.0.0.1:3210";
  let url: URL;
  try { url = new URL(raw); } catch { throw new ServiceError("WCG 本机地址配置无效", 503); }
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "::1"].includes(url.hostname)
    || url.username || url.password || (url.pathname !== "/" && url.pathname !== "")) {
    throw new ServiceError("WCG 照片中转只允许使用本机回环地址", 503);
  }
  return url;
}

async function wcgJson(pathname: string) {
  const url = new URL(pathname, wcgBaseUrl());
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new ServiceError("WCG 当前不可用，请先打开 WCG 后重试", 503);
  }
  if (!response.ok) {
    throw new ServiceError(response.status === 404 ? "WCG 学生照片候选不存在" : "WCG 未能提供学生照片候选", response.status === 404 ? 404 : 503);
  }
  try { return await response.json() as unknown; }
  catch { throw new ServiceError("WCG 返回的照片候选格式无效", 503); }
}

export async function listWcgStudentPhotoCandidates() {
  assertProductCapability("wecomIntegration");
  return ListSchema.parse(await wcgJson("/api/v1/student-photo-handoffs"));
}

export async function importWcgStudentPhotoCandidate(input: {
  handoffId: string;
  studentId: string;
  expectedSha256: string;
}) {
  assertProductCapability("wecomIntegration");
  const expectedSha256 = z.string().regex(/^[a-f0-9]{64}$/).parse(input.expectedSha256);
  const content = ContentSchema.parse(await wcgJson(
    `/api/v1/student-photo-handoffs/${encodeURIComponent(input.handoffId)}/content`,
  ));
  if (content.id !== input.handoffId || content.studentId !== input.studentId || content.sha256 !== expectedSha256) {
    throw new ServiceError("WCG 照片候选或学生绑定已变化，请重新读取后再导入", 409);
  }
  const bytes = Buffer.from(content.imageBase64, "base64");
  if (!bytes.length || bytes.toString("base64") !== content.imageBase64
    || bytes.byteLength !== content.sizeBytes
    || createHash("sha256").update(bytes).digest("hex") !== content.sha256) {
    throw new ServiceError("WCG 照片候选完整性校验失败", 409);
  }
  const photo = await createStudentPhotoCandidate({
    studentId: input.studentId,
    sourceType: "wcg",
    sourceId: content.id,
    bytes,
  });
  return { handoff: { ...content, imageBase64: undefined }, photo };
}
