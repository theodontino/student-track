import { teacherTerms } from "./annotation-terms";
import { saveReviewedLink } from "./question-links";
import { relationOp } from "@/lib/contracts/tag-proposals";
export { lookupTerms } from "./annotation-terms";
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
      "find_annotation_terms 按维度检索已有标签，优先沿用原名。同一概念全批共用短名称，题目细节只放 evidence。read_annotation_batch 批量取当前题面。题间关系另用 submit_question_relations，questionId 是进阶题或变式，peerQuestionId 是基础题，须明确授权。默认只读，明确委托交回后才用 submit_annotation_candidates，只建待审项。操作权限以宿主目录为准。",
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
  return store(rows);
}
export async function proposeRelations(raw: unknown) {
  const { items } = relationOp.parse(raw);
  return store(
    items.map(({ kind, ...pair }) => {
      if (pair.questionId === pair.peerQuestionId)
        throw new ServiceError("请选择不同题目", 400);
      if (
        !["progression", "variant"].includes(kind) &&
        pair.questionId > pair.peerQuestionId
      ) {
        [pair.questionId, pair.peerQuestionId] = [
          pair.peerQuestionId,
          pair.questionId,
        ];
        [pair.versionId, pair.peerVersionId] = [
          pair.peerVersionId,
          pair.versionId,
        ];
      }
      const data = {
        ...pair,
        dimension: "question_relation",
        tag: kind,
        part: null,
      };
      return { ...data, id: hash(data) };
    }),
  );
}
async function store(
  rows: {
    id: string;
    questionId: string;
    versionId: string;
    dimension: string;
    tag: string;
    part: string | null;
    evidence: string;
    peerQuestionId?: string;
    peerVersionId?: string;
  }[],
) {
  const batch = hash(rows.map((r) => r.id).sort());
  return prisma.$transaction(async (tx) => {
    const pins = rows.flatMap((r) =>
      r.peerQuestionId
        ? [{ questionId: r.peerQuestionId, versionId: r.peerVersionId }, r]
        : [r],
    );
    const current = await tx.question.findMany({
      where: { id: { in: pins.map((r) => r.questionId) } },
      select: { id: true, currentVersionId: true },
    });
    if (
      pins.some(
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
  const terms = await teacherTerms();
  const versions = await prisma.questionVersion.findMany({
    where: {
      id: {
        in: rows.flatMap((r) =>
          r.peerVersionId ? [r.versionId, r.peerVersionId] : [r.versionId],
        ),
      },
    },
    select: {
      id: true,
      stemText: true,
      sharedStemText: true,
      answerText: true,
      versionNumber: true,
      question: {
        select: {
          currentVersionId: true,
          analysisStatus: true,
          annotations: {
            where: { isActive: true, source: "teacher" },
            select: {
              questionVersionId: true,
              dimension: true,
              tag: true,
              targetPart: true,
            },
          },
        },
      },
    },
  });
  return rows.map((r) => {
    const v = versions.find((v) => v.id === r.versionId);
    const peer = versions.find((x) => x.id === r.peerVersionId);
    const same = terms.filter((t) => t.dimension === r.dimension);
    const exact = same.find((t) => t.tag === r.tag);
    const alias = same.filter((t) => t.aliases.includes(r.tag));
    const prior = same.filter((t) => t.correctedFrom.includes(r.tag));
    const standard = exact?.tag ?? (alias.length === 1 ? alias[0].tag : null);
    const current =
      v?.question.annotations
        .filter(
          (a) =>
            a.dimension === r.dimension &&
            a.targetPart === r.part &&
            (!a.questionVersionId || a.questionVersionId === r.versionId),
        )
        .map((a) => a.tag) ?? [];
    const stale =
      v?.question.currentVersionId !== r.versionId ||
      (!!r.peerVersionId &&
        peer?.question.currentVersionId !== r.peerVersionId);
    const category = stale
      ? "已过期"
      : r.peerVersionId
        ? "题间关系"
        : v?.question.analysisStatus === "pending_supplement" ||
            !v?.answerText ||
            alias.length > 1
          ? "待核实"
          : current.length && !current.includes(standard ?? r.tag)
            ? "已有其他标注"
            : exact
              ? "已有概念"
              : standard || prior.length
                ? "建议归并"
                : "新增概念";
    return {
      ...r,
      original: r.tag,
      stale,
      current,
      category,
      peer: peer?.stemText,
      standard,
      recommended: standard ?? (prior.length === 1 ? prior[0].tag : null),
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
          if (r.peerQuestionId) {
            if (choice.tag !== r.tag)
              throw new ServiceError("请按原关系审核", 400);
            await saveReviewedLink(tx, {
              action: "link",
              revision: 0,
              active: true,
              note: r.evidence,
              relation: {
                type: "question",
                kind: r.tag,
                left: [r.questionId, r.versionId],
                right: [r.peerQuestionId, r.peerVersionId],
              },
            });
            added++;
          } else {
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
