import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error-core";
import { ServiceError } from "@/services/service-error";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v) ?? "null").digest("hex");
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

// Only fingerprint recognized scope keys. Never retain draft text or teacher credentials.
function references(value: unknown) {
  const source = record(value);
  const refs: Record<string, string> = {};
  for (const row of [source, record(source.payload), record(source.snapshot)]) {
    for (const key of ["semesterId","classId","studentId","sessionId","studentIds","sessionIds","planId","planIds",
      "itemId","jobId","batchId","requestKey","executionKey","rulesId","expectedBatchHash","targetSessionId","selectionId"]) {
      if (row[key] !== undefined && !refs[key]) refs[key] = digest(row[key]);
    }
  }
  return refs;
}

export async function traceOperation<T>(operation: string, input: unknown, run: () => Promise<T>): Promise<T> {
  const attempt = randomUUID(), start = Date.now();
  async function log(stage: string, output?: unknown, errorCode?: number) {
    try {
      const payload = output instanceof Response && output.headers.get("content-type")?.includes("application/json")
        ? await output.clone().json() : output;
      const body = record(payload);
      const resource = record(body.resource);
      const batch = record(body.batch);
      const revision = resource.revision ?? body.revision;
      const result = operation === "approvals.execute" && Array.isArray(body.results) ? body.results : [];
      const invalidated = result.filter(item => record(item).status === "invalidated").length;
      const partial = batch.status === "partially_invalidated" || invalidated > 0;
      const detail = {
        attempt, operation, stage: stage === "completed" && partial ? "partially_invalidated" : stage,
        refs: references(input), inputHash: digest(input), elapsedMs: Date.now() - start, errorCode,
        outputHash: output === undefined ? undefined : digest(payload),
        batchRef: typeof batch.id === "string" ? digest(batch.id) : undefined,
        revision: Number.isSafeInteger(revision) ? revision : undefined,
        outcomes: result.length ? { total: result.length, invalidated, replay: body.idempotentReplay === true } : undefined,
        usage: null, cost: null,
      };
      await prisma.systemLog.create({ data: {action:"rc.operation", targetType:"Operation", targetId:attempt, detail:JSON.stringify(detail)} });
    } catch { /* Diagnostics cannot change the operation's result. */ }
  }
  await log("started");
  try {
    const result = await run();
    const state = record(result).state;
    if (result instanceof Response && !result.ok) await log("failed", result, result.status);
    else await log(state === "needs_attention" || state === "blocked" || state === "failed" ? state : "completed", result);
    return result;
  } catch (e) {
    await log("failed", undefined, e instanceof ServiceError || e instanceof ApiError ? e.status : 500);
    throw e;
  }
}
