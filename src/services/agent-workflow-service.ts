import {readRecordingChunk,submitRecordingAnalysis} from "./recording-analysis";
import {annotationGuide,readAnnotationBatch,proposeTags,lookupTerms,proposeRelations} from "./tag-proposals";
import {compareBudget} from "./bank-planning";
import {teachingOutline} from "./teaching-documents";
import {researchBank} from "./question-network";
import {researchContext} from "./research-context";
import {skillOperation} from "./skill-runs";
import {resolveMetricSelection} from "./b4-ui/metric-selections";
import { traceOperation } from "./b4-ui/operation-trace";
import { executeApprovedBatch } from "./evaluation/formal-approval-service";
import { runRegisteredB4ReportQuery } from "./b4-ui/report-query-registry";
import { renderReportDefinitionToMarkdown } from "./b4-ui/agent-host-adapter";
import { evaluateFormalSource,listProductionSources } from "@/services/evaluation/formal-assessment-service";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";
import { readClassBusinessOverview, listTeachingWork, reviseTeachingWork } from "@/services/evaluation/business-workflows";
import {planLesson} from "@/services/lesson-plan-service";
import {reviewLesson} from "@/services/lesson-review-service";
import {getLessonContext} from "@/services/lesson-context-service";
import { prepareLesson } from "@/services/lesson-preparation-service";
import { createFeedbackGroupIntake } from "@/services/feedback-group-intake-service";
import { runAfterClass } from "@/services/after-class-service";
import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { isBlockingFeedbackIntakeIssue } from "@/lib/feedback-intake-rules";
import { stripFeedbackInternalBoundary } from "@/lib/feedback-text-safety";
import { prisma } from "@/lib/prisma";
import { runAgentAcademicOperation } from "@/services/agent-academic-service";
import { runAgentTeacherTaskOperation } from "@/services/agent-teacher-task-service";
import { runAgentSessionFactOperation } from "@/services/agent-session-fact-service";
import { runAgentDraftOperation } from "@/services/agent-draft-service";
import { runAgentObservationOperation } from "@/services/agent-observation-service";
import { runAgentSessionConfigurationOperation } from "@/services/agent-session-configuration-service";
import { runAgentAcademicMaintenanceOperation } from "@/services/agent-academic-maintenance-service";
import { runAgentRecycleOperation } from "@/services/agent-recycle-service";
import { runAgentGroupLessonOperation } from "@/services/agent-group-lesson-service";
import { runAgentFeedbackReviewOperation } from "@/services/agent-feedback-review-service";
import { createAgentMultiSessionFeedbackPlan } from "@/services/agent-feedback-harness-read-service";
import { runAgentFeedbackPlanHistoryOperation } from "@/services/agent-feedback-plan-history-service";
import { runAgentClassroomMaterialOperation } from "@/services/agent-classroom-material-service";
import { runAgentStudentRosterOperation } from "@/services/agent-student-roster-service";
import { runAgentMediaOperation } from "@/services/agent-media-service";
import { runAgentStepInboxOperation } from "@/services/agent-step-inbox-service";
import { runAgentQuestionBankOperation } from "@/services/agent-question-bank-service";
import { assertFeedbackPlanAvailable } from "@/services/academic-scope-recycle-service";
import type { FeedbackIntakeDecision, FeedbackIntakeIssue } from "@/services/feedback-intake-service";
import {
  createOrGetFeedbackIntakeRun,
  filesFromInbox,
  getFeedbackIntakeRun,
  prepareFeedbackIntakeFromExistingFacts,
  resolveFeedbackIntakeRun,
  type FeedbackIntakeRunView,
} from "@/services/feedback-intake-service";
import {
  continueFeedbackPlanGeneration,
  isFeedbackPlanGenerationRunning,
  pauseFeedbackPlanGeneration,
  retryFeedbackPlanGeneration,
  startFeedbackPlanGeneration,
} from "@/services/feedback-plan-service";

type AgentState = "completed" | "needs_attention" | "blocked";

function response(operation: AgentOperation["operation"], state: AgentState, resource: unknown, next: string[]) {
  return { operation, state, resource, next, retryable: false };
}

function issueCount(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

const PENDING_CLAIM_CODES = new Set([
  "student_mismatch",
  "student_identity_conflict",
  "assessment_needs_match",
  "assessment_student_mismatch",
  "assessment_identity_conflict",
  "step_student_mismatch",
]);

function duplicateNameCandidateIds(issue: FeedbackIntakeIssue): string[] | null {
  const candidates = issue.candidates ?? [];
  if (issue.code === "student_mismatch") {
    if (!issue.rosterHint?.includes("同名") && candidates.length <= 1) return null;
    return candidates.map((candidate) => candidate.id);
  }
  if (issue.code === "assessment_needs_match") {
    const byName = new Map<string, string[]>();
    for (const candidate of candidates) {
      const key = candidate.name.trim();
      byName.set(key, [...(byName.get(key) ?? []), candidate.id]);
    }
    const duplicateIds = [...byName.values()].filter((ids) => ids.length > 1).flat();
    if (!duplicateIds.length && !issue.rosterHint?.includes("同名")) return null;
    return duplicateIds.length ? duplicateIds : candidates.map((candidate) => candidate.id);
  }
  return null;
}

function isolateDuplicateNameClaim(
  issue: FeedbackIntakeIssue,
  requestedStudentIds: Set<string>,
): FeedbackIntakeDecision | null {
  const blockedCandidateIds = duplicateNameCandidateIds(issue);
  if (!blockedCandidateIds || blockedCandidateIds.some((id) => requestedStudentIds.has(id))) return null;
  if (issue.code === "student_mismatch") {
    return { issueId: issue.id, action: "skip_student", ...(issue.sourceName ? { sourceName: issue.sourceName } : {}) };
  }
  if (issue.code === "assessment_needs_match") {
    return {
      issueId: issue.id,
      action: "ignore_source",
      ...(issue.sourceName ? { sourceName: issue.sourceName } : {}),
      ...(issue.sourceId ? { sourceId: issue.sourceId } : {}),
    };
  }
  return null;
}

function intakeSummary(run: FeedbackIntakeRunView) {
  const scope = run.appliedSummary.scopeConfirmation as { classId?: string; studentIds?: string[] } | undefined;
  const isolatedClaims = Array.isArray(run.appliedSummary.pendingClaims)
    ? (run.appliedSummary.pendingClaims as FeedbackIntakeIssue[])
    : [];
  const blockingIssues = run.issues.filter(isBlockingFeedbackIntakeIssue);
  const pendingClaimCount = [...run.issues, ...isolatedClaims]
    .filter((issue, index, list) => list.findIndex((candidate) => candidate.id === issue.id) === index)
    .filter((issue) => issue.stage === "student" || PENDING_CLAIM_CODES.has(issue.code))
    .length;
  return {
    id: run.id,
    sessionCode: run.sessionCode,
    status: run.status,
    sourceCount: run.sourceManifest.length,
    issues: run.issues.map((issue) => ({ id: issue.id, code: issue.code, message: issue.message, severity: issue.severity, stage: issue.stage, studentId: issue.scoreConflict?.studentId ?? issue.assessmentDuplicate?.studentId ?? issue.attendanceConflict?.studentId ?? issue.reportedStudent?.studentId })),
    blockingIssueCount: blockingIssues.length,
    pendingClaimCount,
    ...(isolatedClaims.length ? { pendingClaims: isolatedClaims.map((issue) => ({ id: issue.id, code: issue.code, message: issue.message, stage: issue.stage, sourceName: issue.sourceName, rosterHint: issue.rosterHint, reportedStudent: issue.reportedStudent })) } : {}),
    scope: scope ? { classId: scope.classId, studentIds: scope.studentIds } : null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

async function requireIntake(runId: string) {
  const run = await getFeedbackIntakeRun(runId);
  if (!run) throw new ApiError("反馈材料运行不存在", 404, "not_found", false);
  return run;
}

async function planSummary(planId: string, includeText = false) {
  await assertFeedbackPlanAvailable(planId);
  const plan = await prisma.feedbackPlan.findUnique({
    where: { id: planId },
    select: {
      id: true, status: true, type: true, displayName: true, semesterId: true,
      classId: true, sessionId: true, planRevision: true, generationApproach: true, outputRequirement: true,
      archivedAt: true, structureVersion: true, updatedAt: true,
      items: { select: {
        id: true, studentId: true, status: true, finalTextHash: true,
        generationError: true, approvedAt: true, exportedAt: true,
        student: { select: { name: true } },
        ...(includeText ? { finalText: true } : {}),
      } },
    },
  });
  if (!plan) throw new ApiError("反馈计划不存在", 404, "not_found", false);
  const counts = Object.fromEntries([...new Set(plan.items.map((item) => item.status))].map((status) => [status, plan.items.filter((item) => item.status === status).length]));
  const running = isFeedbackPlanGenerationRunning(planId);
  const failed = plan.items.some((item) => item.status === "generation_failed");
  const reviewNeeded = plan.items.some((item) => ["needs_review", "stale"].includes(item.status));
  const ready = plan.items.some((item) => item.status === "evidence_ready");
  const unavailable = Boolean(plan.archivedAt) || plan.generationApproach === "legacy" || (plan.type !== "class_update" && plan.structureVersion === 1);
  const next = plan.archivedAt ? ["unarchive_plan"]
    : unavailable ? ["teacher_review"]
    : running ? ["get_plan", "pause_generation"]
    : ["queued", "generating", "pause_requested", "paused"].includes(plan.status) ? ["continue_generation"]
    : failed ? ["retry_generation", "get_plan"]
    : ready ? ["get_feedback_items", "start_generation"]
    : reviewNeeded ? ["get_feedback_items", "get_plan_item", "teacher_review"]
    : plan.items.some((item) => item.studentId && ["approved", "exported"].includes(item.status))
      ? ["get_plan", "get_wcg_draft_package"] : ["get_plan"];
  return {
    plan: {
      id: plan.id, status: plan.status, type: plan.type, displayName: plan.displayName,
      semesterId: plan.semesterId, classId: plan.classId, sessionId: plan.sessionId,
      planRevision: plan.planRevision, generationApproach: plan.generationApproach,
      outputRequirement: plan.outputRequirement, archivedAt: plan.archivedAt,
      itemStatusCounts: counts,
      items: plan.items.map((item) => ({
        id: item.id, studentId: item.studentId, studentName: item.student?.name ?? null,
        status: item.status,
        ...(includeText ? { finalText: "finalText" in item && typeof item.finalText === "string" ? stripFeedbackInternalBoundary(item.finalText) : null } : {}),
        finalTextHash: item.finalTextHash, generationError: item.generationError,
        approvedAt: item.approvedAt, exportedAt: item.exportedAt,
      })),
      updatedAt: plan.updatedAt,
    },
    next,
    state: unavailable || failed || reviewNeeded ? "needs_attention" as const : "completed" as const,
  };
}

async function audit(operation: string, targetType: string, targetId: string) {
  await prisma.systemLog.create({
    data: { action: `agent.${operation}`, targetType, targetId, detail: JSON.stringify({ origin: "agent" }) },
  }).catch(() => undefined);
}

export async function runAgentOperation(input: AgentOperation) {
  return traceOperation(input.operation,input,()=>dispatchOperation(input));
}

async function dispatchOperation(input:AgentOperation){
  switch (input.operation) {
    case "read_recording_chunk":return response(input.operation,"completed",await readRecordingChunk(input),[]);
    case "submit_recording_analysis":return response(input.operation,"needs_attention",await submitRecordingAnalysis(input),["get_transcript_workspace"]);
    case "get_annotation_guide":return response(input.operation,"completed",annotationGuide(),["read_annotation_batch"]);
    case "read_annotation_batch":return response(input.operation,"completed",await readAnnotationBatch(input),[]);
    case "find_annotation_terms":return response(input.operation,"completed",await lookupTerms(input),[]);
    case "submit_question_relations":return response(input.operation,"completed",await proposeRelations(input),[]);
    case "submit_annotation_candidates":return response(input.operation,"completed",await proposeTags(input),[]);
    case "compare_question_budget":{const {operation,...scope}=input;return response(operation,"completed",await compareBudget(scope),[])}
    case "get_teaching_outline":return response(input.operation,"completed",await teachingOutline(input),[]);
    case "research_question_bank":return response(input.operation,"completed",await researchBank(input,input.offset,input.limit),["get_question_detail"]);
    case "get_research_context":
    case "get_research_dataset":return response(input.operation,"completed",await researchContext(input),["get_question_matrix","get_question_detail"]);
    case "list_teaching_skills":
    case "compose_teaching_skills":
    case "start_skill_run":
    case "get_skill_run":
    case "step_skill_run": {
      const resource=await skillOperation(input,dispatchOperation);
      const blocked="state" in resource && (resource.state==="blocked"||resource.state==="failed");
      return response(input.operation,blocked?"needs_attention":"completed",resource,[]);
    }
    case "rc_metric_selection":return response(input.operation,"completed",await resolveMetricSelection(input.selectionId),["rc_report"]);
    case "rc_report":{
      const {semesterId,classId,studentId}=input;
      const semester=await prisma.semester.findFirst({where:{id:semesterId,deletedAt:null,classes:{some:{id:classId,deletedAt:null}}}});
      if(!semester)throw new ApiError("报表范围不可用",403,"invalid_request",false);
      const auth=await resolveLocalTeacherB4Authorization(semesterId);
      const report=await runRegisteredB4ReportQuery(studentId?
        {queryId:"b4.pop.student_live",params:{semesterId,classId,studentId,from:semester.startDate,through:semester.endDate}}:
        {queryId:"b4.metrics.overview",params:{semesterId,classIds:[classId]}},auth);
      const text=renderReportDefinitionToMarkdown(report.definition);
      const href="/b4-workspace?"+new URLSearchParams({semesterId,classId,...(studentId?{studentId}:{})});
      return response(input.operation,"completed",{...report,href,summary:text.ok?text.markdown:report.definition.title,
        task:JSON.stringify(input)},["b5_class_overview"]);
    }
    case "rc_execute_approved":{
      const result=await executeApprovedBatch(prisma,{...input,actor:{role:"agent",actorId:"local_agent"}});
      return response(input.operation,result.batch.status==="executed"?"completed":"needs_attention",
        {batchId:result.batch.id,results:result.results,idempotentReplay:result.idempotentReplay},["list_work"]);
    }
    case "rc_evaluate_batch":{
      const access={...await resolveLocalTeacherB4Authorization(input.semesterId),semesterId:input.semesterId};
      const items=[];
      for(const [index,payload] of input.payloads.entries()){
        try{
          const r=await evaluateFormalSource(prisma,payload,access,{role:"agent",actorId:"local_agent"});
          items.push({index,id:r.id,status:r.status});
        }catch{items.push({index,status:"blocked"});}
      }
      return response(input.operation,items.every(i=>i.status==="effective")?"completed":"needs_attention",{items},["b5_evaluation_sources"]);
    }
    case "b5_evaluation_sources": {
      const access={...await resolveLocalTeacherB4Authorization(input.semesterId),semesterId:input.semesterId};
      return response(input.operation,"completed",await listProductionSources(prisma,input.studentId,access),["b5_evaluate_source"]);
    }
    case "b5_evaluate_source": {
      const access={...await resolveLocalTeacherB4Authorization(input.semesterId),semesterId:input.semesterId};
      const result=await evaluateFormalSource(prisma,input.payload,access,{role:"agent",actorId:"local_agent"});
      const safe=JSON.parse(JSON.stringify(result,(_,v)=>typeof v==="bigint"?Number(v):v));
      return response(input.operation,result.status==="effective"?"completed":"needs_attention",safe,["b5_evaluation_sources"]);
    }
    case "b5_class_overview":
      return response(input.operation,"completed",await readClassBusinessOverview(prisma,input.semesterId,input.classId),["b5_student_work"]);
    case "b5_student_work":
      return response(input.operation,"completed",await listTeachingWork(prisma,input.semesterId,input.studentId,input.classId),["b5_propose_intervention"]);
    case "b5_propose_intervention": {
      await listTeachingWork(prisma,input.semesterId,input.studentId,input.classId);
      const {semesterId,studentId,workKey,title,plan,dueAt}=input;
      return response(input.operation,"needs_attention",await reviseTeachingWork(prisma,{semesterId,studentId,workKey,title,plan,
        dueAt:dueAt??null,expectedRevision:0,kind:"intervention",status:"candidate",changeReason:"Agent 提案，尚未审批"},{role:"agent",actorId:"local_agent"}),["b5_student_work"]);
    }
    case "get_lesson_context": {
      const context = await getLessonContext(input);
      return response(input.operation, context.issues.length ? "needs_attention":"completed", context, ["prepare_lesson"]);
    }
    case "plan_lesson": {
      const plan = await planLesson(input);
      return response(input.operation, plan.lesson.issues.length ? "needs_attention":"completed", plan, ["plan_lesson","review_lesson"]);
    }
    case "review_lesson":
      return response(input.operation,"completed",await reviewLesson(input),["record_question_responses","get_lesson_context"]);
    case "prepare_lesson": {
      const draft = await prepareLesson(input);
      return response(input.operation, draft.proposal.issues.length ? "needs_attention" : "completed", draft, ["plan_lesson", "get_question_detail", "shortlist_question", "prepare_lesson"]);
    }
    case "get_feedback_history":
    case "review_feedback_recording":
    case "list_due_commitments":
    case "get_class_rewards":
    case "correct_step_encounter":
    case "get_card_history":
    case "get_collection_status":
    case "record_commitment":
    case "list_commitments":
    case "record_commitment_stage":
    case "save_checkpoint":
    case "list_checkpoints":
    case "get_checkpoint":
    case "preview_reward":
    case "list_rewards":
    case "prepare_wecom_prefill":
    case "list_confirmed_preferences":
      return runAfterClass(input);
  }
  if (input.operation === "ingest_source_material" || input.operation === "capture_question"
    || input.operation === "confirm_capture_region" || input.operation === "revise_question_version"
    || input.operation === "annotate_question" || input.operation === "batch_annotate_questions"
    || input.operation === "list_question_annotations"
    || input.operation === "record_question_responses" || input.operation === "query_questions"
    || input.operation === "get_question_detail" || input.operation === "shortlist_question"
    || input.operation === "get_session_shortlist" || input.operation === "remove_shortlist_item"
    || input.operation === "reorder_shortlist" || input.operation === "replace_shortlist_item"
    || input.operation === "get_question_matrix" || input.operation === "create_report_selection"
    || input.operation === "resolve_report_selection" || input.operation === "find_duplicate_questions"
    || input.operation === "resolve_duplicate_question" || input.operation === "create_adapted_question"
    || input.operation === "get_question_lineage" || input.operation === "batch_edit_annotations"
    || input.operation === "create_paper_intake_batch" || input.operation === "get_paper_intake_ledger"
    || input.operation === "split_paper_intake_batch" || input.operation === "archive_batch_responses"
    || input.operation === "get_student_profile_analytics" || input.operation === "upsert_student_profile_memory"
    || input.operation === "get_fixed_report" || input.operation === "manage_saved_report_view") {
    return runAgentQuestionBankOperation(input);
  }
  if (input.operation === "step_usb_status" || input.operation === "step_usb_pull_and_ingest"
    || input.operation === "step_usb_push_preset" || input.operation === "list_step_inbox_sessions"
    || input.operation === "get_step_session_bundle") {
    return runAgentStepInboxOperation(input);
  }
  if (input.operation === "list_session_recordings" || input.operation === "get_session_recording"
    || input.operation === "process_session_recording" || input.operation === "list_student_photos"
    || input.operation === "review_student_photo" || input.operation === "list_wcg_student_photo_candidates"
    || input.operation === "import_wcg_student_photo") {
    return runAgentMediaOperation(input);
  }
  if (input.operation === "preview_student_roster_import" || input.operation === "commit_student_roster_import") {
    return runAgentStudentRosterOperation(input);
  }
  if (input.operation === "get_student_metric_history" || input.operation === "get_script_library"
    || input.operation === "get_transcript_workspace" || input.operation === "analyze_transcript"
    || input.operation === "save_transcript_edits" || input.operation === "review_transcript_draft"
    || input.operation === "get_teaching_summary" || input.operation === "generate_teaching_summary") {
    return runAgentClassroomMaterialOperation(input);
  }
  if (input.operation === "list_plans" || input.operation === "archive_plan" || input.operation === "unarchive_plan"
    || input.operation === "update_plan_draft" || input.operation === "rename_plan" || input.operation === "clone_plan_draft") {
    return runAgentFeedbackPlanHistoryOperation(input);
  }
  if (input.operation === "get_plan_item" || input.operation === "edit_plan_item" || input.operation === "get_wcg_draft_package"
    || input.operation === "get_feedback_items" || input.operation === "submit_feedback_drafts") {
    return runAgentFeedbackReviewOperation(input);
  }
  if (input.operation === "get_semester" || input.operation === "list_classes" ||
      input.operation === "list_students" || input.operation === "get_student" || input.operation === "get_class" ||
      input.operation === "list_sessions" || input.operation === "get_session" ||
      input.operation === "preview_session_creation" || input.operation === "create_session") {
    return runAgentAcademicOperation(input);
  }
  if (input.operation === "list_teacher_tasks" || input.operation === "get_teacher_task" || input.operation === "set_teacher_task_status") {
    return runAgentTeacherTaskOperation(input);
  }
  if (input.operation === "list_session_facts" || input.operation === "submit_quick_scores" || input.operation === "set_attendance") {
    return runAgentSessionFactOperation(input);
  }
  if (input.operation === "list_drafts" || input.operation === "parse_classroom_text" || input.operation === "get_draft" || input.operation === "review_draft") {
    return runAgentDraftOperation(input);
  }
  if (input.operation === "list_observations" || input.operation === "get_observation" || input.operation === "set_observation_status") {
    return runAgentObservationOperation(input);
  }
  if (input.operation === "get_checkpoint_assessments" || input.operation === "save_checkpoint_assessments" || input.operation === "update_session_configuration") {
    return runAgentSessionConfigurationOperation(input);
  }
  if (input.operation === "create_semester" || input.operation === "create_class" || input.operation === "create_student"
    || input.operation === "update_semester" || input.operation === "update_class" || input.operation === "update_student" || input.operation === "set_student_labels"
    || input.operation === "transfer_student" || input.operation === "set_student_roster_status") {
    return runAgentAcademicMaintenanceOperation(input);
  }
  if (input.operation === "list_recycle_bin" || input.operation === "preview_recycle_scope"
    || input.operation === "recycle_scope" || input.operation === "restore_scope") {
    return runAgentRecycleOperation(input);
  }
  if (input.operation === "list_class_groups" || input.operation === "get_class_group" || input.operation === "get_group_lesson"
    || input.operation === "create_class_group" || input.operation === "update_class_group" || input.operation === "delete_empty_class_group"
    || input.operation === "create_group_lesson" || input.operation === "update_group_lesson" || input.operation === "confirm_group_lesson"
    || input.operation === "reapply_group_lesson_material" || input.operation === "delete_unconfirmed_group_lesson"
    || input.operation === "get_session_group_progress" || input.operation === "set_session_group_progress"
    || input.operation === "set_group_lesson_link_details") {
    return runAgentGroupLessonOperation(input);
  }
  if (input.operation === "list_semesters") {
    const semesters = await prisma.semester.findMany({
      where: { deletedAt: null }, orderBy: { createdAt: "desc" },
      select: { id: true, name: true, startDate: true, endDate: true, classes: { where: { deletedAt: null }, select: { id: true, code: true, name: true } } },
    });
    return response(input.operation, "completed", { semesters }, ["create_semester", "get_semester", "list_work"]);
  }

  if (input.operation === "list_work") {
    const semester = await prisma.semester.findFirst({ where: { id: input.semesterId, deletedAt: null }, select: { id: true } });
    if (!semester) throw new ApiError("学期不存在", 404, "not_found", false);
    if (input.classId) {
      const klass = await prisma.class.findFirst({ where: { id: input.classId, semesterId: input.semesterId, deletedAt: null }, select: { id: true } });
      if (!klass) throw new ApiError("班级不属于当前学期", 400, "invalid_request", false);
    }
    const sessions = await prisma.classSession.findMany({
      where: { semesterId: input.semesterId, ...(input.classId ? { classId: input.classId } : {}), ...(input.sessionCode ? { code: input.sessionCode } : {}), type: "REGULAR", class: { deletedAt: null } },
      orderBy: [{ date: "desc" }, { code: "desc" }], take: input.limit ?? 20,
      select: {
        id: true, code: true, date: true, lessonNumber: true, displayLabel: true, classId: true,
        class: { select: { code: true, name: true } },
        feedbackIntakeRuns: { orderBy: { updatedAt: "desc" }, take: 1, select: { id: true, status: true, issues: true, updatedAt: true } },
      },
    });
    const sessionIds = sessions.map((session) => session.id);
    const plans = sessionIds.length ? await prisma.feedbackPlan.findMany({
      where: { archivedAt: null, OR: [
        { sessionId: { in: sessionIds } },
        { rangeEndSessionId: { in: sessionIds } },
        { items: { some: { sessionId: { in: sessionIds } } } },
      ] },
      orderBy: { updatedAt: "desc" },
      select: { id: true, status: true, updatedAt: true, sessionId: true, rangeEndSessionId: true, items: { select: { sessionId: true } } },
    }) : [];
    const planBySession = new Map<string, (typeof plans)[number]>();
    for (const plan of plans) {
      for (const sessionId of [plan.sessionId, plan.rangeEndSessionId, ...plan.items.map((item) => item.sessionId)]) {
        if (sessionId && sessionIds.includes(sessionId) && !planBySession.has(sessionId)) planBySession.set(sessionId, plan);
      }
    }
    return response(input.operation, "completed", { sessions: sessions.map((session) => {
      const intake = session.feedbackIntakeRuns[0];
      const plan = planBySession.get(session.id);
      const intakeIssueCount = intake ? issueCount(intake.issues) : 0;
      return {
        id: session.id, code: session.code, date: session.date, lessonNumber: session.lessonNumber,
        label: session.displayLabel, classId: session.classId, class: session.class,
        intake: intake ? { id: intake.id, status: intake.status, issueCount: intakeIssueCount, updatedAt: intake.updatedAt } : null,
        plan: plan ? { id: plan.id, status: plan.status, updatedAt: plan.updatedAt } : null,
        next: plan ? "get_plan" : intake ? intakeIssueCount ? "get_intake" : intake.status === "applied" ? "create_plan" : "confirm_intake" : "prepare_intake",
      };
    }) }, ["prepare_intake", "get_intake", "get_plan"]);
  }

  if (input.operation === "prepare_group_intake") {
    if (input.source === "inbox" && !input.teacherAcknowledgedExternalProcessing) {
      throw new ApiError("扫描收件箱前须向教师说明材料可能交给外部模型处理", 400, "invalid_request", false);
    }
    const { classes, sourceSummaries, unassigned } = await createFeedbackGroupIntake({
      groupLessonId: input.groupLessonId, sessionCodes: input.sessionCodes,
      files: input.source === "inbox" ? await filesFromInbox() : [],
    });
    const pending = unassigned.some(item => item.blocking !== false) || classes.some(item => item.issueCount > 0);
    return response(input.operation, pending ? "needs_attention" : "completed",
      { classes, sourceSummaries, unassigned }, ["get_intake", "confirm_intake"]);
  }

  if (input.operation === "prepare_intake") {
    if (input.source === "inbox" && input.teacherAcknowledgedExternalProcessing !== true) throw new ApiError("扫描收件箱前须向教师说明材料可能交给外部模型处理", 400, "invalid_request", false);
    const target = await prisma.classSession.findUnique({ where: { code: input.sessionCode }, select: { type: true } });
    if (!target) throw new ApiError("课次不存在", 404, "not_found", false);
    if (target.type !== "REGULAR") throw new ApiError("检查点课次不能用于反馈", 400, "invalid_request", false);
    if (input.runId) {
      const existing = await requireIntake(input.runId);
      if (existing.sessionCode !== input.sessionCode) throw new ApiError("材料运行属于另一课次", 409, "conflict", false);
    }
    const result = input.source === "existing_facts"
      ? await prepareFeedbackIntakeFromExistingFacts({ sessionCode: input.sessionCode, runId: input.runId })
      : await createOrGetFeedbackIntakeRun({ sessionCode: input.sessionCode, runId: input.runId, files: await filesFromInbox() });
    await audit(input.operation, "FeedbackIntakeRun", result.run.id);
    const summary = intakeSummary(result.run);
    return response(input.operation, summary.blockingIssueCount ? "needs_attention" : "completed", { run: summary, duplicate: result.duplicate }, summary.blockingIssueCount ? ["get_intake"] : ["confirm_intake"]);
  }

  if (input.operation === "get_intake") {
    const run = await requireIntake(input.runId);
    const summary = intakeSummary(run);
    return response(input.operation, summary.blockingIssueCount ? "needs_attention" : "completed", { run: summary }, summary.blockingIssueCount ? [] : [run.status === "applied" ? "create_plan" : "confirm_intake"]);
  }

  if (input.operation === "confirm_intake") {
    const run = await requireIntake(input.runId);
    const requested = [...new Set(input.studentIds)].sort();
    const requestedSet = new Set(requested);
    const blockingIssues = run.issues.filter(isBlockingFeedbackIntakeIssue);
    const isolatedPairs = blockingIssues.map((issue) => ({
      issue,
      decision: isolateDuplicateNameClaim(issue, requestedSet),
    }));
    const unisolatableBlocking = isolatedPairs.some((pair) => !pair.decision);
    if (unisolatableBlocking) {
      return response(input.operation, "needs_attention", { run: intakeSummary(run) }, ["get_intake"]);
    }
    const isolationDecisions = isolatedPairs
      .map((pair) => pair.decision)
      .filter((decision): decision is FeedbackIntakeDecision => Boolean(decision));
    const isolatedClaims = isolatedPairs
      .filter((pair) => Boolean(pair.decision))
      .map((pair) => pair.issue);
    const scope = run.appliedSummary.scopeConfirmation as { classId?: string; studentIds?: string[] } | undefined;
    if (scope) {
      if (JSON.stringify([...(scope.studentIds ?? [])].sort()) !== JSON.stringify(requested)) throw new ApiError("已确认反馈范围与本次请求不同", 409, "conflict", false);
      return response(input.operation, "completed", { run: intakeSummary(run), duplicate: true }, ["create_plan"]);
    }
    const session = await prisma.classSession.findUnique({ where: { code: run.sessionCode }, select: { classId: true, semesterId: true, type: true } });
    if (!session?.classId) throw new ApiError("课次未绑定班级", 409, "conflict", false);
    if (session.type !== "REGULAR") throw new ApiError("检查点课次不能用于反馈", 400, "invalid_request", false);
    const activeCount = await prisma.student.count({ where: {
      id: { in: requested },
      enrollments: { some: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" } },
    } });
    if (activeCount !== requested.length) throw new ApiError("反馈对象必须属于当前班级的 ACTIVE 花名册", 409, "conflict", false);
    if (run.status !== "applied") {
      const confirmedFacts = await resolveFeedbackIntakeRun(
        run.id,
        isolationDecisions.length ? { action: "confirm", decisions: isolationDecisions } : { action: "confirm" },
      );
      if (confirmedFacts.issues.some(isBlockingFeedbackIntakeIssue) || confirmedFacts.status !== "applied") {
        return response(input.operation, "needs_attention", { run: intakeSummary(confirmedFacts) }, ["get_intake"]);
      }
      if (isolatedClaims.length) {
        await prisma.feedbackIntakeRun.update({
          where: { id: run.id },
          data: {
            appliedSummary: JSON.stringify({
              ...confirmedFacts.appliedSummary,
              pendingClaims: isolatedClaims,
            }),
          },
        });
      }
      await audit("confirm_facts", "FeedbackIntakeRun", run.id);
    }
    let confirmed: FeedbackIntakeRunView;
    try {
      confirmed = await resolveFeedbackIntakeRun(run.id, { action: "confirm_scope", scope: { classId: session.classId, sessionCode: run.sessionCode, studentIds: requested } });
    } catch (error) {
      const current = await requireIntake(run.id);
      if (current.status === "applied") return response(input.operation, "needs_attention", { run: intakeSummary(current), reason: "事实已确认，反馈对象范围尚未确认" }, ["get_intake", "confirm_intake"]);
      throw error;
    }
    await audit(input.operation, "FeedbackIntakeRun", run.id);
    return response(input.operation, "completed", { run: intakeSummary(confirmed) }, ["create_plan"]);
  }

  if (input.operation === "create_plan") {
    if (Boolean(input.runId) === Boolean(input.runIds)) {
      throw new ApiError("create_plan 须提供 runId 或 runIds（二选一）", 400, "invalid_request", false);
    }
    if (input.runIds) {
      const result = await createAgentMultiSessionFeedbackPlan({
        runIds: input.runIds,
        requestKey: input.requestKey,
        displayName: input.displayName,
        type: input.type,
        outputRequirement: input.outputRequirement,
        generationApproach: input.generationApproach,
      });
      if (result.blocked) {
        return response(input.operation, "blocked", { runs: result.runs.map(intakeSummary) }, ["get_intake", "confirm_intake"]);
      }
      if (!result.duplicate) await audit(input.operation, "FeedbackPlan", result.planId);
      const detail = await planSummary(result.planId);
      return response(
        input.operation,
        detail.state,
        result.duplicate ? { ...detail.plan, duplicate: true } : detail.plan,
        detail.next,
      );
    }
    const run = await requireIntake(input.runId!);
    if (run.status !== "applied" || !run.appliedSummary.scopeConfirmation) return response(input.operation, "blocked", { run: intakeSummary(run) }, ["get_intake", "confirm_intake"]);
    const scope = run.appliedSummary.scopeConfirmation as { studentIds: string[] };
    const session = await prisma.classSession.findUnique({ where: { code: run.sessionCode }, select: { id: true, semesterId: true, classId: true } });
    if (!session) throw new ApiError("课次不存在", 404, "not_found", false);
    const existingPlans = await prisma.feedbackPlan.findMany({
      where: { semesterId: session.semesterId, inputSnapshot: { contains: input.requestKey } },
      select: { id: true, type: true, displayName: true, outputRequirement: true, generationApproach: true, sessionId: true, classId: true, inputSnapshot: true },
    });
    for (const existing of existingPlans) {
      let snapshot: { draftRequestKey?: string; selectedStudentIds?: string[]; intakeSources?: Array<{ intakeRunId?: string }> } = {};
      try { snapshot = JSON.parse(existing.inputSnapshot); } catch { continue; }
      if (snapshot.draftRequestKey !== input.requestKey) continue;
      const sameInput = existing.type === input.type
        && existing.outputRequirement === input.outputRequirement
        && existing.generationApproach === input.generationApproach
        && existing.sessionId === session.id
        && existing.classId === session.classId
        && (!input.displayName || existing.displayName === input.displayName)
        && JSON.stringify([...(snapshot.selectedStudentIds ?? [])].sort()) === JSON.stringify([...scope.studentIds].sort())
        && snapshot.intakeSources?.some((source) => source.intakeRunId === run.id);
      if (!sameInput) throw new ApiError("requestKey 已用于不同的反馈计划请求", 409, "conflict", false);
      const detail = await planSummary(existing.id);
      return response(input.operation, detail.state, { ...detail.plan, duplicate: true }, detail.next);
    }
    const result = await resolveFeedbackIntakeRun(run.id, {
      action: "create_plan",
      plan: { requestKey: input.requestKey, displayName: input.displayName, type: input.type, outputRequirement: input.outputRequirement, generationApproach: input.generationApproach, studentIds: scope.studentIds },
    });
    if (!("plan" in result) || !result.plan) throw new ApiError("反馈计划未建立", 500, "internal_error", true);
    await audit(input.operation, "FeedbackPlan", result.plan.id);
    const detail = await planSummary(result.plan.id);
    return response(input.operation, detail.state, detail.plan, detail.next);
  }

  if (input.operation === "get_plan") {
    const detail = await planSummary(input.planId, input.includeText);
    return response(input.operation, detail.state, detail.plan, detail.next);
  }

  const before = await planSummary(input.planId);
  if (input.operation === "start_generation") {
    if (before.plan.items.length && before.plan.items.every((item) => item.status !== "evidence_ready")) return response(input.operation, before.state, { plan: before.plan, duplicate: true }, before.next);
    await startFeedbackPlanGeneration({ planId: input.planId, expectedPlanRevision: input.expectedPlanRevision });
  } else if (input.operation === "pause_generation") {
    await pauseFeedbackPlanGeneration(input.planId);
  } else if (input.operation === "continue_generation") {
    if (!["queued", "generating", "pause_requested", "paused"].includes(before.plan.status)) return response(input.operation, before.state, { plan: before.plan, duplicate: true }, before.next);
    await continueFeedbackPlanGeneration(input.planId);
  } else {
    if (!before.plan.items.some((item) => item.status === "generation_failed")) return response(input.operation, before.state, { plan: before.plan, duplicate: true }, before.next);
    await retryFeedbackPlanGeneration({ planId: input.planId, itemIds: input.itemIds });
  }
  await audit(input.operation, "FeedbackPlan", input.planId);
  const detail = await planSummary(input.planId);
  return response(input.operation, detail.state, detail.plan, detail.next);
}
