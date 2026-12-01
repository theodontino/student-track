import { z } from "zod";
import packageMetadata from "../../package.json";
import { GroupProgressIntentSchema, SessionCreationRequestKeySchema } from "@/lib/contracts/session-creation";
import { SessionConfigSchema } from "@/lib/session-semantics";
import { DraftStructuredResultSchema } from "@/lib/contracts/classroom-parse";
import { ObservationStatusSchema } from "@/lib/contracts/teaching-summary";

const id = z.string().trim().min(1).max(200);
const pageSize = z.number().int().min(1).max(100).optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const attendanceEntry = z.object({ studentId: id, present: z.boolean() });
const quickScoreEntry = z.object({
  studentId: id, scoreA: z.number().finite().nullable().optional(),
  scoreB: z.number().finite().nullable().optional(), scoreC: z.number().finite().nullable().optional(),
  note: z.string().trim().min(1).max(2000).optional(),
});

export const AgentOperationSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list_semesters") }),
  z.object({ operation: z.literal("get_semester"), semesterId: id }),
  z.object({ operation: z.literal("list_classes"), semesterId: id, limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("list_students"), semesterId: id, classId: id.optional(), scope: z.enum(["active", "all"]).optional(), limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("get_student"), semesterId: id, studentId: id }),
  z.object({ operation: z.literal("list_sessions"), semesterId: id, classId: id.optional(), type: z.enum(["REGULAR", "CHECKPOINT"]).optional(), limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("get_session"), sessionId: id }),
  z.object({ operation: z.literal("preview_session_creation"), semesterId: id, classId: id.optional(), date: date.optional() }),
  z.object({ operation: z.literal("create_session"), semesterId: id, classId: id.optional(), date: date.optional(), requestKey: SessionCreationRequestKeySchema, groupProgressIntent: GroupProgressIntentSchema.optional(), commonMaterialLessonNumber: z.number().int().min(1).max(1000).nullable().optional(), config: SessionConfigSchema.optional() }),
  z.object({ operation: z.literal("list_session_facts"), sessionId: id, kind: z.enum(["scores", "attendance", "events", "communications"]), limit: pageSize, cursor: id.optional(), includeRawText: z.boolean().optional() }),
  z.object({ operation: z.literal("submit_quick_scores"), sessionId: id, scores: z.array(quickScoreEntry).min(1).max(100), attendances: z.array(attendanceEntry).max(100).optional() }),
  z.object({ operation: z.literal("set_attendance"), sessionId: id, updates: z.array(attendanceEntry).min(1).max(100) }),
  z.object({ operation: z.literal("get_checkpoint_assessments"), sessionId: id, limit: pageSize, cursor: id.optional(), includeHistory: z.boolean().optional() }),
  z.object({ operation: z.literal("save_checkpoint_assessments"), sessionId: id, results: z.array(z.object({ studentId: id, assessmentStatus: z.enum(["RECORDED", "NOT_COLLECTED", "ABSENT"]), rawScore: z.number().finite().nullable().optional(), maxScore: z.number().finite().nullable().optional() }).strict()).min(1).max(100) }),
  z.object({ operation: z.literal("update_session_configuration"), sessionId: id, expectedConfigFingerprint: z.string().regex(/^[a-f0-9]{64}$/), config: SessionConfigSchema }),
  z.object({ operation: z.literal("list_drafts"), status: z.enum(["pending", "confirmed", "rejected", "superseded"]).optional(), semesterId: id.optional(), classId: id.optional(), limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("get_draft"), draftId: id }),
  z.object({ operation: z.literal("review_draft"), draftId: id, action: z.enum(["confirm", "reject"]), expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/), edits: DraftStructuredResultSchema.optional() }),
  z.object({ operation: z.literal("list_observations"), semesterId: id.optional(), classId: id.optional(), studentIds: z.array(id).min(1).max(100).optional(), statuses: z.array(ObservationStatusSchema).min(1).max(5).optional(), limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("get_observation"), observationId: id }),
  z.object({ operation: z.literal("set_observation_status"), observationId: id, status: ObservationStatusSchema, expectedStatusChangedAt: z.iso.datetime() }),
  z.object({ operation: z.literal("list_teacher_tasks"), semesterId: id.optional(), classId: id.optional(), status: z.enum(["pending", "completed", "cancelled"]).optional(), limit: pageSize, cursor: id.optional() }),
  z.object({ operation: z.literal("get_teacher_task"), taskId: id }),
  z.object({ operation: z.literal("set_teacher_task_status"), taskId: id, status: z.enum(["pending", "completed", "cancelled"]), expectedUpdatedAt: z.iso.datetime() }),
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
  requiredHeaders: { POST: { "X-ST-Agent-Data-Disclosure": "acknowledged after teacher disclosure" } },
  dataDisclosure: "Before any business POST, tell the teacher that returned student data or draft text may enter the agent's configured external model and may leave this computer.",
  requestSchema: z.toJSONSchema(AgentOperationSchema, { io: "input" }),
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
    { name: "list_semesters", input: {}, effect: "read", next: ["get_semester", "list_classes", "list_students", "list_sessions", "list_work"] },
    { name: "get_semester", input: { semesterId: "required" }, effect: "read", next: ["list_classes", "list_students", "list_sessions"] },
    { name: "list_classes", input: { semesterId: "required", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read", next: ["list_students", "list_sessions"] },
    { name: "list_students", input: { semesterId: "required", classId: "optional", scope: "active | all, default active", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read", next: ["get_student"] },
    { name: "get_student", input: { semesterId: "required", studentId: "required internal ID" }, effect: "read", next: ["list_sessions"] },
    { name: "list_sessions", input: { semesterId: "required", classId: "optional", type: "REGULAR | CHECKPOINT", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read", next: ["get_session", "list_work"] },
    { name: "get_session", input: { sessionId: "required internal ID" }, effect: "read", next: ["list_work", "preview_session_creation"] },
    { name: "preview_session_creation", input: { semesterId: "required", classId: "optional", date: "YYYY-MM-DD, optional" }, effect: "read class/group progress choices", next: ["create_session"] },
    { name: "create_session", input: { semesterId: "required", classId: "optional; omit for school-wide session", date: "YYYY-MM-DD, optional", requestKey: "stable retry identity", groupProgressIntent: "required when group choice is ambiguous", commonMaterialLessonNumber: "optional 1..1000 or null", config: "optional session type and metric configuration" }, effect: "create or reuse one session and its initial roster", next: ["get_session", "list_work"] },
    { name: "list_session_facts", input: { sessionId: "required", kind: "scores | attendance | events | communications", limit: "1..100, default 50", cursor: "optional nextCursor", includeRawText: "optional for event evidence" }, effect: "read one page of confirmed session facts", next: ["submit_quick_scores", "set_attendance"] },
    { name: "submit_quick_scores", input: { sessionId: "required", scores: "1..100 score or note entries", attendances: "optional 0..100 updates in same transaction" }, effect: "write scores, notes and optional attendance; same-value retry is a no-op", next: ["list_session_facts"] },
    { name: "set_attendance", input: { sessionId: "required", updates: "1..100 student attendance updates" }, effect: "write attendance and derived D scores; same-value retry is a no-op", next: ["list_session_facts"] },
    { name: "get_checkpoint_assessments", input: { sessionId: "CHECKPOINT session ID", limit: "1..100, default 50", cursor: "optional nextCursor", includeHistory: "optional; false by default" }, effect: "read checkpoint roster, raw results and optionally metric history", next: ["save_checkpoint_assessments"] },
    { name: "save_checkpoint_assessments", input: { sessionId: "CHECKPOINT session ID", results: "1..100 raw results or absence states" }, effect: "save raw scores and derived A in one transaction; same-value retry is unchanged", next: ["get_checkpoint_assessments"] },
    { name: "update_session_configuration", input: { sessionId: "required", expectedConfigFingerprint: "fingerprint from get_session", config: "session type, label, disabled metrics or descriptors" }, effect: "update session configuration if its fingerprint is current; existing facts constrain type changes", next: ["get_session"] },
    { name: "list_drafts", input: { status: "pending | confirmed | rejected | superseded, default pending", semesterId: "optional", classId: "optional with semesterId", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read a bounded review queue without raw text", next: ["get_draft"] },
    { name: "get_draft", input: { draftId: "required" }, effect: "read one draft with raw text, parsed result and fingerprint", next: ["review_draft"] },
    { name: "review_draft", input: { draftId: "required", action: "confirm | reject", expectedFingerprint: "fingerprint from get_draft", edits: "optional reviewed structured result for pending confirmation" }, effect: "confirm or reject a pending draft once; re-read after an uncertain response", next: ["get_draft", "list_session_facts"] },
    { name: "list_observations", input: { semesterId: "optional", classId: "optional with semesterId", studentIds: "optional 1..100 IDs", statuses: "optional new | read | deferred | handled | ignored", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read confirmed teacher communication observations with their evidence", next: ["get_observation"] },
    { name: "get_observation", input: { observationId: "required" }, effect: "read one observation, evidence and status revision", next: ["set_observation_status"] },
    { name: "set_observation_status", input: { observationId: "required", status: "new | read | deferred | handled | ignored", expectedStatusChangedAt: "revision from get_observation" }, effect: "change observation status only at the read revision; same-state retry is stable", next: ["get_observation"] },
    { name: "list_teacher_tasks", input: { semesterId: "optional", classId: "optional", status: "pending | completed | cancelled, default pending", limit: "1..100, default 50", cursor: "optional nextCursor" }, effect: "read teacher action list", next: ["get_teacher_task"] },
    { name: "get_teacher_task", input: { taskId: "required" }, effect: "read task details and revision", next: ["set_teacher_task_status"] },
    { name: "set_teacher_task_status", input: { taskId: "required", status: "pending | completed | cancelled", expectedUpdatedAt: "timestamp from get_teacher_task" }, effect: "change task state if its revision is current; same-state retry is stable", next: ["get_teacher_task"] },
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
