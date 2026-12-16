import { z } from "zod";

const id = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(2000);
const ids = z.array(id).max(200);
export const afterClassOps = [
  z.object({ operation: z.literal("get_feedback_history"), planId: id, itemId: id, includeText: z.boolean().optional() }),
  z.object({ operation: z.literal("review_feedback_recording"), planId: id, recordingId: id,
    expectedRecordingUpdatedAt: z.iso.datetime(), items: z.array(z.object({
      itemId: id, expectedItemRevision: z.int().positive(), decision: z.enum(["no_change", "incorporated"]),
    })).min(1).max(200) }),
  z.object({ operation: z.literal("list_due_commitments"), through: z.iso.date(), classId: id.optional(),
    limit: z.int().min(1).max(200).optional(), offset: z.int().nonnegative().optional() }),
  z.object({ operation: z.literal("get_class_rewards"), classId: id, period: id }),
  z.object({ operation: z.literal("correct_step_encounter"), sessionId: id, encounterId: id,
    expectedSourceRevision: z.int().nonnegative(), expectedTeacherRevision: z.int().nonnegative(),
    teacherConfirmed: z.literal(true), studentId: id.nullable(), knowledgePointName: id.nullable() }),
  z.object({ operation: z.literal("get_card_history"), sessionId: id, studentId: id.optional() }),
  z.object({ operation: z.literal("get_collection_status"), sessionIds: ids.min(1) }),
  z.object({ operation: z.literal("record_commitment"), sourceKey: id, studentId: id, dueDate: z.iso.date(), action: text }),
  z.object({ operation: z.literal("list_commitments"), studentId: id }),
  z.object({ operation: z.literal("record_commitment_stage"), commitmentId: id, studentId: id,
    stage: z.enum(["generated", "delivered", "answered"]), reference: id }),
  z.object({ operation: z.literal("save_checkpoint"), jobId: id, requestKey: id, expectedRevision: z.int().nonnegative(),
    snapshot: z.object({
      panels: z.array(z.enum(["guidance","products","observations","feedback","next"])).max(5).optional(),
      goal: text, studentIds: ids, sessionIds: ids, planIds: ids,
      results: z.array(z.object({ ref: id, version: id,
        kind: z.enum(["feedback_item", "recording", "commitment", "reward", "response", "external"]).optional(),
        status: z.enum(["completed", "pending", "verify_receipt", "failed"]) })).max(500),
      questions: z.array(text).max(50), next: z.array(text).max(50),
    }) }),
  z.object({ operation: z.literal("list_checkpoints"), limit: z.int().min(1).max(100).optional(), offset: z.int().nonnegative().optional() }),
  z.object({ operation: z.literal("get_checkpoint"), jobId: id, revision: z.int().positive().optional() }),
  z.object({ operation: z.literal("preview_reward"), classId: id, period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), ruleVersion: id }).strict(),
  z.object({ operation: z.literal("list_rewards"), studentId: id, period: id }),
  z.object({ operation: z.literal("prepare_wecom_prefill"), planId: id, itemIds: ids.min(1).optional() }),
  z.object({ operation: z.literal("list_confirmed_preferences"), studentIds: ids.optional(), classIds: ids.optional() }),
] as const;

export type AfterClassOp = z.infer<typeof afterClassOps[number]>;

const descriptions: Record<AfterClassOp["operation"], string> = {
  get_feedback_history: "Read current and previous draft versions. Text is opt-in.",
  review_feedback_recording: "Record how each current draft handled a new recording. No approval, text edit or delivery.",
  list_due_commitments: "Find outstanding promises through a date, optionally for one active class roster.",
  get_class_rewards: "Read class balances and reversal totals for a period.",
  correct_step_encounter: "After teacher confirmation correct the owner and topic of one contact. Supply both fields, null to clear.",
  get_card_history: "Inspect assignments, replacements, unreturned cards and unresolved contacts for one session.",
  get_collection_status: "Read intake issues, pending claims, observation, recording and STEP transfer states by session without creating a plan.",
  record_commitment: "Save a student commitment by stable source key without requiring a session or plan.",
  list_commitments: "Read promises and separate generation, delivery and answer receipts.",
  record_commitment_stage: "Record one observed milestone with a stable evidence reference. Never infer delivery.",
  save_checkpoint: "Append a versioned handoff. Start at revision 0. Mark unknown external outcomes verify_receipt.",
  list_checkpoints: "Discover recent handoffs by goal without access to the previous conversation.",
  get_checkpoint: "Resume by job ID with confirmed preferences and teaching memory. Reconcile verify_receipt before retrying any external action.",
  preview_reward: "Preview class-month classroom events under a configured rule. Only the teacher terminal can freeze or reverse.",
  list_rewards: "Read posted entries and balance for one student and period.",
  prepare_wecom_prefill: "Inspect plan items for WCG prefill readiness without faking approval; returns honest manual fallback text for unapproved drafts.",
  list_confirmed_preferences: "Read confirmed CommunicationPreference and confirmed TeachingMemory for students or active classes.",
};
export const afterClassCatalog = afterClassOps.map(schema => {
  const name = schema.shape.operation.value;
  return { name, input: z.toJSONSchema(schema, { io: "input" }).properties, effect: descriptions[name], next: [] as string[] };
});
