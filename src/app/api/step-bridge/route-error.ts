import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ApiError, apiErrorBody, safeApiError } from "@/lib/api-errors";
import { StepClassroomImportError } from "@/services/step-classroom-import-service";
import { ServiceError } from "@/services/service-error";

export function stepBridgeRouteError(error: unknown, fallback: string) {
  if (error instanceof ZodError) {
    return NextResponse.json({ error: "STEP 直连数据格式无效", code: "invalid_request", retryable: false }, { status: 400 });
  }
  if (error instanceof StepClassroomImportError || error instanceof ServiceError) {
    if (error.status < 500) {
      const code = error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request";
      return NextResponse.json({ error: error.message, code, retryable: false }, { status: error.status });
    }
  }
  if (error instanceof ApiError && error.status < 500) {
    return NextResponse.json(apiErrorBody(error), { status: error.status });
  }
  const failure = safeApiError(error, fallback, "api.safe_error");
  return NextResponse.json(apiErrorBody(failure), { status: failure.status });
}
