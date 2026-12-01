import { z } from "zod";
import packageMetadata from "../../package.json";

const id = z.string().trim().min(1).max(200);

export const AgentOperationSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list_semesters") }),
  z.object({ operation: z.literal("list_work"), semesterId: id, classId: id.optional(), sessionCode: id.optional(), limit: z.number().int().min(1).max(50).optional() }),
  z.object({ operation: z.literal("prepare_intake"), sessionCode: id, source: z.enum(["inbox", "existing_facts"]), runId: id.optional(), teacherAcknowledgedExternalProcessing: z.boolean().optional() }),
  z.object({ operation: z.literal("get_intake"), runId: id }),
  z.object({ operation: z.literal("confirm_intake"), runId: id, studentIds: z.array(id).min(1).max(200) }),
  z.object({ operation: z.literal("create_plan"), runId: id, requestKey: z.string().trim().min(8).max(200), displayName: z.string().trim().min(1).max(120).optional(), type: z.enum(["class_update", "event_micro", "stage_trend", "course_end"]), outputRequirement: z.string().trim().min(1).max(2000), generationApproach: z.enum(["restricted", "free"]) }),
  z.object({ operation: z.literal("get_plan"), planId: id, includeText: z.boolean().optional() }),
  z.object({ operation: z.literal("start_generation"), planId: id, expectedPlanRevision: z.number().int().positive().optional(), teacherAcknowledgedExternalProcessing: z.literal(true) }),
  z.object({ operation: z.literal("pause_generation"), planId: id }),
  z.object({ operation: z.literal("continue_generation"), planId: id, teacherAcknowledgedExternalProcessing: z.literal(true) }),
  z.object({ operation: z.literal("retry_generation"), planId: id, itemIds: z.array(id).min(1).max(200).optional(), teacherAcknowledgedExternalProcessing: z.literal(true) }),
]);

export type AgentOperation = z.infer<typeof AgentOperationSchema>;

export const agentCapabilities = {
  version: "student-track.agent.v1",
  productVersion: packageMetadata.version,
  boundary: "local-loopback",
  states: {
    completed: "operation completed or returned a stable existing result",
    needs_attention: "teacher review or a failed item needs attention before proceeding",
    blocked: "operation made no requested state transition; inspect error and current resource",
  },
  errorCodes: {
    unauthorized: "check the local Bearer token; never place it in a URL",
    feature_unavailable: "enable the local agent entry or choose a capability available in this edition",
    invalid_request: "correct the input using this catalog and retry",
    not_found: "refresh list_semesters or list_work and use the returned stable ID",
    conflict: "read the current run or plan; use a new requestKey only for a genuinely new plan",
    scope_in_recycle_bin: "stop and ask the teacher to restore the academic scope",
    internal_error: "read the current resource by ID before deciding whether to retry; report diagnosticId if present",
  },
  operations: [
    { name: "list_semesters", input: {}, effect: "read", next: ["list_work"] },
    { name: "list_work", input: { semesterId: "required", classId: "optional", sessionCode: "optional", limit: "1..50" }, effect: "read", next: ["prepare_intake", "get_intake", "get_plan"] },
    { name: "prepare_intake", input: { sessionCode: "required", source: "inbox | existing_facts", runId: "optional existing run ID", teacherAcknowledgedExternalProcessing: "true when scanning inbox" }, effect: "create or reuse material run; no fact confirmation", next: ["get_intake", "confirm_intake"] },
    { name: "get_intake", input: { runId: "required" }, effect: "read", next: ["confirm_intake", "create_plan"] },
    { name: "confirm_intake", input: { runId: "required", studentIds: "explicit active roster IDs" }, effect: "confirm only an issue-free run and its explicit recipient scope", next: ["create_plan"] },
    { name: "create_plan", input: { runId: "required", requestKey: "stable retry identity", type: "feedback type", outputRequirement: "teacher-delegated instruction", generationApproach: "restricted | free" }, effect: "create or reuse one frozen plan", next: ["get_plan", "start_generation"] },
    { name: "get_plan", input: { planId: "required", includeText: "optional, false by default" }, effect: "read current result and progress", next: ["start_generation", "pause_generation", "continue_generation", "retry_generation"] },
    { name: "start_generation", input: { planId: "required", expectedPlanRevision: "optional", teacherAcknowledgedExternalProcessing: "true, after displaying data disclosure" }, effect: "queue generation once", next: ["get_plan"] },
    { name: "pause_generation", input: { planId: "required" }, effect: "request pause", next: ["get_plan", "continue_generation"] },
    { name: "continue_generation", input: { planId: "required", teacherAcknowledgedExternalProcessing: "true, after displaying data disclosure" }, effect: "resume interrupted or paused generation", next: ["get_plan"] },
    { name: "retry_generation", input: { planId: "required", itemIds: "optional failed item IDs", teacherAcknowledgedExternalProcessing: "true, after displaying data disclosure" }, effect: "retry failed items", next: ["get_plan"] },
  ],
  outOfScope: ["approve", "export", "send", "schedule"],
} as const;
