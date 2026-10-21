import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./prisma";
import { sessionConfigSnapshot } from "./session-semantics";

/**
 * Archive current SessionMetric values to history before update.
 * Call this BEFORE updating a SessionMetric row.
 */
export async function archiveMetricBeforeUpdate(
  metricId: string,
  changeType: "update" | "delete" | "clear" = "update",
  db: Prisma.TransactionClient = prisma,
) {
  const current = await db.sessionMetric.findUnique({ where: { id: metricId }, include: { session: true } });
  if (!current) return;

  await db.sessionMetricHistory.create({
    data: {
      metricId: current.id,
      studentId: current.studentId,
      date: current.date,
      scoreA: current.scoreA,
      scoreB: current.scoreB,
      scoreC: current.scoreC,
      scoreD: current.scoreD,
      rawScore: current.rawScore,
      maxScore: current.maxScore,
      assessmentStatus: current.assessmentStatus,
      conversionRuleVersion: current.conversionRuleVersion,
      sessionConfigSnapshot: current.session ? JSON.stringify(sessionConfigSnapshot(current.session)) : null,
      operator: current.operator,
      sessionId: current.sessionId,
      changeType,
    },
  });
}
