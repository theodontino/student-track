import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import {
  dimensions,
  conceptKinds,
  questionKinds,
} from "@/lib/contracts/question-network";
import { batchOp, proposeOp, decisions } from "@/lib/contracts/tag-proposals";
import { ServiceError } from "./service-error";

export function annotationGuide() {
  return {
    dimensions,
    conceptKinds,
    questionKinds,
    scope:
      "预设维度与样本已有标签分开。targetPart 填原卷小问编号，整题省略。按 questionId + versionId 定位，原题未分问时不自行编号。",
    rules: [
      "题型按考试载体，考法按条件与设问，作答形式按输出，方法写可迁移步骤。先备只标解本题必须已会的内容。",
      "易错点是预测，不能当作真实错因。缺图缺答案先核实。先备核查、审批和正式标注仅教师可做。",
      "递进与变式有方向。合讲和替代须结合课时、班级、测评用途另判，分钟估算交给 compare_question_budget。",
    ],
    workflow:
      "read_annotation_batch 批量取当前题面。默认只读，明确委托交回后才用 submit_annotation_candidates，只建待审项。操作权限以宿主目录为准。",
  };
}
export async function readAnnotationBatch(raw: unknown) {
  const { questionIds } = batchOp.parse(raw);
  const rows = await prisma.question.findMany({
    where: { id: { in: questionIds } },
    select: { id: true, currentVersionId: true, analysisStatus: true },
  });
  const versions = await prisma.questionVersion.findMany({
    where: {
      id: {
        in: rows.flatMap((q) =>
          q.currentVersionId ? [q.currentVersionId] : [],
        ),
      },
    },
    select: {
      id: true,
      questionId: true,
      versionNumber: true,
      stemText: true,
      sharedStemText: true,
      optionsJson: true,
      diagramAssetIdsJson: true,
      answerText: true,
      analysisText: true,
      question: {
        select: {
          annotations: {
            where: { isActive: true },
            select: {
              questionVersionId: true,
              dimension: true,
              tag: true,
              targetPart: true,
              source: true,
            },
          },
        },
      },
    },
  });
  return questionIds.map((questionId) => {
    const q = rows.find((r) => r.id === questionId);
    const v = versions.find(
      (r) => r.id === q?.currentVersionId && r.questionId === questionId,
    );
    if (!v) return { questionId, unavailable: true };
    const { question, id, ...content } = v;
    return {
      ...content,
      versionId: id,
      analysisStatus: q?.analysisStatus,
      annotations: question.annotations
        .filter((a) => !a.questionVersionId || a.questionVersionId === id)
        .map((a) => [a.dimension, a.tag, a.targetPart, a.source]),
    };
  });
}
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export async function proposeTags(raw: unknown) {
  const { items } = proposeOp.parse(raw);
  const rows = items.map(({ targetPart, ...rest }) => {
    const data = { ...rest, part: targetPart ?? null };
    return { ...data, id: hash(data) };
  });
  const batch = hash(rows.map((r) => r.id).sort());
  return prisma.$transaction(async (tx) => {
    const current = await tx.question.findMany({
      where: { id: { in: rows.map((r) => r.questionId) } },
      select: { id: true, currentVersionId: true },
    });
    if (
      rows.some(
        (r) =>
          !current.some(
            (q) => q.id === r.questionId && q.currentVersionId === r.versionId,
          ),
      )
    )
      throw new ServiceError("题目已更新，请重新读取后再提交", 409);
    const existing = await tx.questionTagProposal.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      select: { id: true, status: true, batch: true },
    });
    const fresh = [...new Map(rows.map((r) => [r.id, r])).values()].filter(
      (r) => !existing.some((e) => e.id === r.id),
    );
    if (fresh.length)
      await tx.questionTagProposal.createMany({
        data: fresh.map((r) => ({ ...r, batch })),
      });
    return {
      batch: fresh.length ? batch : null,
      created: fresh.length,
      existing,
      formalWrites: 0,
    };
  });
}
export async function reviewQueue() {
  const rows = await prisma.questionTagProposal.findMany({
    where: { status: "pending" },
    orderBy: [
      { createdAt: "asc" },
      { batch: "asc" },
      { questionId: "asc" },
      { id: "asc" },
    ],
    take: 200,
  });
  const versions = await prisma.questionVersion.findMany({
    where: { id: { in: rows.map((r) => r.versionId) } },
    select: {
      id: true,
      stemText: true,
      sharedStemText: true,
      answerText: true,
      versionNumber: true,
      question: { select: { currentVersionId: true } },
    },
  });
  return rows.map((r) => {
    const v = versions.find((v) => v.id === r.versionId);
    return {
      ...r,
      stale: v?.question.currentVersionId !== r.versionId,
      stem: v?.stemText,
      shared: v?.sharedStemText,
      answer: v?.answerText,
      version: v?.versionNumber,
    };
  });
}
export async function reviewTags(raw: unknown) {
  const choices = decisions.parse(raw);
  return prisma.$transaction(
    async (tx) => {
      let added = 0;
      for (const choice of choices) {
        const r = await tx.questionTagProposal.findUnique({
          where: { id: choice.id },
        });
        if (!r || r.status !== "pending")
          throw new ServiceError("候选已处理，请刷新", 409);
        let annotationId: string | null = null;
        if (choice.decision === "accept") {
          if (
            !(await tx.question.count({
              where: { id: r.questionId, currentVersionId: r.versionId },
            }))
          )
            throw new ServiceError("题目版本已更新，无法接纳旧标注", 409);
          const data = {
            questionId: r.questionId,
            questionVersionId: r.versionId,
            dimension: r.dimension,
            tag: choice.tag,
            targetPart: r.part,
            source: "teacher",
          };
          const found = await tx.questionAnnotation.findFirst({
            where: { ...data, isActive: true },
          });
          annotationId =
            found?.id ??
            (
              await tx.questionAnnotation.create({
                data: {
                  ...data,
                  evidence: r.evidence,
                  description: "教师核对 · AI 候选 " + r.id,
                },
              })
            ).id;
          if (!found) added++;
        }
        const result = await tx.questionTagProposal.updateMany({
          where: { id: r.id, status: "pending" },
          data: {
            status: choice.decision === "accept" ? "accepted" : "rejected",
            acceptedTag: choice.decision === "accept" ? choice.tag : null,
            annotationId,
            reviewedAt: new Date(),
          },
        });
        if (result.count !== 1)
          throw new ServiceError("候选已变化，请刷新", 409);
      }
      return { added, processed: choices.length };
    },
    { timeout: 20000 },
  );
}
