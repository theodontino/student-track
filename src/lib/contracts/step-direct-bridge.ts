import { z } from "zod";

export const STEP_CLASSROOM_PRESET_V1 = "student-track.step-classroom-preset.v1" as const;
export const STEP_CLASSROOM_RESULT_V1 = "step.student-track-classroom-result.v1" as const;
export const STEP_BRIDGE_RECEIPT_V1 = "student-track.step-bridge-receipt.v1" as const;

const id = z.string().trim().min(1).max(200);
const label = z.string().trim().min(1).max(500);
const text = z.string().max(4_000);

const semesterBinding = z.object({
  id,
  name: label,
}).strict();

const sessionBinding = z.object({
  id,
  code: id,
  // Class-scoped stable lessonNumber, never the reorderable timeline index.
  number: z.number().int().min(1).max(1_000),
}).strict();

const classBinding = z.object({
  id,
  code: id,
  name: z.string().trim().max(500),
}).strict();

export const StepClassroomPresetV1Schema = z.object({
  format: z.literal(STEP_CLASSROOM_PRESET_V1),
  transferId: id,
  revision: z.number().int().min(1),
  semester: semesterBinding,
  session: sessionBinding.extend({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    title: label,
  }).strict(),
  class: classBinding,
  materials: z.object({
    knowledgePoints: z.array(text).max(100),
    classroomFocus: z.array(text).max(100),
    homework: z.array(text).max(100),
  }).strict(),
  students: z.array(z.object({
    studentId: id,
    name: label,
    avatarHash: z.string().regex(/^[a-f0-9]{16}$/).optional(),
  }).strict()).min(1).max(60),
}).strict();

/**
 * The result envelope deliberately carries STEP's existing V2 classroom
 * export instead of defining a second score/attendance/observation model.
 * Student Track runs the existing strict parser again before creating a draft.
 */
export const StepClassroomResultV1Schema = z.object({
  format: z.literal(STEP_CLASSROOM_RESULT_V1),
  transferId: id,
  revision: z.number().int().min(1),
  semester: semesterBinding,
  session: sessionBinding,
  class: classBinding,
  stepSessionId: id,
  classroomExport: z.string().min(1).max(2_000_000),
}).strict();

export const StepBridgeReceiptStatusSchema = z.enum([
  "received_pending_action",
  "committed",
  "needs_attention",
]);

export const StepBridgeReceiptV1Schema = z.object({
  format: z.literal(STEP_BRIDGE_RECEIPT_V1),
  transferId: id,
  revision: z.number().int().min(1),
  status: StepBridgeReceiptStatusSchema,
  studentCount: z.number().int().min(0).max(60),
  resultCode: z.string().trim().min(1).max(100).optional(),
}).strict();

export type StepClassroomPresetV1 = z.infer<typeof StepClassroomPresetV1Schema>;
export type StepClassroomResultV1 = z.infer<typeof StepClassroomResultV1Schema>;
export type StepBridgeReceiptV1 = z.infer<typeof StepBridgeReceiptV1Schema>;
export type StepBridgeReceiptStatus = z.infer<typeof StepBridgeReceiptStatusSchema>;
