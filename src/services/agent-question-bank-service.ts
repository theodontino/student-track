import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { decodeBase64Strict } from "@/lib/question-bank/route-helpers";
import { prisma } from "@/lib/prisma";
import {
  StudentAnswerLeakError,
  addQuestionAnnotation,
  batchAnnotateQuestions,
  captureQuestionFromMaterial,
  confirmQuestionCaptureRegions,
  ingestSourceMaterial,
  listQuestionAnnotations,
  reviseQuestionVersion,
} from "@/services/question-capture-service";
import {
  buildQuestionResponseMatrix,
  createReportSelectionSnapshot,
  resolveReportSelectionSnapshot,
} from "@/services/question-matrix-service";
import {
  batchEditQuestionAnnotations,
  createAdaptedQuestion,
  findDuplicateQuestionCandidates,
  getQuestionLineage,
  resolveDuplicateCandidate,
} from "@/services/question-maintenance-service";
import {
  getQuestionDetail,
  getSessionQuestionShortlist,
  queryQuestions,
  recordQuestionResponses,
  removeShortlistedQuestion,
  reorderSessionShortlist,
  replaceShortlistedQuestion,
  shortlistQuestionForSession,
} from "@/services/question-response-service";
import {
  archiveBatchStudentResponses,
  createPaperIntakeBatch,
  getPaperIntakeLedger,
  splitPaperIntakeBatch,
} from "@/services/paper-batch-intake-service";
import {
  compareMonthlyExamAcrossClasses,
  evaluatePaperComparability,
  getStudentLongitudinalProfile,
  getStudentProfileMemory,
  upsertStudentProfileMemory,
} from "@/services/student-profile-analytics-service";
import {
  buildClassCapabilityComparisonReport,
  buildObservationCoverageReport,
  buildQuestionUsageHistoryReport,
  buildStudentLongitudinalReport,
  createSavedReportView,
  exportStampedReport,
  listSavedReportViews,
  resolveSavedReportView,
} from "@/services/fixed-reports-service";
import type { FixedReportFilters } from "@/lib/contracts/fixed-reports";
import { ServiceError } from "@/services/service-error";

export type QuestionBankAgentOperation = Extract<
  AgentOperation,
  {
    operation:
      | "ingest_source_material"
      | "capture_question"
      | "confirm_capture_region"
      | "revise_question_version"
      | "annotate_question"
      | "batch_annotate_questions"
      | "list_question_annotations"
      | "record_question_responses"
      | "query_questions"
      | "get_question_detail"
      | "shortlist_question"
      | "get_session_shortlist"
      | "remove_shortlist_item"
      | "reorder_shortlist"
      | "replace_shortlist_item"
      | "get_question_matrix"
      | "create_report_selection"
      | "resolve_report_selection"
      | "find_duplicate_questions"
      | "resolve_duplicate_question"
      | "create_adapted_question"
      | "get_question_lineage"
      | "batch_edit_annotations"
      | "create_paper_intake_batch"
      | "get_paper_intake_ledger"
      | "split_paper_intake_batch"
      | "archive_batch_responses"
      | "get_student_profile_analytics"
      | "upsert_student_profile_memory"
      | "get_fixed_report"
      | "manage_saved_report_view";
  }
>;

function completed(operation: QuestionBankAgentOperation["operation"], resource: unknown, next: string[]) {
  return { operation, state: "completed" as const, resource, next, retryable: false };
}

async function audit(operation: string, targetType: string, targetId: string) {
  await prisma.systemLog.create({
    data: { action: `agent.${operation}`, targetType, targetId, detail: JSON.stringify({ origin: "agent" }) },
  }).catch(() => undefined);
}

function mapError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof StudentAnswerLeakError) {
    throw new ApiError(error.message, 400, "invalid_request", false, { markers: error.markers });
  }
  if (error instanceof ServiceError) {
    const code = error.status === 404
      ? "not_found"
      : error.status === 409
        ? "conflict"
        : "invalid_request";
    throw new ApiError(error.message, error.status, code, false);
  }
  if (error instanceof Error) {
    const msg = error.message;
    if (/not found|不存在/i.test(msg)) throw new ApiError(msg, 404, "not_found", false);
    if (/cannot confirm|status/i.test(msg)) throw new ApiError(msg, 409, "conflict", false);
    throw new ApiError(msg, 400, "invalid_request", false);
  }
  throw error;
}

export async function runAgentQuestionBankOperation(input: QuestionBankAgentOperation) {
  try {
    switch (input.operation) {
      case "ingest_source_material": {
        const buffer = decodeBase64Strict(input.contentBase64, "contentBase64");
        const pageImages = input.pageImagesBase64?.map((item, idx) =>
          decodeBase64Strict(item, `pageImagesBase64[${idx}]`),
        );
        const result = await ingestSourceMaterial({
          title: input.title,
          sourceKind: input.sourceKind,
          mimeType: input.mimeType,
          buffer,
          pageImages,
          originNote: input.originNote,
          usageScope: input.usageScope,
        });
        await audit(input.operation, "SourceMaterial", result.material.id);
        return completed(input.operation, result, ["capture_question"]);
      }

      case "capture_question": {
        const result = await captureQuestionFromMaterial({
          materialId: input.materialId,
          questionNo: input.questionNo,
          region: input.region,
          regions: input.regions,
          forceManualRegion: input.forceManualRegion,
          targetQuestionId: input.targetQuestionId,
          subject: input.subject,
          level: input.level,
          sectionTitle: input.sectionTitle,
          maxScore: input.maxScore,
          sharedStemOverride: input.sharedStemOverride,
          stemOverride: input.stemOverride,
          optionsOverride: input.optionsOverride,
          answerOverride: input.answerOverride,
          analysisOverride: input.analysisOverride,
          diagramAssetIds: input.diagramAssetIds,
          createdBy: "agent",
        });
        if (result.status === "needs_manual_region") {
          return {
            operation: input.operation,
            state: "needs_attention" as const,
            resource: result,
            next: ["ingest_source_material", "confirm_capture_region"],
            retryable: false,
          };
        }
        await audit(input.operation, "Question", result.question.id);
        return completed(input.operation, result, [
          "record_question_responses",
          "get_question_detail",
          "shortlist_question",
        ]);
      }

      case "confirm_capture_region": {
        const result = await confirmQuestionCaptureRegions({
          draftId: input.draftId,
          regions: input.regions,
          questionNo: input.questionNo,
          overrides: input.overrides,
          createdBy: "agent",
        });
        if (result.status !== "captured") return { operation: input.operation, state: "needs_attention" as const,
          resource: result, next: ["ingest_source_material", "confirm_capture_region"], retryable: false };
        await audit(input.operation, "Question", result.question.id);
        return completed(input.operation, result, ["record_question_responses", "get_question_detail", "shortlist_question"]);
      }

      case "revise_question_version": {
        const result = await reviseQuestionVersion({
          expectedVersionId: input.expectedVersionId,
          questionId: input.questionId,
          changeKind: input.changeKind,
          stemText: input.stemText,
          sharedStemText: input.sharedStemText,
          options: input.options,
          answerText: input.answerText,
          analysisText: input.analysisText,
          analysisStatus: input.analysisStatus,
          originalImageAssetId: input.originalImageAssetId,
          diagramAssetIds: input.diagramAssetIds,
          changeNote: input.changeNote,
          createdBy: "agent",
        });
        await audit(input.operation, "Question", result.question.id);
        return completed(input.operation, result, ["get_question_detail", "query_questions"]);
      }

      case "annotate_question": {
        const annotation = await addQuestionAnnotation({
          questionId: input.questionId,
          questionVersionId: input.questionVersionId,
          dimension: input.dimension,
          tag: input.tag,
          description: input.description,
          evidence: input.evidence,
          targetPart: input.targetPart,
          source: "ai",
          supersedesId: input.supersedesId,
        });
        await audit(input.operation, "QuestionAnnotation", annotation.id);
        return completed(input.operation, { annotation }, [
          "list_question_annotations",
          "query_questions",
        ]);
      }

      case "batch_annotate_questions": {
        const result = await batchAnnotateQuestions(input.items);
        if (result.summary.createdCount > 0) {
          await audit(input.operation, "QuestionAnnotation", result.receipts[0]?.annotationId ?? "batch");
        }
        return completed(input.operation, result, [
          "list_question_annotations",
          "query_questions",
        ]);
      }

      case "list_question_annotations": {
        const result = await listQuestionAnnotations({
          questionId: input.questionId,
          dimension: input.dimension,
          source: input.source,
          activeOnly: input.activeOnly,
        });
        return completed(input.operation, result, [
          "annotate_question",
          "query_questions",
        ]);
      }

      case "record_question_responses": {
        const mappedItems = input.items.map((item, idx) => {
          const { initialImageBase64, revisedImageBase64, ...rest } = item;
          return {
            ...rest,
            ...(initialImageBase64
              ? { initialImageBuffer: decodeBase64Strict(initialImageBase64, `items[${idx}].initialImageBase64`) }
              : {}),
            ...(revisedImageBase64
              ? { revisedImageBuffer: decodeBase64Strict(revisedImageBase64, `items[${idx}].revisedImageBase64`) }
              : {}),
          };
        });
        const receipts = await recordQuestionResponses(mappedItems);
        const createdCount = receipts.filter((r) => r.status === "created").length;
        const deduplicatedCount = receipts.filter((r) => r.status === "deduplicated").length;
        const conflictCount = receipts.filter(r => r.status === "conflict").length;
        const errorCount = conflictCount + receipts.filter((r) => r.status === "error").length;
        if (createdCount > 0) {
          await audit(input.operation, "StudentQuestionResponse", receipts[0]?.responseId ?? "batch");
        }
        const state = errorCount === 0
          ? "completed" as const
          : createdCount + deduplicatedCount > 0
            ? "needs_attention" as const
            : "blocked" as const;
        return {
          operation: input.operation,
          state,
          resource: {
            receipts,
            summary: { total: receipts.length, createdCount, deduplicatedCount, conflictCount, errorCount },
          },
          next: ["query_questions", "get_question_detail", "get_question_matrix"],
          retryable: false,
        };
      }

      case "query_questions": {
        const { operation: _op, ...filters } = input;
        const hasResponseEvidenceFilter = Boolean(
          input.classId
          || input.classIds?.length
          || input.studentId
          || input.studentIds?.length
          || input.sessionId
          || input.sessionIds?.length
          || input.classification
          || input.classifications?.length
          || input.hasPromptedCorrect
          || input.dateFrom
          || input.dateTo
          || input.includeResponses,
        );
        const effectiveDetailLevel = input.detailLevel !== undefined
          ? input.detailLevel
          : (hasResponseEvidenceFilter ? undefined : "L1");
        const result = await queryQuestions({
          ...filters,
          ...(effectiveDetailLevel !== undefined ? { detailLevel: effectiveDetailLevel } : {}),
        });
        return completed(input.operation, result, [
          "get_question_detail",
          "shortlist_question",
          "get_question_matrix",
        ]);
      }

      case "get_question_detail": {
        const detail = await getQuestionDetail(input.questionId, {
          detailLevel: input.detailLevel,
          includeResponses: input.includeResponses,
          includeAnswerAnalysis: input.includeAnswerAnalysis,
          includeVersionHistory: input.includeVersionHistory,
        });
        return completed(input.operation, detail, [
          "revise_question_version",
          "record_question_responses",
          "shortlist_question",
        ]);
      }

      case "shortlist_question": {
        const result = await shortlistQuestionForSession({
          targetSessionId: input.targetSessionId,
          questionId: input.questionId,
          pinnedVersionId: input.pinnedVersionId,
          selectionReason: input.selectionReason,
          selectionSourceRef: input.selectionSourceRef,
          studentIds: input.studentIds,
        });
        await audit(input.operation, "LessonQuestionShortlistItem", result.item.id);
        return completed(input.operation, result, ["get_session_shortlist", "remove_shortlist_item"]);
      }

      case "get_session_shortlist": {
        const result = await getSessionQuestionShortlist(input.targetSessionId);
        return completed(input.operation, result, ["shortlist_question", "remove_shortlist_item"]);
      }

      case "remove_shortlist_item": {
        const item = await removeShortlistedQuestion({
          targetSessionId: input.targetSessionId,
          questionId: input.questionId,
        });
        await audit(input.operation, "LessonQuestionShortlistItem", item.id);
        return completed(input.operation, { item }, ["get_session_shortlist"]);
      }

      case "reorder_shortlist": {
        const shortlist = await reorderSessionShortlist({
          targetSessionId: input.targetSessionId,
          orderedQuestionIds: input.orderedQuestionIds,
        });
        await audit(input.operation, "LessonQuestionShortlistItem", input.targetSessionId);
        return completed(input.operation, shortlist, ["get_session_shortlist", "replace_shortlist_item"]);
      }

      case "replace_shortlist_item": {
        const shortlist = await replaceShortlistedQuestion({
          targetSessionId: input.targetSessionId,
          removeQuestionId: input.removeQuestionId,
          newQuestionId: input.newQuestionId,
          pinnedVersionId: input.pinnedVersionId,
          selectionReason: input.selectionReason,
          selectionSourceRef: input.selectionSourceRef,
        });
        await audit(input.operation, "LessonQuestionShortlistItem", input.targetSessionId);
        return completed(input.operation, shortlist, ["get_session_shortlist", "reorder_shortlist"]);
      }

      case "get_question_matrix": {
        const { operation: _op, ...params } = input;
        const matrix = await buildQuestionResponseMatrix(params);
        return completed(input.operation, matrix, ["create_report_selection", "get_question_detail"]);
      }

      case "create_report_selection": {
        const selection = await createReportSelectionSnapshot({
          reportKind: input.reportKind,
          filters: input.filters,
          selectedStudentIds: input.selectedStudentIds,
          selectedQuestionIds: input.selectedQuestionIds,
          denominatorMode: input.denominatorMode,
        });
        await audit(input.operation, "ReportSelectionSnapshot", selection.selectionId);
        return completed(input.operation, selection, ["resolve_report_selection", "shortlist_question"]);
      }

      case "resolve_report_selection": {
        const resolved = await resolveReportSelectionSnapshot(input.selectionId);
        return completed(input.operation, resolved, ["get_question_detail", "shortlist_question"]);
      }

      case "find_duplicate_questions": {
        const result = await findDuplicateQuestionCandidates({
          questionId: input.questionId,
          materialId: input.materialId,
          minSimilarity: input.minSimilarity,
          limit: input.limit,
        });
        return completed(input.operation, result, ["resolve_duplicate_question", "get_question_detail"]);
      }

      case "resolve_duplicate_question": {
        const result = await resolveDuplicateCandidate({
          keepQuestionId: input.keepQuestionId,
          mergeQuestionId: input.mergeQuestionId,
          decision: input.decision,
          teacherConfirmed: input.teacherConfirmed,
          actor: "agent",
          note: input.note,
        });
        await audit(input.operation, "Question", input.keepQuestionId);
        return completed(input.operation, result, [
          "find_duplicate_questions",
          "get_question_detail",
          "get_question_lineage",
        ]);
      }

      case "create_adapted_question": {
        const result = await createAdaptedQuestion({
          parentQuestionId: input.parentQuestionId,
          stemText: input.stemText,
          sharedStemText: input.sharedStemText,
          options: input.options,
          answerText: input.answerText,
          analysisText: input.analysisText,
          changeNote: input.changeNote,
          level: input.level,
        });
        await audit(input.operation, "Question", result.question.id);
        return completed(input.operation, result, ["get_question_lineage", "get_question_detail"]);
      }

      case "get_question_lineage": {
        const result = await getQuestionLineage(input.questionId);
        return completed(input.operation, result, [
          "get_question_detail",
          "create_adapted_question",
          "shortlist_question",
        ]);
      }

      case "batch_edit_annotations": {
        const result = await batchEditQuestionAnnotations({
          questionIds: input.questionIds,
          questionVersionId: input.questionVersionId,
          addAnnotations: input.addAnnotations,
          deactivateTags: input.deactivateTags,
          source: "ai",
        });
        await audit(input.operation, "QuestionAnnotation", input.questionIds[0] ?? "batch");
        return completed(input.operation, result, ["list_question_annotations", "query_questions"]);
      }

      case "create_paper_intake_batch": {
        const result = await createPaperIntakeBatch({
          idempotencyKey: input.idempotencyKey,
          title: input.title,
          sourceMaterialId: input.sourceMaterialId,
          classId: input.classId,
          sessionId: input.sessionId,
          expectedPages: input.expectedPages,
          receipts: input.receipts,
          createdBy: "agent",
        });
        await audit(input.operation, "PaperIntakeBatch", result.ledger.batch.id);
        return completed(input.operation, result, [
          "get_paper_intake_ledger",
          "split_paper_intake_batch",
        ]);
      }

      case "get_paper_intake_ledger": {
        const ledger = await getPaperIntakeLedger(input.batchId);
        return completed(input.operation, ledger, [
          "split_paper_intake_batch",
          "archive_batch_responses",
        ]);
      }

      case "split_paper_intake_batch": {
        const result = await splitPaperIntakeBatch(input.batchId, {
          subject: input.subject,
          level: input.level,
          createdBy: "agent",
          maxScoreByQuestionNo: input.maxScoreByQuestionNo,
        });
        await audit(input.operation, "PaperIntakeBatch", input.batchId);
        if (result.failedCount > 0) {
          return {
            operation: input.operation,
            state: "needs_attention" as const,
            resource: result,
            next: ["get_paper_intake_ledger", "confirm_capture_region", "split_paper_intake_batch"],
            retryable: false,
          };
        }
        return completed(input.operation, result, [
          "get_paper_intake_ledger",
          "archive_batch_responses",
        ]);
      }

      case "archive_batch_responses": {
        const result = await archiveBatchStudentResponses(input.batchId, {
          occurredAt: input.occurredAt,
          sessionId: input.sessionId,
          items: input.items,
        });
        if (result.summary.createdCount > 0 || result.archivedStudentCount > 0) {
          await audit(input.operation, "PaperIntakeBatch", input.batchId);
        }
        if (result.callStatus === "failed") {
          return {
            operation: input.operation,
            state: "blocked" as const,
            resource: result,
            next: ["get_paper_intake_ledger", "query_questions"],
            retryable: false,
          };
        }
        if (
          result.callStatus === "partial"
          || !result.batchComplete
          || result.skippedStudents.length > 0
          || (result.summary.errorCount + result.summary.conflictCount) > 0
        ) {
          return {
            operation: input.operation,
            state: "needs_attention" as const,
            resource: result,
            next: ["get_paper_intake_ledger", "query_questions"],
            retryable: false,
          };
        }
        return completed(input.operation, result, [
          "get_paper_intake_ledger",
          "query_questions",
          "get_question_matrix",
        ]);
      }

      case "get_student_profile_analytics": {
        const mode = input.mode ?? (
          input.materialAId || input.sessionAId || input.questionIdsA?.length
            ? "comparability"
            : input.studentId
              ? "profile"
              : "class_comparison"
        );
        if (mode === "profile") {
          if (!input.studentId) {
            throw new ApiError("mode='profile' 时必须提供 studentId", 400, "invalid_request", false);
          }
          const [profile, memory] = await Promise.all([
            getStudentLongitudinalProfile(input.studentId, {
              semesterId: input.semesterId,
              sessionIds: input.sessionIds,
              materialIds: input.materialIds,
              dateFrom: input.dateFrom,
              dateTo: input.dateTo,
              includeComparability: input.includeComparability,
            }),
            getStudentProfileMemory(
              input.studentId,
              input.semesterKey ?? "current",
              input.memoryTier ?? "semester",
            ),
          ]);
          return completed(input.operation, { mode, profile, memory }, [
            "upsert_student_profile_memory",
            "get_fixed_report",
          ]);
        }
        if (mode === "class_comparison") {
          const comparison = await compareMonthlyExamAcrossClasses({
            semesterId: input.semesterId,
            classIds: input.classIds,
            sessionIds: input.sessionIds,
            questionIds: input.questionIds,
            materialId: input.materialId,
          });
          return completed(input.operation, { mode, comparison }, [
            "get_fixed_report",
            "get_student_profile_analytics",
          ]);
        }
        const comparability = await evaluatePaperComparability({
          materialAId: input.materialAId,
          materialBId: input.materialBId,
          sessionAId: input.sessionAId,
          sessionBId: input.sessionBId,
          questionIdsA: input.questionIdsA,
          questionIdsB: input.questionIdsB,
        });
        return completed(input.operation, { mode, comparability }, [
          "get_student_profile_analytics",
          "get_fixed_report",
        ]);
      }

      case "upsert_student_profile_memory": {
        const result = await upsertStudentProfileMemory(
          {
            action: "upsert_memory",
            studentId: input.studentId,
            semesterKey: input.semesterKey,
            semesterId: input.semesterId,
            memoryTier: input.memoryTier,
            schoolProgress: input.schoolProgress,
            currentDifficulties: input.currentDifficulties,
            counterExamples: input.counterExamples,
            unverifiedJudgments: input.unverifiedJudgments,
            updatedNote: input.updatedNote,
          },
          "agent",
        );
        await audit(input.operation, "TeachingMemory", result.memory.id);
        return completed(input.operation, result, ["get_student_profile_analytics"]);
      }

      case "get_fixed_report": {
        const mergedFilters: FixedReportFilters = {
          ...(input.filters ?? {}),
          ...(input.semesterId !== undefined ? { semesterId: input.semesterId } : {}),
          ...(input.classIds !== undefined ? { classIds: input.classIds } : {}),
          ...(input.studentIds !== undefined ? { studentIds: input.studentIds } : {}),
          ...(input.questionIds !== undefined ? { questionIds: input.questionIds } : {}),
          ...(input.sessionIds !== undefined ? { sessionIds: input.sessionIds } : {}),
          ...(input.dateFrom !== undefined ? { dateFrom: input.dateFrom } : {}),
          ...(input.dateTo !== undefined ? { dateTo: input.dateTo } : {}),
          ...(input.denominatorMode !== undefined ? { denominatorMode: input.denominatorMode } : {}),
        };
        if (input.format) {
          const exported = await exportStampedReport({
            reportKind: input.reportKind,
            format: input.format,
            ...(input.viewId ? { viewId: input.viewId } : { filters: mergedFilters }),
          });
          return completed(input.operation, exported, ["manage_saved_report_view", "get_fixed_report"]);
        }
        const report = input.reportKind === "student_longitudinal"
          ? await buildStudentLongitudinalReport(mergedFilters)
          : input.reportKind === "class_capability_comparison"
            ? await buildClassCapabilityComparisonReport(mergedFilters)
            : input.reportKind === "observation_coverage"
              ? await buildObservationCoverageReport(mergedFilters)
              : await buildQuestionUsageHistoryReport(mergedFilters);
        return completed(input.operation, report, ["manage_saved_report_view", "get_fixed_report"]);
      }

      case "manage_saved_report_view": {
        if (input.action === "list") {
          const items = await listSavedReportViews(input.reportKind);
          return completed(input.operation, { items }, ["manage_saved_report_view", "get_fixed_report"]);
        }
        if (input.action === "create") {
          if (!input.name) {
            throw new ApiError("创建收藏视图必须提供 name", 400, "invalid_request", false);
          }
          if (!input.reportKind) {
            throw new ApiError("创建收藏视图必须提供 reportKind", 400, "invalid_request", false);
          }
          if (!input.viewMode) {
            throw new ApiError("创建收藏视图必须提供 viewMode", 400, "invalid_request", false);
          }
          const created = await createSavedReportView({
            name: input.name,
            reportKind: input.reportKind,
            viewMode: input.viewMode,
            filters: input.filters,
            denominatorMode: input.denominatorMode,
            selectionSnapshotId: input.selectionSnapshotId,
            createdBy: "agent",
          });
          await audit(input.operation, "SavedReportView", created.id);
          return completed(input.operation, created, ["manage_saved_report_view", "get_fixed_report"]);
        }
        if (!input.viewId) {
          throw new ApiError("解析收藏视图必须提供 viewId", 400, "invalid_request", false);
        }
        const resolved = await resolveSavedReportView(input.viewId);
        return completed(input.operation, resolved, ["get_fixed_report", "manage_saved_report_view"]);
      }
    }
  } catch (error) {
    mapError(error);
  }
}
