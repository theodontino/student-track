import { z } from "zod";
import { ApiError } from "@/lib/api-errors";
import {
  ReviewLessonSchema,
  type ReviewLessonInput,
} from "@/lib/contracts/lesson-review";
import { QuestionUsageKindSchema } from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";

const key = z.string().min(1);
const snapshotSchema = z.object({
  lesson: z.object({
    studentIds: z.array(key).min(1),
    brief: z.object({ targetSessionId: key }),
    activities: z
      .array(
        z.object({
          questionId: key,
          versionId: key,
          role: z.string().optional(),
          minutes: z.number().nullable().optional(),
          instruction: z.string().optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
});
const receiptSchema = z.object({
  teacherConfirmed: z.literal(true),
  items: ReviewLessonSchema.shape.items.unwrap(),
  actualUses: z.array(
    z.object({
      id: key,
      questionId: key,
      questionVersionId: key,
      sessionId: key,
      usageKind: QuestionUsageKindSchema,
      occurredAt: key,
    }),
  ),
});

function conflict(reason: string): never {
  throw new ApiError(reason, 409, "conflict");
}
function invalid(reason: string): never {
  throw new ApiError(reason, 400, "invalid_request");
}
function parseSnapshot(raw: string) {
  try {
    return snapshotSchema.parse(JSON.parse(raw)).lesson;
  } catch {
    return conflict("备课快照数据不完整，请先检查计划");
  }
}

export async function reviewLesson(raw: ReviewLessonInput) {
  const parsed = ReviewLessonSchema.safeParse(raw);
  if (!parsed.success) invalid("课后确认参数无效，需明确教师确认并逐题核对");
  const { targetSessionId, revision, action, items, requestKey } = parsed.data;
  const jobId = "lesson-review:" + targetSessionId;
  return prisma.$transaction(async (tx) => {
    const session = await tx.classSession.findFirst({
      where: {
        id: targetSessionId,
        class: { deletedAt: null },
        semester: { deletedAt: null },
      },
      select: { id: true, date: true },
    });
    if (!session) throw new ApiError("班级课次不可用", 404, "not_found");
    const plan = await tx.agentCheckpoint.findFirst({
      where: { jobId: "lesson:" + targetSessionId },
      orderBy: { revision: "desc" },
    });
    if (!plan) throw new ApiError("未找到已保存的备课计划", 404, "not_found");
    if (plan.revision !== revision) conflict("计划已更新，请重新核对最新修订");
    const { brief, activities, studentIds } = parseSnapshot(plan.snapshot);
    if (
      brief.targetSessionId !== targetSessionId ||
      new Set(activities.map((a) => a.questionId)).size !== activities.length
    ) {
      conflict("备课课次或题目清单不一致");
    }
    const base = {
      targetSessionId,
      revision,
      studentIds,
      plannedActivities: activities,
    };
    const prior = await tx.agentCheckpoint.findFirst({ where: { jobId } });
    if (prior) {
      const receipt = receiptSchema.safeParse(JSON.parse(prior.snapshot));
      if (
        !receipt.success ||
        receipt.data.actualUses.some((u) => u.sessionId !== targetSessionId)
      )
        conflict("课后确认回执不完整，请核查历史记录");
      if (prior.revision !== revision) conflict("本课次已按其他计划修订确认");
      if (
        action === "confirm" &&
        (prior.requestKey !== requestKey ||
          JSON.stringify(items) !== JSON.stringify(receipt.data.items))
      ) {
        conflict("本课次已有教师确认记录，请先读取原回执");
      }
      return {
        ...base,
        confirmed: true,
        duplicate: action === "confirm",
        items: receipt.data.items,
        actualUses: receipt.data.actualUses,
        confirmedAt: prior.createdAt.toISOString(),
      };
    }
    if (action === "get")
      return {
        ...base,
        confirmed: false,
        duplicate: false,
        items: [],
        actualUses: [],
        confirmedAt: null,
      };
    if (!items || !requestKey) invalid("缺少逐题确认信息");
    const byId = new Map(items.map((i) => [i.questionId, i]));
    if (
      byId.size !== items.length ||
      items.length !== activities.length ||
      activities.some((a) => !byId.has(a.questionId))
    ) {
      invalid("必须逐题确认计划，不能重复、漏题或加入未计划槽位");
    }
    const uses = activities.flatMap((a) => {
      const item = byId.get(a.questionId)!;
      if (item.status === "skipped") return [];
      const questionId =
        item.status === "replaced" ? item.actualQuestionId : a.questionId;
      if (item.status === "used" && item.versionId !== a.versionId)
        invalid("实际版本与计划不同，请明确标记换题");
      if (
        item.status === "replaced" &&
        a.questionId === questionId &&
        a.versionId === item.versionId
      )
        invalid("换题必须提供不同题目或版本");
      return [
        {
          questionId,
          questionVersionId: item.versionId,
          usageKind: item.usageKind,
          sessionId: targetSessionId,
          occurredAt: session.date,
        },
      ];
    });
    const questionIds = uses.map((u) => u.questionId);
    if (new Set(questionIds).size !== questionIds.length)
      invalid("同一实际题目不能重复计入");
    if (uses.length) {
      const versions = await tx.questionVersion.findMany({
        where: { id: { in: uses.map((u) => u.questionVersionId) } },
        select: { id: true, questionId: true },
      });
      if (
        uses.some(
          (u) =>
            !versions.some(
              (v) =>
                v.id === u.questionVersionId && v.questionId === u.questionId,
            ),
        )
      )
        invalid("实际题目或版本不匹配");
    }
    // Imported records may refer to questions marked skipped or replaced.
    // Reject contradictions just as we reject double-counting actual uses.
    const priorUsage = await tx.questionUsageRecord.findFirst({
      where: {
        sessionId: targetSessionId,
        questionId: { in: [...questionIds, ...byId.keys()] },
      },
    });
    if (priorUsage) conflict("课次中已有用题记录，请先核对，避免重复计入");
    // Class-level guidance is not evidence about any individual's answer.
    // Only record_question_responses may create student submissions.
    const actualUses = uses.length
      ? await tx.questionUsageRecord.createManyAndReturn({
          data: uses,
          select: {
            id: true,
            questionId: true,
            questionVersionId: true,
            sessionId: true,
            occurredAt: true,
            usageKind: true,
          },
        })
      : [];
    const snapshot = JSON.stringify({
      items,
      actualUses,
      teacherConfirmed: true,
    });
    const saved = await tx.agentCheckpoint.create({
      data: { jobId, revision, requestKey, snapshot },
    });
    return {
      ...base,
      confirmed: true,
      duplicate: false,
      items,
      actualUses,
      confirmedAt: saved.createdAt.toISOString(),
    };
  });
}
