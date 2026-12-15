import { z } from "zod";
import {
  AssistLevelSchema,
  OutcomeSchema,
  PromptEntrySchema,
  ResponseClassificationSchema,
  SubmissionStatusSchema,
} from "@/lib/contracts/question-bank";

const nonEmptyId = z.string().trim().min(1).max(200);
const isoDateOrDatetime = z.string().trim().min(1).max(64);

export const ComparabilityVerdictSchema = z.enum([
  "direct",
  "partial",
  "not_comparable",
]);
export type ComparabilityVerdict = z.infer<typeof ComparabilityVerdictSchema>;

export const PaperComparabilityInputSchema = z.object({
  materialAId: nonEmptyId.optional(),
  materialBId: nonEmptyId.optional(),
  sessionAId: nonEmptyId.optional(),
  sessionBId: nonEmptyId.optional(),
  questionIdsA: z.array(nonEmptyId).optional(),
  questionIdsB: z.array(nonEmptyId).optional(),
}).strict().superRefine((val, ctx) => {
  const hasSideA = Boolean(val.materialAId || val.sessionAId || (val.questionIdsA && val.questionIdsA.length > 0));
  const hasSideB = Boolean(val.materialBId || val.sessionBId || (val.questionIdsB && val.questionIdsB.length > 0));
  if (!hasSideA) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["materialAId"],
      message: "请提供对比方 A 的材料 ID、课次 ID 或题目 ID 列表",
    });
  }
  if (!hasSideB) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["materialBId"],
      message: "请提供对比方 B 的材料 ID、课次 ID 或题目 ID 列表",
    });
  }
});
export type PaperComparabilityInput = z.input<typeof PaperComparabilityInputSchema>;

export const PaperComparabilityMetricsSchema = z.object({
  overlapQuestionCount: z.number().int().nonnegative(),
  totalQuestionsA: z.number().int().nonnegative(),
  totalQuestionsB: z.number().int().nonnegative(),
  knowledgeOverlapRatio: z.number().finite().min(0).max(1),
  maxScoreA: z.number().finite().nonnegative().nullable(),
  maxScoreB: z.number().finite().nonnegative().nullable(),
  maxScoreDeltaRatio: z.number().finite().nonnegative().nullable(),
  levelsA: z.record(z.string(), z.number().int().nonnegative()),
  levelsB: z.record(z.string(), z.number().int().nonnegative()),
}).strict();
export type PaperComparabilityMetrics = z.infer<typeof PaperComparabilityMetricsSchema>;

export const PaperComparabilityResultDtoSchema = z.object({
  comparable: ComparabilityVerdictSchema,
  reasons: z.array(z.string()),
  metrics: PaperComparabilityMetricsSchema,
}).strict();
export type PaperComparabilityResultDto = z.infer<typeof PaperComparabilityResultDtoSchema>;

export const StudentLongitudinalProfileParamsSchema = z.object({
  semesterId: nonEmptyId.optional(),
  sessionIds: z.array(nonEmptyId).optional(),
  materialIds: z.array(nonEmptyId).optional(),
  dateFrom: isoDateOrDatetime.optional(),
  dateTo: isoDateOrDatetime.optional(),
  includeComparability: z.boolean().optional(),
}).strict();
export type StudentLongitudinalProfileParams = z.input<typeof StudentLongitudinalProfileParamsSchema>;

export const MonthlyExamComparisonInputSchema = z.object({
  semesterId: nonEmptyId.optional(),
  classIds: z.array(nonEmptyId).optional(),
  sessionIds: z.array(nonEmptyId).optional(),
  questionIds: z.array(nonEmptyId).optional(),
  materialId: nonEmptyId.optional(),
}).strict();
export type MonthlyExamComparisonInput = z.input<typeof MonthlyExamComparisonInputSchema>;

export const ProfileCounterExampleSchema = z.object({
  id: nonEmptyId.optional(),
  claim: z.string().trim().min(1).max(2000),
  counterEvidence: z.string().trim().min(1).max(4000),
  questionId: nonEmptyId.nullable().optional(),
  responseId: nonEmptyId.nullable().optional(),
  recordedAt: isoDateOrDatetime,
}).strict();
export type ProfileCounterExample = z.infer<typeof ProfileCounterExampleSchema>;

export const ProfileUnverifiedJudgmentSchema = z.object({
  id: nonEmptyId.optional(),
  hypothesis: z.string().trim().min(1).max(2000),
  verificationStatus: z.enum(["unverified", "needs_evidence", "refuted"]),
  missingEvidence: z.string().trim().min(1).max(2000),
  recordedAt: isoDateOrDatetime,
}).strict();
export type ProfileUnverifiedJudgment = z.infer<typeof ProfileUnverifiedJudgmentSchema>;

export const PendingAgentProposalSchema = z.object({
  schoolProgress: z.string().trim().max(2000).nullable().optional(),
  currentDifficulties: z.array(z.string().trim().min(1).max(1000)).optional(),
  counterExamples: z.array(z.unknown()).optional(),
  unverifiedJudgments: z.array(z.unknown()).optional(),
  updatedNote: z.string().trim().max(4000).nullable().optional(),
  proposedAt: isoDateOrDatetime,
}).strict();
export type PendingAgentProposal = z.infer<typeof PendingAgentProposalSchema>;

export const StudentProfileMemoryPayloadSchema = z.object({
  schoolProgress: z.string().trim().max(2000).nullable(),
  currentDifficulties: z.array(z.string().trim().min(1).max(1000)),
  counterExamples: z.array(ProfileCounterExampleSchema),
  unverifiedJudgments: z.array(ProfileUnverifiedJudgmentSchema),
  updatedNote: z.string().trim().max(4000).nullable().optional(),
  pendingAgentProposal: PendingAgentProposalSchema.nullable().optional(),
}).strict();
export type StudentProfileMemoryPayload = z.infer<typeof StudentProfileMemoryPayloadSchema>;

export const ProfileMemoryTierSchema = z.enum(["semester", "long-term"]);
export type ProfileMemoryTier = z.infer<typeof ProfileMemoryTierSchema>;

export const ProfileMemoryActionSchema = z.enum([
  "upsert_memory",
  "confirm_memory",
  "withdraw_memory",
]);
export type ProfileMemoryAction = z.infer<typeof ProfileMemoryActionSchema>;

export const UpsertStudentProfileMemoryInputSchema = z.object({
  action: ProfileMemoryActionSchema,
  studentId: nonEmptyId,
  semesterKey: z.string().trim().min(1).max(120).optional(),
  semesterId: nonEmptyId.nullable().optional(),
  memoryTier: ProfileMemoryTierSchema.optional(),
  confirmImmediately: z.boolean().optional(),
  schoolProgress: z.string().trim().max(2000).nullable().optional(),
  currentDifficulties: z.array(z.string().trim().min(1).max(1000)).optional(),
  counterExamples: z.array(ProfileCounterExampleSchema).optional(),
  unverifiedJudgments: z.array(ProfileUnverifiedJudgmentSchema).optional(),
  updatedNote: z.string().trim().max(4000).nullable().optional(),
}).strict();
export type UpsertStudentProfileMemoryInput = z.input<typeof UpsertStudentProfileMemoryInputSchema>;

export const ProfileResponseClassificationSchema = ResponseClassificationSchema;
export const ProfileSubmissionStatusSchema = SubmissionStatusSchema;
export const ProfileAssistLevelSchema = AssistLevelSchema;
export const ProfileOutcomeSchema = OutcomeSchema;
export const ProfilePromptEntrySchema = PromptEntrySchema;
