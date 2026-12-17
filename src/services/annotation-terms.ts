import { prisma } from "@/lib/prisma";
import { lookupOp } from "@/lib/contracts/tag-proposals";
import { dimensions, keyOf } from "@/lib/contracts/question-network";

type Term = {
  dimension: string;
  tag: string;
  aliases: string[];
  definition: string;
  correctedFrom: string[];
};
export async function teacherTerms() {
  const [defs, marks, history] = await Promise.all([
    prisma.questionConcept.findMany({
      orderBy: { revision: "desc" },
      distinct: ["dimension", "tag"],
    }),
    prisma.$queryRaw<
      { dimension: string; tag: string }[]
    >`SELECT DISTINCT a.dimension,a.tag FROM QuestionAnnotation a JOIN Question q ON q.id=a.questionId WHERE a.source='teacher' AND a.isActive=1 AND q.currentVersionId IS NOT NULL AND (a.questionVersionId IS NULL OR a.questionVersionId=q.currentVersionId)`,
    prisma.questionTagProposal.findMany({
      where: { status: "accepted", peerQuestionId: null },
      select: { dimension: true, tag: true, acceptedTag: true },
      orderBy: { reviewedAt: "desc" },
      take: 2000,
    }),
  ]);
  const map = new Map<string, Term>();
  for (const d of defs)
    map.set(keyOf(d), {
      dimension: d.dimension,
      tag: d.tag,
      definition: d.definition,
      aliases: JSON.parse(d.aliasesJson),
      correctedFrom: [],
    });
  for (const m of marks)
    if (!map.has(keyOf(m)))
      map.set(keyOf(m), {
        ...m,
        definition: "",
        aliases: [],
        correctedFrom: [],
      });
  for (const h of history) {
    if (!h.acceptedTag || h.acceptedTag === h.tag) continue;
    const t = map.get(keyOf({ dimension: h.dimension, tag: h.acceptedTag }));
    if (t && t.correctedFrom.length < 5 && !t.correctedFrom.includes(h.tag))
      t.correctedFrom.push(h.tag);
  }
  return [...map.values()]
    .filter((t) => Object.hasOwn(dimensions, t.dimension))
    .sort((a, b) => keyOf(a).localeCompare(keyOf(b), "zh"));
}
export async function lookupTerms(raw: unknown) {
  const { dimension, search, offset } = lookupOp.parse(raw);
  const all = (await teacherTerms()).filter(
    (t) =>
      (!dimension || dimension === t.dimension) &&
      (!search ||
        [t.tag, t.definition, ...t.aliases, ...t.correctedFrom].some((s) =>
          s.includes(search),
        )),
  );
  return {
    total: all.length,
    terms: all.slice(offset, offset + 40),
    nextOffset: offset + 40 < all.length ? offset + 40 : null,
    rule: "复用 dimension 和 tag 原文。correctedFrom 是历史修改示例，非等价别名。",
  };
}
