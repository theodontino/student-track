import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, apiErrorBody, safeApiError } from "@/lib/api-errors";
import { ResponseClassificationSchema, type ResponseClassification } from "@/lib/contracts/question-bank";
import { StudentAnswerLeakError } from "@/services/question-capture-service";
import { ServiceError } from "@/services/service-error";

export function decodeBase64Strict(raw: string, label: string): Buffer {
  const trimmed = raw.trim().replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!trimmed || /^(placeholder|mock|stub|empty|<[^>]+>)$/i.test(trimmed)) {
    throw new ApiError(`${label} 缺少真实原件内容，禁止使用占位符顶替`, 400, "invalid_request", false);
  }
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    throw new ApiError(`${label} Base64 编码格式无效`, 400, "invalid_request", false);
  }
  const buffer = Buffer.from(trimmed, "base64");
  if (buffer.byteLength === 0) {
    throw new ApiError(`${label} 解码后为空，禁止使用空内容顶替原件`, 400, "invalid_request", false);
  }
  return buffer;
}

export function parseQueryStringList(searchParams: URLSearchParams, ...keys: string[]): string[] | undefined {
  const values: string[] = [];
  for (const key of keys) {
    for (const entry of searchParams.getAll(key)) {
      for (const part of entry.split(",")) {
        const trimmed = part.trim();
        if (trimmed) values.push(trimmed);
      }
    }
  }
  return values.length > 0 ? Array.from(new Set(values)) : undefined;
}

export function parseClassificationList(
  searchParams: URLSearchParams,
  ...keys: string[]
): ResponseClassification[] | undefined {
  const raw = parseQueryStringList(searchParams, ...keys);
  if (!raw) return undefined;
  return raw.map((item) => ResponseClassificationSchema.parse(item));
}

export function questionBankRouteError(error: unknown, fallback: string, source = "api.questions") {
  if (error instanceof ApiError) {
    return NextResponse.json(apiErrorBody(error), { status: error.status });
  }
  if (error instanceof StudentAnswerLeakError) {
    const apiErr = new ApiError(error.message, 400, "invalid_request", false, { markers: error.markers });
    return NextResponse.json(apiErrorBody(apiErr), { status: 400 });
  }
  if (error instanceof z.ZodError) {
    const msg = error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    const apiErr = new ApiError(msg || "请求参数无效", 400, "invalid_request", false);
    return NextResponse.json(apiErrorBody(apiErr), { status: 400 });
  }
  if (error instanceof ServiceError) {
    const code = error.status === 404
      ? "not_found"
      : error.status === 409
        ? "conflict"
        : "invalid_request";
    const apiErr = new ApiError(error.message, error.status, code, false);
    return NextResponse.json(apiErrorBody(apiErr), { status: error.status });
  }
  if (error instanceof Error) {
    if (/not found|不存在/i.test(error.message)) {
      const apiErr = new ApiError(error.message, 404, "not_found", false);
      return NextResponse.json(apiErrorBody(apiErr), { status: 404 });
    }
    if (/cannot confirm|status/i.test(error.message)) {
      const apiErr = new ApiError(error.message, 409, "conflict", false);
      return NextResponse.json(apiErrorBody(apiErr), { status: 409 });
    }
  }
  const failure = safeApiError(error, fallback, "api.safe_error");
  void source;
  return NextResponse.json(apiErrorBody(failure), { status: failure.status });
}
