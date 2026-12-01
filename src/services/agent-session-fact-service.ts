import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { effectiveScores } from "@/lib/session-semantics";
import { prisma } from "@/lib/prisma";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { updateSessionAttendance } from "@/services/attendance-service";
import { submitQuickScores } from "@/services/quick-score-service";
import { ServiceError } from "@/services/service-error";

export type SessionFactAgentOperation = Extract<AgentOperation, { operation:
  "list_session_facts" | "submit_quick_scores" | "set_attendance"
}>;

async function requireSession(sessionId: string) {
  await assertSessionAvailable(sessionId);
  const session = await prisma.classSession.findUnique({ where: { id: sessionId },
    select: { id: true, code: true, type: true, disabledMetrics: true },
  });
  if (!session) throw new ApiError("课次不存在", 404, "not_found", false);
  return session;
}

function page<T extends { id: string }>(rows: T[], size: number) {
  const items = rows.slice(0, size);
  return { items, nextCursor: rows.length > size ? items[items.length - 1].id : null };
}

async function audit(operation: string, sessionId: string) {
  await prisma.systemLog.create({ data: {
    action: `agent.${operation}`, targetType: "ClassSession", targetId: sessionId,
    detail: JSON.stringify({ origin: "agent" }),
  } }).catch(() => undefined);
}

export async function runAgentSessionFactOperation(input: SessionFactAgentOperation) {
  try {
    const session = await requireSession(input.sessionId);
    if (input.operation === "list_session_facts") {
      const where = { sessionId: input.sessionId };
      const size = input.limit ?? 50;
      if (input.kind === "scores") {
        if (input.cursor && !(await prisma.sessionMetric.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
          throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
        }
        const rows = await prisma.sessionMetric.findMany({
          where, orderBy: [{ studentId: "asc" }, { id: "asc" }], take: size + 1,
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          select: { id: true, studentId: true, scoreA: true, scoreB: true, scoreC: true, scoreD: true,
            rawScore: true, maxScore: true, assessmentStatus: true, conversionRuleVersion: true,
            operator: true, student: { select: { name: true, studentId: true } } },
        });
        const result = page(rows, size);
        return { operation: input.operation, state: "completed" as const, resource: {
          sessionId: input.sessionId, kind: input.kind,
          items: result.items.map(({ student, ...row }) => ({ ...row, student,
            effectiveScores: effectiveScores({ scoreA: row.scoreA, scoreB: row.scoreB, scoreC: row.scoreC, scoreD: row.scoreD }, session),
          })), nextCursor: result.nextCursor,
        }, next: ["submit_quick_scores"], retryable: false };
      }
      if (input.kind === "attendance") {
        if (input.cursor && !(await prisma.attendance.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
          throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
        }
        const rows = await prisma.attendance.findMany({
          where, orderBy: [{ studentId: "asc" }, { id: "asc" }], take: size + 1,
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          select: { id: true, studentId: true, present: true, student: { select: { name: true, studentId: true } } },
        });
        const result = page(rows, size);
        return { operation: input.operation, state: "completed" as const, resource: {
          sessionId: input.sessionId, kind: input.kind, items: result.items, nextCursor: result.nextCursor,
        }, next: ["set_attendance"], retryable: false };
      }
      if (input.kind === "events") {
        if (input.cursor && !(await prisma.event.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
          throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
        }
        const rows = await prisma.event.findMany({
          where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: size + 1,
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
          select: { id: true, studentId: true, type: true, description: true, createdAt: true,
            student: { select: { name: true, studentId: true } },
            ...(input.includeRawText ? { rawText: true } : {}),
          },
        });
        const result = page(rows, size);
        return { operation: input.operation, state: "completed" as const, resource: {
          sessionId: input.sessionId, kind: input.kind, items: result.items, nextCursor: result.nextCursor,
        }, next: ["list_session_facts"], retryable: false };
      }
      if (input.cursor && !(await prisma.communication.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
        throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
      }
      const rows = await prisma.communication.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, studentId: true, target: true, summary: true, occurredAt: true, createdAt: true,
          student: { select: { name: true, studentId: true } } },
      });
      const result = page(rows, size);
      return { operation: input.operation, state: "completed" as const, resource: {
        sessionId: input.sessionId, kind: input.kind, items: result.items, nextCursor: result.nextCursor,
      }, next: ["list_session_facts"], retryable: false };
    }

    if (input.operation === "submit_quick_scores") {
      const result = await submitQuickScores({ sessionCode: session.code, scores: input.scores, attendances: input.attendances });
      if (!result.duplicate) await audit(input.operation, input.sessionId);
      return { operation: input.operation, state: "completed" as const, resource: { sessionId: input.sessionId, ...result }, next: ["list_session_facts"], retryable: false };
    }

    const result = await updateSessionAttendance(input.sessionId, input.updates);
    if (!result.duplicate) await audit(input.operation, input.sessionId);
    return { operation: input.operation, state: "completed" as const, resource: { sessionId: input.sessionId, ...result, duplicate: result.duplicate ?? false }, next: ["list_session_facts"], retryable: false };
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
