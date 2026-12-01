import { ApiError } from "@/lib/api-errors";
import type { AgentOperation } from "@/lib/agent-operations";
import { draftFingerprint } from "@/lib/draft-fingerprint";
import { TranscriptAnalysisSchema } from "@/lib/classroom-transcript";
import { prisma } from "@/lib/prisma";
import { assertSemesterAvailable } from "@/services/academic-scope-recycle-service";
import { getTranscriptWorkspace, analyzeClassroomTranscript, saveTranscriptEdits } from "@/services/classroom-transcript-service";
import { getFeedbackScriptLibrary } from "@/services/feedback-script-library-service";
import { processDraftReview } from "@/services/review-service";
import { ServiceError } from "@/services/service-error";
import { generateTeachingSummary, getTeachingSummary } from "@/services/teaching-summary-service";

type MaterialOperation = Extract<AgentOperation, { operation:
  "get_student_metric_history" | "get_script_library" | "get_transcript_workspace" |
  "analyze_transcript" | "save_transcript_edits" | "review_transcript_draft" |
  "get_teaching_summary" | "generate_teaching_summary"
}>;

function result(operation: MaterialOperation["operation"], resource: unknown, next: string[], needsAttention = false) {
  return { operation, state: needsAttention ? "needs_attention" as const : "completed" as const,
    resource, next, retryable: false };
}

async function audit(operation: string, targetType: string, targetId: string) {
  await prisma.systemLog.create({ data: { action: `agent.${operation}`, targetType, targetId,
    detail: JSON.stringify({ origin: "agent" }) } }).catch(() => undefined);
}

export async function runAgentClassroomMaterialOperation(input: MaterialOperation) {
  try {
    if (input.operation === "get_student_metric_history") {
      await assertSemesterAvailable(input.semesterId);
      const enrollment = await prisma.studentClassEnrollment.findFirst({ where: {
        semesterId: input.semesterId, studentId: input.studentId, class: { deletedAt: null },
      }, select: { id: true } });
      if (!enrollment) throw new ApiError("学生不属于当前学期", 404, "not_found", false);
      const sessions = await prisma.classSession.findMany({ where: {
        semesterId: input.semesterId, OR: [{ classId: null }, { class: { deletedAt: null } }],
      }, select: { id: true, code: true, date: true } });
      const sessionById = new Map(sessions.map((session) => [session.id, session]));
      const where = { studentId: input.studentId, sessionId: { in: sessions.map((session) => session.id) } };
      if (input.cursor && !(await prisma.sessionMetricHistory.findFirst({ where: { ...where, id: input.cursor }, select: { id: true } }))) {
        throw new ApiError("分页游标不属于当前查询范围", 409, "conflict", false);
      }
      const size = input.limit ?? 50;
      const rows = await prisma.sessionMetricHistory.findMany({ where,
        orderBy: [{ archivedAt: "desc" }, { id: "desc" }], take: size + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        select: { id: true, metricId: true, sessionId: true, archivedAt: true, changeType: true,
          scoreA: true, scoreB: true, scoreC: true, scoreD: true, rawScore: true, maxScore: true,
          assessmentStatus: true, conversionRuleVersion: true, operator: true },
      });
      const items = rows.slice(0, size).map((row) => ({ ...row,
        session: row.sessionId ? sessionById.get(row.sessionId) ?? null : null }));
      return result(input.operation, { items, nextCursor: rows.length > size ? items[items.length - 1].id : null }, ["get_session", "list_session_facts"]);
    }
    if (input.operation === "get_script_library") {
      return result(input.operation, await getFeedbackScriptLibrary(prisma, input.semesterId, input.sessionCode), ["get_group_lesson", "get_session"]);
    }
    if (input.operation === "get_transcript_workspace") {
      const workspace = await getTranscriptWorkspace(input.sessionId, input.draftId);
      const draft = workspace.draft;
      const stored = draft ? await prisma.draftRecord.findUnique({ where: { id: draft.id } }) : null;
      if (draft && (!stored || stored.status !== draft.status)) throw new ApiError("逐字稿草案已变化，请重新读取", 409, "conflict", false);
      return result(input.operation, { ...workspace, draft: draft && stored ? { ...draft,
        rawText: stored.rawText, analysis: TranscriptAnalysisSchema.parse(JSON.parse(stored.parsedResult)),
        fingerprint: draftFingerprint(stored) } : null },
      ["analyze_transcript", "save_transcript_edits", "review_transcript_draft"]);
    }
    if (input.operation === "analyze_transcript") {
      const draft = await analyzeClassroomTranscript(input.sessionId, input.rawText);
      await audit(input.operation, "DraftRecord", draft.id);
      return result(input.operation, { draftId: draft.id, sessionCode: draft.sessionCode, status: draft.status,
        analysisState: draft.analysis.state }, ["get_transcript_workspace"], draft.analysis.state !== "ready");
    }
    if (input.operation === "save_transcript_edits") {
      const draft = await saveTranscriptEdits(input.sessionId, input.draftId, input.edits);
      await audit(input.operation, "DraftRecord", draft.id);
      return result(input.operation, { draftId: draft.id, status: draft.status, analysis: draft.analysis },
        ["get_transcript_workspace", "review_transcript_draft"]);
    }
    if (input.operation === "review_transcript_draft") {
      const draft = await prisma.draftRecord.findUnique({ where: { id: input.draftId } });
      if (!draft || draft.kind !== "classroom_transcript") throw new ApiError("逐字稿草案不存在", 404, "not_found", false);
      if (draft.status !== "pending") return result(input.operation, { draftId: draft.id, status: draft.status }, ["get_transcript_workspace"], true);
      if (draftFingerprint(draft) !== input.expectedFingerprint) throw new ApiError("逐字稿草案已变化，请重新读取", 409, "conflict", false);
      if (input.action === "reject" && input.edits) throw new ApiError("拒绝草案不能附带修改", 400, "invalid_request", false);
      const reviewed = await processDraftReview({ draftId: draft.id, action: input.action,
        expectedFingerprint: input.expectedFingerprint, edits: input.edits });
      await audit(input.operation, "DraftRecord", draft.id);
      return result(input.operation, { draftId: draft.id, status: reviewed.status,
        warnings: reviewed.warnings ?? [] }, ["get_transcript_workspace", "list_session_facts"], Boolean(reviewed.warnings?.length));
    }
    if (input.operation === "get_teaching_summary") {
      return result(input.operation, await getTeachingSummary(input.request), ["generate_teaching_summary", "list_observations"]);
    }
    const summary = await generateTeachingSummary(input.request);
    await audit(input.operation, "TeachingSummary", input.request.scope.type === "session"
      ? input.request.scope.sessionCode : `${input.request.scope.semesterId}:${input.request.scope.date}`);
    return result(input.operation, summary, ["get_teaching_summary", "list_observations"]);
  } catch (error) {
    if (error instanceof ServiceError && error.status < 500) {
      throw new ApiError(error.message, error.status, error.status === 404 ? "not_found" : error.status === 409 ? "conflict" : "invalid_request", false);
    }
    throw error;
  }
}
