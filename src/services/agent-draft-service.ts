import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { draftFingerprint } from "@/lib/draft-fingerprint";
import { hasProductCapability } from "@/lib/product-edition";
import { prisma } from "@/lib/prisma";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { processDraftReview } from "@/services/review-service";
import { ServiceError } from "@/services/service-error";
import { createHash } from "node:crypto";
import { createClassroomInputDraft } from "@/services/classroom-input-service";

export type DraftAgentOperation = Extract<AgentOperation, { operation:
  "list_drafts" | "parse_classroom_text" | "get_draft" | "review_draft"
}>;

function classroomDraftId(sessionCode: string, requestKey: string) {
  return `ag-classroom-${createHash("sha256").update(`${sessionCode}\0${requestKey}`).digest("hex").slice(0, 32)}`;
}

function parseStoredJson(value: string | null) {
  if (value === null) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

async function requireDraft(draftId: string) {
  const draft = await prisma.draftRecord.findUnique({ where: { id: draftId } });
  if (!draft) throw new ApiError("草案不存在", 404, "not_found", false);
  if (draft.kind === "classroom_transcript") throw new ApiError("逐字稿草案使用独立复核流程", 404, "feature_unavailable", false);
  if (!hasProductCapability("wecomIntegration") && (draft.id.startsWith("wcc-") || draft.handoffPackageId)) {
    throw new ApiError("当前版本未提供企微草案", 404, "feature_unavailable", false);
  }
  if (draft.sessionCode) {
    const session = await prisma.classSession.findUnique({ where: { code: draft.sessionCode }, select: { id: true } });
    if (!session) throw new ApiError("草案关联课次不存在", 409, "conflict", false);
    await assertSessionAvailable(session.id);
  }
  return draft;
}

async function listDrafts(input: Extract<DraftAgentOperation, { operation: "list_drafts" }>) {
  if (input.classId && !input.semesterId) throw new ApiError("按班级筛选草案时须提供学期 ID", 400, "invalid_request", false);
  const size = input.limit ?? 50;
  const baseWhere = {
    status: input.status ?? "pending",
    kind: { not: "classroom_transcript" as const },
    ...(!hasProductCapability("wecomIntegration") ? { NOT: { id: { startsWith: "wcc-" } }, handoffPackageId: null } : {}),
  };
  if (input.cursor && !(await prisma.draftRecord.findFirst({ where: { ...baseWhere, id: input.cursor }, select: { id: true } }))) {
    throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
  }
  const visible: Array<{ id: string; status: string; kind: string; sessionCode: string | null; studentId: string | null; intakeRunId: string | null; createdAt: Date }> = [];
  let position = input.cursor;
  while (visible.length <= size) {
    const batch = await prisma.draftRecord.findMany({
      where: baseWhere,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200,
      ...(position ? { cursor: { id: position }, skip: 1 } : {}),
      select: { id: true, status: true, kind: true, sessionCode: true, studentId: true, intakeRunId: true, createdAt: true },
    });
    if (batch.length === 0) break;
    const codes = [...new Set(batch.flatMap((draft) => draft.sessionCode ? [draft.sessionCode] : []))];
    const sessions = codes.length ? await prisma.classSession.findMany({
      where: { code: { in: codes }, semester: { deletedAt: null },
        OR: [{ classId: null }, { class: { deletedAt: null } }],
        ...(input.semesterId ? { semesterId: input.semesterId } : {}),
        ...(input.classId ? { classId: input.classId } : {}),
      }, select: { code: true },
    }) : [];
    const activeCodes = new Set(sessions.map((session) => session.code));
    for (const draft of batch) {
      if (draft.sessionCode ? activeCodes.has(draft.sessionCode) : !input.semesterId && !input.classId) {
        visible.push(draft);
      }
      if (visible.length > size) break;
    }
    if (visible.length > size || batch.length < 200) break;
    position = batch[batch.length - 1].id;
  }
  const items = visible.slice(0, size);
  return { drafts: items, nextCursor: visible.length > size ? items[items.length - 1].id : null };
}

export async function runAgentDraftOperation(input: DraftAgentOperation) {
  try {
    if (input.operation === "parse_classroom_text") {
      const id = classroomDraftId(input.sessionCode, input.requestKey);
      const existing = await prisma.draftRecord.findUnique({ where: { id } });
      if (existing) {
        if (existing.sessionCode !== input.sessionCode || existing.rawText !== input.rawText) {
          throw new ApiError("同一创建键已用于其他课堂文本", 409, "conflict", false);
        }
        return { operation: input.operation, state: existing.status === "pending" ? "needs_attention" as const : "completed" as const,
          resource: { draftId: existing.id, status: existing.status, duplicate: true },
          next: ["get_draft", ...(existing.status === "pending" ? ["review_draft"] : [])], retryable: false };
      }
      let result;
      try {
        result = await createClassroomInputDraft({ sessionCode: input.sessionCode, rawText: input.rawText, draftId: id });
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
        const raced = await prisma.draftRecord.findUnique({ where: { id } });
        if (!raced || raced.sessionCode !== input.sessionCode || raced.rawText !== input.rawText) throw error;
        return { operation: input.operation, state: "needs_attention" as const,
          resource: { draftId: raced.id, status: raced.status, duplicate: true },
          next: ["get_draft", "review_draft"], retryable: false };
      }
      await prisma.systemLog.create({ data: { action: "agent.parse_classroom_text", targetType: "DraftRecord", targetId: result.draftId,
        detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
      return { operation: input.operation, state: "needs_attention" as const,
        resource: { draftId: result.draftId, status: result.status, corrections: "corrections" in result ? result.corrections : [], warnings: "warnings" in result ? result.warnings : [], duplicate: false },
        next: ["get_draft", "review_draft"], retryable: false };
    }
    if (input.operation === "list_drafts") {
      return { operation: input.operation, state: "completed" as const,
        resource: await listDrafts(input), next: ["get_draft"], retryable: false };
    }
    const draft = await requireDraft(input.draftId);
    if (input.operation === "get_draft") {
      return { operation: input.operation, state: "completed" as const, resource: {
        id: draft.id, status: draft.status, kind: draft.kind, sessionCode: draft.sessionCode,
        studentId: draft.studentId, intakeRunId: draft.intakeRunId, createdAt: draft.createdAt,
        rawText: draft.rawText, parsedResult: parseStoredJson(draft.parsedResult),
        reviewResult: parseStoredJson(draft.reviewResult), fingerprint: draftFingerprint(draft),
      }, next: draft.status === "pending" ? ["review_draft"] : [], retryable: false };
    }
    if (draft.status !== "pending") {
      return { operation: input.operation, state: "needs_attention" as const,
        resource: { draftId: draft.id, status: draft.status, duplicate: input.action === "reject" && draft.status === "rejected" },
        next: ["get_draft"], retryable: false };
    }
    if (draftFingerprint(draft) !== input.expectedFingerprint) throw new ApiError("草案内容已变化，请重新读取后复核", 409, "conflict", false);
    if (input.action === "reject" && input.edits !== undefined) throw new ApiError("拒绝草案不能附带修改内容", 400, "invalid_request", false);
    const result = await processDraftReview({ draftId: draft.id, action: input.action, edits: input.edits, expectedFingerprint: input.expectedFingerprint });
    const warnings = result.warnings ?? [];
    await prisma.systemLog.create({ data: {
      action: `agent.review_draft.${input.action}`, targetType: "DraftRecord", targetId: draft.id,
      detail: JSON.stringify({ origin: "agent" }),
    } }).catch(() => undefined);
    return { operation: input.operation, state: warnings.length ? "needs_attention" as const : "completed" as const,
      resource: { draftId: draft.id, status: result.status, warnings,
        ...(result.stepBridgeReceipt ? { stepBridgeReceipt: result.stepBridgeReceipt } : {}),
      }, next: warnings.length ? ["get_draft"] : ["get_draft", "list_session_facts"], retryable: false };
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
