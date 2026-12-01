import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import type { TeacherObservationView } from "@/lib/contracts/teaching-summary";
import { listTeacherObservations, updateTeacherObservationStatus } from "@/services/teacher-observation-service";

export type ObservationAgentOperation = Extract<AgentOperation, { operation:
  "list_observations" | "get_observation" | "set_observation_status"
}>;

function projectObservation(observation: TeacherObservationView) {
  const { id, name, studentId, classId, className } = observation.student;
  return { ...observation, student: { id, name, studentId, classId, className },
    sources: observation.sources.map((source) => ({
      communicationId: source.communicationId, target: source.target, summary: source.summary,
      occurredAt: source.occurredAt, sessionCode: source.sessionCode, sessionDate: source.sessionDate,
      relatedSessionCode: source.relatedSessionCode,
    })),
  };
}

async function requireObservation(observationId: string) {
  const observation = (await listTeacherObservations({ observationId }))[0];
  if (observation) return observation;
  if (await prisma.teacherObservation.findUnique({ where: { id: observationId }, select: { id: true } })) {
    throw new ApiError("观察所属范围位于回收站，当前不可用", 409, "scope_in_recycle_bin", false);
  }
  throw new ApiError("观察不存在", 404, "not_found", false);
}

export async function runAgentObservationOperation(input: ObservationAgentOperation) {
  if (input.operation === "list_observations") {
    if (input.classId && !input.semesterId) throw new ApiError("按班级筛选观察时须提供学期 ID", 400, "invalid_request", false);
    const filters = { semesterId: input.semesterId, classId: input.classId,
      studentIds: input.studentIds, statuses: input.statuses };
    if (input.cursor) {
      const [cursor] = await listTeacherObservations({ ...filters, observationId: input.cursor, limit: 1 });
      if (!cursor) throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
    }
    const size = input.limit ?? 50;
    const rows = await listTeacherObservations({ ...filters, cursor: input.cursor, limit: size + 1 });
    const observations = rows.slice(0, size);
    return { operation: input.operation, state: "completed" as const,
      resource: { observations: observations.map(projectObservation), nextCursor: rows.length > size ? observations[observations.length - 1].id : null },
      next: ["get_observation"], retryable: false };
  }
  const current = await requireObservation(input.observationId);
  if (input.operation === "get_observation") {
    return { operation: input.operation, state: "completed" as const,
      resource: projectObservation(current), next: ["set_observation_status"], retryable: false };
  }
  const duplicate = current.status === input.status;
  const observation = await updateTeacherObservationStatus(input.observationId, input.status, prisma, input.expectedStatusChangedAt);
  if (!observation) throw new ApiError("观察不存在", 404, "not_found", false);
  return { operation: input.operation, state: "completed" as const,
    resource: { ...projectObservation(observation), duplicate }, next: ["get_observation"], retryable: false };
}
