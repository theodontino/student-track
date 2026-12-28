import { prisma } from "@/lib/prisma";
import { archiveMetricBeforeUpdate } from "@/lib/archive";
import { SessionConfigSchema, disabledDimensions, sessionConfigSnapshot, usesAttendance } from "@/lib/session-semantics";
import { ServiceError } from "./service-error";
import { allocateLessonNumber } from "./session-service";
import { assertSessionAvailable } from "./academic-scope-recycle-service";
import { invalidateFeedbackPlans } from "./feedback-plan-invalidation-service";
import { recalculateScoreDForStudents } from "@/lib/scoreD";
import { sessionConfigFingerprint } from "@/lib/session-config-fingerprint";

/** Current views follow the new config; historical plans and raw scores remain intact. */
export async function updateSessionConfiguration(sessionId: string, raw: unknown, expectedConfigFingerprint?: string) {
  const parsed = SessionConfigSchema.safeParse(raw);
  if (!parsed.success) throw new ServiceError("课次配置无效", 400);
  const input = parsed.data;
  return prisma.$transaction(async (tx) => {
    await assertSessionAvailable(sessionId, tx);
    const session = await tx.classSession.findUniqueOrThrow({ where: { id: sessionId }, include: { _count: true, groupLessonSession: { select: { id: true } } } });
    const type = input.type ?? session.type;
    const changingType = type !== session.type;
    // A type is no longer freely interchangeable once it has teaching facts or bindings.
    if (changingType && (session.transcriptFactsSnapshot || session.groupLessonSession || Object.entries(session._count).some(([relation, count]) => relation !== "configHistory" && count > 0)
      || await tx.draftRecord.count({ where: { sessionCode: session.code, kind: "classroom_transcript" } }))) {
      throw new ServiceError("已有记录或绑定的节点不能改类型，请新建正确类型的节点", 409);
    }
    const data = {
      type,
      lessonNumber: changingType
        ? type === "REGULAR" ? await allocateLessonNumber(tx, session.semesterId, session.classId) : null
        : session.lessonNumber,
      displayLabel: input.displayLabel === undefined ? session.displayLabel : input.displayLabel || null,
      disabledMetrics: input.disabledMetrics === undefined && !changingType
        ? session.disabledMetrics
        : JSON.stringify(disabledDimensions({ type, disabledMetrics: input.disabledMetrics })),
      metricDescriptors: input.metricDescriptors === undefined ? session.metricDescriptors : JSON.stringify(input.metricDescriptors),
    };
    const beforeSnapshot = JSON.stringify(sessionConfigSnapshot(session));
    const afterSnapshot = JSON.stringify(sessionConfigSnapshot(data));
    if (beforeSnapshot === afterSnapshot) return session;
    if (expectedConfigFingerprint && sessionConfigFingerprint(session) !== expectedConfigFingerprint) {
      throw new ServiceError("课次配置已变化，请重新读取后修改", 409);
    }
    const metrics = await tx.sessionMetric.findMany({ where: { sessionId }, select: { id: true } });
    for (const metric of metrics) await archiveMetricBeforeUpdate(metric.id, "update", tx);
    const updated = await tx.classSession.update({ where: { id: sessionId }, data });
    await tx.classSessionConfigHistory.create({ data: { sessionId, beforeSnapshot, afterSnapshot } });
    await invalidateFeedbackPlans({ semesterId: session.semesterId, classId: session.classId ?? undefined, sessionId }, tx);
    if (usesAttendance(session) !== usesAttendance(updated)) {
      await recalculateScoreDForStudents({ semesterId: session.semesterId, classId: session.classId, targetSessionId: session.id, updateExistingInSemester: true }, tx);
    }
    return updated;
  });
}
