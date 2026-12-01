import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import { assertFeedbackPlanAvailable } from "@/services/academic-scope-recycle-service";
import { archiveFeedbackPlan, listFeedbackPlans, unarchiveFeedbackPlan } from "@/services/feedback-plan-service";

type HistoryOperation = Extract<AgentOperation, { operation: "list_plans" | "archive_plan" | "unarchive_plan" }>;

async function audit(operation: string, planId: string) {
  await prisma.systemLog.create({ data: { action: `agent.${operation}`, targetType: "FeedbackPlan", targetId: planId,
    detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
}

export async function runAgentFeedbackPlanHistoryOperation(input: HistoryOperation) {
  if (input.operation === "list_plans") {
    const size = input.limit ?? 50;
    const plans = await listFeedbackPlans({ semesterId: input.semesterId, classId: input.classId,
      sessionId: input.sessionId, studentId: input.studentId, date: input.date, status: input.status,
      archived: input.archived ?? false, type: input.type, limit: size + 1, cursor: input.cursor });
    const items = plans.slice(0, size).map((plan) => ({
      id: plan.id, displayName: plan.displayName, type: plan.type, status: plan.status,
      semesterId: plan.semesterId, classId: plan.classId, sessionId: plan.sessionId,
      archivedAt: plan.archivedAt, updatedAt: plan.updatedAt, planRevision: plan.planRevision,
      generationApproach: plan.generationApproach, legacyReadonly: plan.legacyReadonly,
      itemStatusCounts: plan.itemStatusCounts, actionBucket: plan.actionBucket,
      itemCount: plan.items.length,
    }));
    return { operation: input.operation, state: "completed" as const,
      resource: { plans: items, nextCursor: plans.length > size ? items.at(-1)?.id ?? null : null },
      next: ["get_plan"], retryable: false };
  }
  await assertFeedbackPlanAvailable(input.planId);
  const plan = input.operation === "archive_plan"
    ? await archiveFeedbackPlan(input.planId, prisma, input.expectedUpdatedAt)
    : await unarchiveFeedbackPlan(input.planId, prisma, input.expectedUpdatedAt);
  const duplicate = "duplicate" in plan && plan.duplicate === true;
  if (!duplicate) await audit(input.operation, input.planId);
  return { operation: input.operation, state: "completed" as const,
    resource: { id: plan.id, status: plan.status, archivedAt: plan.archivedAt,
      updatedAt: plan.updatedAt, duplicate },
    next: ["get_plan", "list_plans"], retryable: false };
}
