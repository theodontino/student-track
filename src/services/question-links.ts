import { prisma } from "@/lib/prisma";
import { ServiceError } from "./service-error";
import {
  linkEdit,
  conceptKinds,
  keyOf,
  type Term,
} from "@/lib/contracts/question-network";
import type { Prisma } from "@/generated/prisma/client";
import type { z } from "zod";

type Relation = z.infer<typeof linkEdit>["relation"];
const qKey = (id: string, version: string) => JSON.stringify([id, version]);
async function latest(db: Prisma.TransactionClient) {
  return db.questionResearchLink.findMany({
    orderBy: { revision: "desc" },
    distinct: ["kind", "leftKey", "rightKey"],
  });
}
export async function saveLink(input: unknown) {
  return prisma.$transaction((tx) => saveReviewedLink(tx, input));
}
export async function saveReviewedLink(
  tx: Prisma.TransactionClient,
  input: unknown,
) {
  const { relation: r, note, active, revision } = linkEdit.parse(input);
  const kind = r.kind;
  const directed = ["parent", "requires", "variant", "progression"].includes(
    kind,
  );
  let leftKey = r.type === "concept" ? keyOf(r.left) : JSON.stringify(r.left);
  let rightKey =
    r.type === "concept" ? keyOf(r.right) : JSON.stringify(r.right);
  if (leftKey === rightKey) throw new ServiceError("不能关联自身", 400);
  if (!directed && leftKey > rightKey)
    [leftKey, rightKey] = [rightKey, leftKey];
  if (r.type === "concept") {
    if (kind === "parent" && r.left.dimension !== r.right.dimension)
      throw new ServiceError("上级必须属于同一维度", 400);
    if (active)
      for (const term of [r.left, r.right]) {
        if (
          !(await tx.questionAnnotation.count({
            where: { ...term, isActive: true },
          }))
        )
          throw new ServiceError("标签不存在，请先标注题目", 400);
      }
  } else if (active) {
    if (r.left[0] === r.right[0]) throw new ServiceError("请选择另一道题", 400);
    for (const [id, currentVersionId] of [r.left, r.right]) {
      if (
        !(await tx.question.count({
          where: {
            id,
            currentVersionId,
            versions: { some: { id: currentVersionId } },
          },
        }))
      )
        throw new ServiceError("题目版本已变化，请刷新", 409);
    }
  }
  const all = await latest(tx);
  const old = all.find(
    (e) => e.kind === kind && e.leftKey === leftKey && e.rightKey === rightKey,
  );
  if ((old?.revision ?? 0) !== revision || (!old && !active))
    throw new ServiceError("关系版本已变化，请刷新", 409);
  if (
    active &&
    (kind === "requires" || kind === "parent" || kind === "progression")
  ) {
    const stack = [rightKey],
      seen = new Set<string>();
    while (stack.length) {
      const k = stack.pop()!;
      if (k === leftKey) throw new ServiceError("该关系会形成循环", 409);
      if (seen.has(k)) continue;
      seen.add(k);
      for (const e of all)
        if (e.active && e.kind === kind && e.leftKey === k)
          stack.push(e.rightKey);
    }
  }
  await tx.questionResearchLink.create({
    data: { kind, leftKey, rightKey, note, active, revision: revision + 1 },
  });
  return { action: "link" };
}
export async function relatedLinks(
  terms: Term[],
  id?: string,
  version?: string | null,
) {
  if (!terms.length && !id) return [];
  const keys = new Set(terms.map(keyOf));
  if (id && version) keys.add(qKey(id, version));
  const found = (await latest(prisma)).filter(
    (e) => keys.has(e.leftKey) || keys.has(e.rightKey),
  );
  const questions = found.filter((e) => !Object.hasOwn(conceptKinds, e.kind));
  const lookup = new Map(
    (questions.length
      ? await prisma.questionVersion.findMany({
          where: {
            id: {
              in: questions.flatMap((e) =>
                [e.leftKey, e.rightKey].map((k) => JSON.parse(k)[1]),
              ),
            },
          },
          select: {
            id: true,
            stemText: true,
            question: { select: { currentVersionId: true } },
          },
        })
      : []
    ).map((q) => [q.id, q]),
  );
  return found.map((e) => {
    const [l, r] = [e.leftKey, e.rightKey].map((k) => JSON.parse(k));
    const direct = keys.has(e.leftKey);
    const [target, v] = direct ? r : l;
    const term = (pair: string[]) => ({ dimension: pair[0], tag: pair[1] });
    const relation: Relation = Object.hasOwn(conceptKinds, e.kind)
      ? {
          type: "concept",
          kind: e.kind as keyof typeof conceptKinds,
          left: term(l),
          right: term(r),
        }
      : { type: "question", kind: e.kind as "variant", left: l, right: r };
    return {
      relation,
      direct,
      active: e.active,
      revision: e.revision,
      note: e.note,
      title:
        relation.type === "concept"
          ? v
          : (lookup.get(v)?.stemText.slice(0, 72) ?? target),
      stale:
        relation.type === "question" &&
        lookup.get(v)?.question.currentVersionId !== v,
    };
  });
}
