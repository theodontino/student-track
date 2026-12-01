import { ApiError } from "@/lib/api-errors";
import { isStepClassroomExport } from "@/lib/step-classroom-format";
import { isRegularSession } from "@/lib/session-semantics";
import { completeClassAttendance } from "@/lib/nlAttendance";
import { correctNames, correctNamesWithLLM, parseInput, reviewParsed } from "@/lib/parser";
import { prisma } from "@/lib/prisma";
import { assertSessionAvailable } from "@/services/academic-scope-recycle-service";
import { compactHotGenerationRecordsForClass, recordSuccessfulGeneration } from "@/services/generation-memory-service";
import { withLLMCacheOperation } from "@/services/llm-cache-service";
import { createStepClassroomDraft } from "@/services/step-classroom-import-service";

export async function createClassroomInputDraft(input: { rawText: string; sessionCode: string; draftId?: string }) {
  const session = await prisma.classSession.findUnique({
    where: { code: input.sessionCode },
    select: { id: true, classId: true, semesterId: true, type: true },
  });
  if (!session) throw new ApiError("课次不存在", 404, "not_found", false);
  await assertSessionAvailable(session.id);
  if (!isRegularSession(session)) throw new ApiError("检查点课次不能导入课堂记录", 400, "invalid_request", false);

  if (isStepClassroomExport(input.rawText)) {
    return withLLMCacheOperation("classroom-parse", "解析 STEP 课堂记录", () => (
      createStepClassroomDraft({ rawText: input.rawText, sessionCode: input.sessionCode })
    ));
  }
  if (!session.classId) throw new ApiError("该课次未关联班级，无法补齐考勤", 400, "invalid_request", false);

  const students = await prisma.student.findMany({
    where: { OR: [
      { enrollments: { some: { semesterId: session.semesterId, classId: session.classId, rosterStatus: "ACTIVE" } } },
      { sessionMetrics: { some: { sessionId: session.id } } },
      { attendances: { some: { sessionId: session.id } } },
      { events: { some: { sessionId: session.id } } },
      { communications: { some: { sessionId: session.id } } },
    ] },
    select: { id: true, name: true },
    orderBy: { studentId: "asc" },
  });
  const studentNames = students.map((student) => student.name);
  return withLLMCacheOperation("classroom-parse", "解析课堂记录", async () => {
    const nameFix = await correctNamesWithLLM(input.rawText, studentNames);
    let parsedResult = correctNames(await parseInput(nameFix.correctedText, studentNames), studentNames);
    let reviewResult = null;
    const warnings: string[] = [];
    try { reviewResult = await reviewParsed(input.rawText, parsedResult); }
    catch { warnings.push("自动复核失败，请人工检查结构化记录。"); }
    parsedResult = completeClassAttendance(parsedResult, students);
    const nameToId = new Map(students.map((student) => [student.name, student.id]));
    const matchedStudentIds = parsedResult.students
      .map((student) => nameToId.get(student.name) ?? null)
      .filter((id): id is string => id !== null);
    const draft = await prisma.draftRecord.create({ data: {
      ...(input.draftId ? { id: input.draftId } : {}),
      rawText: input.rawText,
      parsedResult: JSON.stringify(parsedResult),
      reviewResult: reviewResult ? JSON.stringify(reviewResult) : null,
      status: "pending",
      sessionCode: input.sessionCode,
      studentId: matchedStudentIds[0] ?? null,
    } });
    await recordSuccessfulGeneration({
      taskType: "classroom-parse", stage: "parse", semesterId: session.semesterId, classId: session.classId!,
      sessionId: session.id, operationKey: draft.id,
      sourceRefs: [{ type: "session", id: session.id }, { type: "draft", id: draft.id },
        ...matchedStudentIds.map((id) => ({ type: "student" as const, id }))],
      promptVersion: "classroom-parse-v1", inputSnapshot: { sessionCode: input.sessionCode, draftId: draft.id },
      outputSnapshot: { parsedResult, reviewResult, corrections: nameFix.corrections, warnings },
    }).catch(() => undefined);
    await compactHotGenerationRecordsForClass(session.classId!).catch(() => undefined);
    return {
      draftId: draft.id, rawText: draft.rawText, parsedResult, reviewResult,
      status: draft.status, sessionCode: draft.sessionCode, createdAt: draft.createdAt,
      corrections: nameFix.corrections, warnings,
    };
  });
}
