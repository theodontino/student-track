import { z } from "zod";
import {
  AssistLevelSchema,
  OutcomeSchema,
  PromptEntrySchema,
  QuestionChangeKindSchema,
  QuestionCreatedBySchema,
  SubmissionStatusSchema,
} from "@/lib/contracts/question-bank";

const nonEmptyId = z.string().trim().min(1).max(200);
const pageNumberSchema = z.number().int().positive().max(500);

export const PaperIntakeBatchStatusSchema = z.enum([
  "open",
  "split_partial",
  "split_complete",
  "archived",
]);
export type PaperIntakeBatchStatus = z.infer<typeof PaperIntakeBatchStatusSchema>;

export const PaperReceiptStatusSchema = z.enum([
  "received",
  "missing_pages",
  "blurry",
  "unclaimed",
  "missing_paper",
]);
export type PaperReceiptStatus = z.infer<typeof PaperReceiptStatusSchema>;

export const CreatePaperReceiptInputSchema = z.object({
  studentId: nonEmptyId.nullable().optional(),
  claimedName: z.string().trim().min(1).max(120).nullable().optional(),
  status: PaperReceiptStatusSchema,
  fileBase64: z.string().min(1).optional(),
  fileMimeType: z.string().trim().min(1).max(120).optional(),
  fileAssetId: nonEmptyId.nullable().optional(),
  expectedPages: pageNumberSchema.nullable().optional(),
  receivedPages: z.array(pageNumberSchema).default([]),
  missingPages: z.array(pageNumberSchema).default([]),
  issueNote: z.string().trim().max(1000).nullable().optional(),
}).strict().superRefine((val, ctx) => {
  if (val.fileBase64 && !val.fileMimeType) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fileMimeType"],
      message: "上传试卷原件时必须提供 fileMimeType",
    });
  }
  if (val.fileBase64 && val.fileAssetId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fileAssetId"],
      message: "不能同时提供 fileBase64 与 fileAssetId",
    });
  }
  if (val.status === "unclaimed" && val.studentId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["studentId"],
      message: "unclaimed 试卷尚未认领，不能绑定 studentId",
    });
  }
  if (val.status !== "unclaimed" && !val.studentId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["studentId"],
      message: `${val.status} 收件记录必须提供 studentId`,
    });
  }
});
export type CreatePaperReceiptInput = z.input<typeof CreatePaperReceiptInputSchema>;

export const CreatePaperIntakeBatchInputSchema = z.object({
  idempotencyKey: nonEmptyId,
  title: z.string().trim().min(1).max(200),
  sourceMaterialId: nonEmptyId,
  classId: nonEmptyId.nullable().optional(),
  sessionId: nonEmptyId.nullable().optional(),
  expectedPages: pageNumberSchema.nullable().optional(),
  receipts: z.array(CreatePaperReceiptInputSchema).default([]),
  createdBy: z.string().trim().min(1).max(120).default("teacher"),
}).strict();
export type CreatePaperIntakeBatchInput = z.input<typeof CreatePaperIntakeBatchInputSchema>;

export const UpdatePaperIntakeReceiptItemSchema = z.object({
  receiptId: nonEmptyId,
  studentId: nonEmptyId.nullable().optional(),
  claimedName: z.string().trim().min(1).max(120).nullable().optional(),
  status: PaperReceiptStatusSchema.optional(),
  expectedPages: pageNumberSchema.nullable().optional(),
  receivedPages: z.array(pageNumberSchema).optional(),
  missingPages: z.array(pageNumberSchema).optional(),
  issueNote: z.string().trim().max(1000).nullable().optional(),
  fileAssetId: nonEmptyId.nullable().optional(),
  fileBase64: z.string().min(1).optional(),
  fileMimeType: z.string().trim().min(1).max(120).optional(),
}).strict().superRefine((val, ctx) => {
  if (val.fileBase64 && !val.fileMimeType) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fileMimeType"],
      message: "上传补页文件时必须提供 fileMimeType",
    });
  }
  if (val.fileBase64 && val.fileAssetId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fileAssetId"],
      message: "不能同时提供 fileBase64 与 fileAssetId",
    });
  }
});

export const UpdatePaperIntakeReceiptsInputSchema = z.object({
  updates: z.array(UpdatePaperIntakeReceiptItemSchema).min(1),
}).strict();
export type UpdatePaperIntakeReceiptsInput = z.input<typeof UpdatePaperIntakeReceiptsInputSchema>;

export const SplitPaperBatchInputSchema = z.object({
  subject: z.string().trim().min(1).max(60).optional(),
  level: z.string().trim().min(1).max(60).optional(),
  createdBy: QuestionCreatedBySchema.optional(),
  maxScoreByQuestionNo: z.record(z.string(), z.number().finite().nonnegative()).optional(),
}).strict();
export type SplitPaperBatchInput = z.input<typeof SplitPaperBatchInputSchema>;

export const BatchCorrectQuestionItemSchema = z.object({
  questionId: nonEmptyId,
  expectedVersionId: nonEmptyId,
  changeKind: QuestionChangeKindSchema.exclude(["initial_capture"]).default("ocr_correction"),
  stemText: z.string().optional(),
  sharedStemText: z.string().nullable().optional(),
  options: z.array(z.string()).optional(),
  answerText: z.string().nullable().optional(),
  analysisText: z.string().nullable().optional(),
  changeNote: z.string().max(1000).nullable().optional(),
}).strict();

export const BatchCorrectSplitQuestionsInputSchema = z.object({
  corrections: z.array(BatchCorrectQuestionItemSchema).min(1),
  createdBy: QuestionCreatedBySchema.default("teacher"),
}).strict();
export type BatchCorrectSplitQuestionsInput = z.input<typeof BatchCorrectSplitQuestionsInputSchema>;

export const ArchiveBatchStudentResponseItemSchema = z.object({
  questionNo: z.string().trim().min(1).max(60).optional(),
  questionId: nonEmptyId.optional(),
  submissionStatus: SubmissionStatusSchema,
  assistLevel: AssistLevelSchema.default("unknown"),
  outcome: OutcomeSchema.default("ungraded"),
  initialAnswerText: z.string().max(10_000).nullable().optional(),
  revisedAnswerText: z.string().max(10_000).nullable().optional(),
  prompts: z.array(PromptEntrySchema).default([]),
  score: z.number().finite().nullable().optional(),
  maxScore: z.number().finite().nonnegative().nullable().optional(),
  teacherComment: z.string().max(10_000).nullable().optional(),
  initialImageAssetId: nonEmptyId.nullable().optional(),
}).strict().refine((item) => Boolean(item.questionNo || item.questionId), {
  message: "每条作答必须提供 questionNo 或 questionId",
});

export const ArchiveBatchResponsesInputSchema = z.object({
  occurredAt: z.string().trim().min(1).max(64).optional(),
  sessionId: nonEmptyId.nullable().optional(),
  items: z.array(z.object({
    studentId: nonEmptyId,
    receiptId: nonEmptyId.optional(),
    responses: z.array(ArchiveBatchStudentResponseItemSchema).min(1),
  }).strict()).min(1),
}).strict();
export type ArchiveBatchResponsesInput = z.input<typeof ArchiveBatchResponsesInputSchema>;

export interface PaperReceiptCountsDto {
  received: number;
  missing_pages: number;
  blurry: number;
  unclaimed: number;
  missing_paper: number;
  total: number;
}

export interface StudentPaperReceiptDto {
  id: string;
  batchId: string;
  studentId: string | null;
  studentName: string | null;
  claimedName: string | null;
  status: PaperReceiptStatus;
  fileAssetId: string | null;
  expectedPages: number | null;
  receivedPages: number[];
  missingPages: number[];
  issueNote: string | null;
  archivedResponseCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SplitCheckpointSlotDto {
  questionNo: string;
  questionId: string;
  questionVersionId: string;
  appearanceId: string;
  sharedStemText: string | null;
}

export interface SplitFailedSlotDto {
  questionNo: string;
  reason: string;
  draftId: string | null;
}

export interface SplitCheckpointSummaryDto {
  totalSlots: number;
  completedSlots: Record<string, SplitCheckpointSlotDto>;
  failedSlots: Record<string, SplitFailedSlotDto>;
  questionIds: string[];
  isComplete: boolean;
}

export interface SplitQuestionSummaryDto {
  questionNo: string;
  questionId: string;
  currentVersionId: string;
  appearanceId: string;
  versionNumber: number;
  sharedStemText: string | null;
  stemText: string;
  options: string[];
  answerText: string | null;
  analysisText: string | null;
}

export interface PaperIntakeBatchSummaryDto {
  id: string;
  idempotencyKey: string;
  title: string;
  sourceMaterialId: string;
  sourceMaterialTitle: string;
  classId: string | null;
  className: string | null;
  sessionId: string | null;
  status: PaperIntakeBatchStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperIntakeLedgerDto {
  batch: PaperIntakeBatchSummaryDto;
  counts: PaperReceiptCountsDto;
  receipts: StudentPaperReceiptDto[];
  receiptsByStatus: Record<PaperReceiptStatus, StudentPaperReceiptDto[]>;
  splitCheckpoint: SplitCheckpointSummaryDto;
  splitQuestions: SplitQuestionSummaryDto[];
}
