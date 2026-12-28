import type { AgentOperation } from "@/lib/agent-operations";
import { recycleImpactFingerprint } from "@/lib/academic-profile-fingerprint";
import { getRecycleImpact, listRecycleBin, moveScopeToRecycleBin, restoreScope } from "@/services/academic-scope-recycle-service";

export type RecycleAgentOperation = Extract<AgentOperation, { operation:
  "list_recycle_bin" | "preview_recycle_scope" | "recycle_scope" | "restore_scope"
}>;

export async function runAgentRecycleOperation(input: RecycleAgentOperation) {
  if (input.operation === "list_recycle_bin") {
    return { operation: input.operation, state: "completed" as const,
      resource: await listRecycleBin(), next: ["restore_scope"], retryable: false };
  }
  if (input.operation === "preview_recycle_scope") {
    const impact = await getRecycleImpact(input.kind, input.scopeId);
    return { operation: input.operation, state: "completed" as const,
      resource: { impact, impactFingerprint: recycleImpactFingerprint(impact) },
      next: ["recycle_scope"], retryable: false };
  }
  if (input.operation === "recycle_scope") {
    const result = await moveScopeToRecycleBin(input.kind, input.scopeId, undefined, input.expectedImpactFingerprint);
    return { operation: input.operation, state: "completed" as const, resource: result,
      next: ["list_recycle_bin", "restore_scope"], retryable: false };
  }
  const result = await restoreScope(input.kind, input.scopeId);
  return { operation: input.operation, state: "completed" as const,
    resource: result, next: ["get_semester", "get_class"], retryable: false };
}
