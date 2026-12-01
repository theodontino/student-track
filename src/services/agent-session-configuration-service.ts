import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { sessionConfigSnapshot } from "@/lib/session-semantics";
import { sessionConfigFingerprint } from "@/lib/session-config-fingerprint";
import { getCheckpointAssessments, saveCheckpointAssessments } from "@/services/checkpoint-assessment-service";
import { ServiceError } from "@/services/service-error";
import { updateSessionConfiguration } from "@/services/session-configuration-service";

export type SessionConfigurationAgentOperation = Extract<AgentOperation, { operation:
  "get_checkpoint_assessments" | "save_checkpoint_assessments" | "update_session_configuration"
}>;

async function audit(operation: string, sessionId: string) {
  await prisma.systemLog.create({ data: {
    action: `agent.${operation}`, targetType: "ClassSession", targetId: sessionId,
    detail: JSON.stringify({ origin: "agent" }),
  } }).catch(() => undefined);
}

export async function runAgentSessionConfigurationOperation(input: SessionConfigurationAgentOperation) {
  try {
    if (input.operation === "get_checkpoint_assessments") {
      const response = await getCheckpointAssessments(input.sessionId, prisma, Boolean(input.includeHistory));
      const size = input.limit ?? 50;
      const cursorIndex = input.cursor ? response.roster.findIndex((row) => row.id === input.cursor) : -1;
      if (input.cursor && cursorIndex < 0) throw new ApiError("分页游标不属于当前检查点", 409, "conflict", false);
      const page = response.roster.slice(cursorIndex + 1, cursorIndex + 1 + size);
      const hasMore = cursorIndex + 1 + size < response.roster.length;
      return { operation: input.operation, state: "completed" as const, resource: {
        session: response.session,
        roster: page.map((row) => input.includeHistory ? row : { ...row, history: undefined }),
        nextCursor: hasMore ? page[page.length - 1].id : null,
      }, next: ["save_checkpoint_assessments"], retryable: false };
    }

    if (input.operation === "save_checkpoint_assessments") {
      const result = await saveCheckpointAssessments(input.sessionId, input.results);
      if (result.updated > 0) await audit(input.operation, input.sessionId);
      return { operation: input.operation, state: "completed" as const, resource: {
        sessionId: input.sessionId, ...result, duplicate: result.updated === 0,
      }, next: ["get_checkpoint_assessments"], retryable: false };
    }

    const session = await updateSessionConfiguration(input.sessionId, input.config, input.expectedConfigFingerprint);
    const configFingerprint = sessionConfigFingerprint(session);
    const duplicate = configFingerprint === input.expectedConfigFingerprint;
    if (!duplicate) await audit(input.operation, input.sessionId);
    return { operation: input.operation, state: "completed" as const, resource: {
      id: session.id, code: session.code, semesterId: session.semesterId, classId: session.classId,
      type: session.type, lessonNumber: session.lessonNumber,
      config: sessionConfigSnapshot(session), configFingerprint, duplicate,
    }, next: ["get_session"], retryable: false };
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
