import type {
  AssistLevel,
  Outcome,
  ResponseClassification,
  SubmissionStatus,
} from "@/lib/contracts/question-bank";

export interface DeriveResponseClassificationInput {
  submissionStatus: SubmissionStatus;
  assistLevel: AssistLevel;
  outcome: Outcome;
}

/**
 * Derive the single-round student response classification from submission, assist, and outcome.
 * Prompted correct answers must never be collapsed into independent_correct.
 */
export function deriveResponseClassification(
  input: DeriveResponseClassificationInput,
): ResponseClassification {
  const { submissionStatus, assistLevel, outcome } = input;

  if (submissionStatus === "missing") {
    return "missing";
  }
  if (submissionStatus === "not_assigned") {
    return "unknown";
  }

  if (assistLevel === "prompted" && outcome === "correct") {
    return "prompted_correct";
  }
  if (assistLevel === "independent" && outcome === "correct") {
    return "independent_correct";
  }
  if (assistLevel === "prompted" && (outcome === "wrong" || outcome === "partial")) {
    return "prompted_wrong";
  }
  if (assistLevel === "independent" && (outcome === "wrong" || outcome === "partial")) {
    return "independent_wrong";
  }

  return "unknown";
}

export function isIndependentCorrect(classification: ResponseClassification): boolean {
  return classification === "independent_correct";
}

export function isPromptedCorrect(classification: ResponseClassification): boolean {
  return classification === "prompted_correct";
}

export function isSubmittedResponse(submissionStatus: SubmissionStatus): boolean {
  return submissionStatus === "submitted";
}

export function isAssignedResponse(submissionStatus: SubmissionStatus): boolean {
  return submissionStatus !== "not_assigned";
}

/**
 * Normalize assistLevel when prompt entries are recorded so prompted answers
 * cannot accidentally remain marked as independent.
 */
export function normalizeAssistLevel(
  assistLevel: AssistLevel,
  prompts: readonly unknown[],
): AssistLevel {
  if (prompts.length > 0) {
    return "prompted";
  }
  return assistLevel;
}
