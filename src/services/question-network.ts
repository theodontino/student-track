import { relatedLinks, saveLink } from "./question-links";
import { searchQuestionText } from "./question-search-index";
import { examReport } from "./question-exam-report";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "./service-error";
import {
  dimensions,
  keyOf,
  networkEdit,
  type NetworkFilter,
  type Term,
} from "@/lib/contracts/question-network";

const norm = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ");
const conflict = (): never => {
  throw new ServiceError("题目或标注已变更，请刷新核对。", 409);
};
export async function editNetwork(raw: unknown) {
  if ((raw as { action?: string })?.action === "link") return saveLink(raw);
  const data = networkEdit.parse(raw);
  return prisma.$transaction(async (tx) => {
    if (data.action === "exam") {
      const a = await tx.questionSourceAppearance.findUnique({
        where: { id: data.appearanceId },
        select: {
          materialId: true,
          pageStart: true,
          pageEnd: true,
          hasCrossPage: true,
          question: { select: { currentVersionId: true } },
          examHistory: { orderBy: { revision: "desc" }, take: 1 },
        },
      });
      if (
        !a ||
        a.question.currentVersionId !== data.versionId ||
        (a.examHistory[0]?.revision ?? 0) !== data.revision
      )
        return conflict();
      const { action, pages, ...entry } = data;
      let count = 1;
      if (pages) {
        if (
          !a.pageStart ||
          (a.hasCrossPage && !a.pageEnd) ||
          pages.first > a.pageStart ||
          pages.last < (a.pageEnd ?? a.pageStart)
        )
          throw new ServiceError("页码范围须包含当前题的全部页面", 400);
        // Do not overwrite another paper or infer the source of a question crossing the boundary.
        const others = await tx.questionSourceAppearance.findMany({
          where: {
            materialId: a.materialId,
            id: { not: data.appearanceId },
            pageStart: { gte: pages.first, lte: pages.last },
            OR: [
              { pageEnd: { lte: pages.last } },
              { pageEnd: null, hasCrossPage: false },
            ],
            examHistory: { none: {} },
            question: { currentVersionId: { not: null } },
          },
          select: {
            id: true,
            question: { select: { currentVersionId: true } },
          },
        });
        if (others.length > 300)
          throw new ServiceError("本次范围超过 300 题，请缩小页码范围", 400);
        for (const link of others) {
          await tx.examAttribution.create({
            data: {
              ...entry,
              appearanceId: link.id,
              versionId: link.question.currentVersionId!,
              revision: 1,
            },
          });
          count++;
        }
      }
      await tx.examAttribution.create({
        data: { ...entry, revision: entry.revision + 1 },
      });
      return { action, count };
    }
    const { dimension, tag } = data;
    if (!Object.hasOwn(dimensions, dimension))
      throw new ServiceError("请使用题库支持的标注类型", 400);
    if (data.action === "define") {
      const prior = await tx.questionConcept.findFirst({
        where: { dimension, tag },
        orderBy: { revision: "desc" },
      });
      if ((prior?.revision ?? 0) !== data.revision) return conflict();
      if (
        !(await tx.questionAnnotation.count({
          where: { dimension, tag, isActive: true },
        }))
      )
        return conflict();
      await tx.questionConcept.create({
        data: {
          dimension,
          tag,
          definition: data.definition,
          aliasesJson: JSON.stringify([...new Set(data.aliases)]),
          revision: data.revision + 1,
        },
      });
    } else {
      const { questionId, versionId } = data;
      if (
        !(await tx.question.count({
          where: {
            id: questionId,
            currentVersionId: versionId,
            versions: { some: { id: versionId } },
          },
        }))
      )
        return conflict();
      const ann = {
        questionId,
        questionVersionId: versionId,
        dimension,
        tag,
        source: "teacher",
        targetPart: data.part || null,
      };
      if (
        !(await tx.questionAnnotation.count({
          where: { ...ann, isActive: true },
        }))
      )
        await tx.questionAnnotation.create({ data: ann });
    }
    return { action: data.action };
  });
}

type Mark = Term & {
  questionId: string;
  targetPart: string | null;
  source: string;
};
function covers(marks: Mark[], f: NetworkFilter) {
  const terms = f.terms ?? [];
  if (!terms.length) return true;
  const hit = (m: Mark, t: Term) =>
    m.dimension === t.dimension && m.tag === t.tag;
  if (f.match === "any") return terms.some((t) => marks.some((m) => hit(m, t)));
  if (f.match === "same_part")
    return marks.some((p) =>
      terms.every((t) =>
        marks.some((m) => m.targetPart === p.targetPart && hit(m, t)),
      ),
    );
  return terms.every((t) => marks.some((m) => hit(m, t)));
}

// Read the current, active annotation links only. No student response or private note is loaded.
export async function network(
  f: NetworkFilter,
  offset = 0,
  limit = 16,
  subject = "chemistry",
) {
  if (f.from && f.to && f.from > f.to)
    throw new ServiceError("起始年份不能晚于结束年份", 400);
  const textIds = f.fullText ? await searchQuestionText(f.fullText) : null;
  const [links, defs, places, items] = await Promise.all([
    prisma.$queryRaw<
      Mark[]
    >`SELECT a.questionId,a.dimension,a.tag,a.targetPart,a.source
      FROM QuestionAnnotation a JOIN Question q ON q.id=a.questionId
      WHERE q.subject=${subject} AND (${f.questionId ?? null} IS NULL OR q.id=${f.questionId ?? null}) AND a.isActive=1 AND q.currentVersionId IS NOT NULL
      AND (a.questionVersionId IS NULL OR a.questionVersionId=q.currentVersionId)
      AND a.dimension NOT IN ('image_semantics','prerequisite_check')`,
    prisma.questionConcept.findMany({
      orderBy: { revision: "desc" },
      distinct: ["dimension", "tag"],
    }),
    prisma.questionSourceAppearance.findMany({
      where: { question: { subject }, questionId: f.questionId },
      select: {
        id: true,
        questionId: true,
        maxScore: true,
        questionNo: true,
        pageStart: true,
        material: { select: { title: true } },
        examHistory: { orderBy: { revision: "desc" }, take: 1 },
      },
    }),
    prisma.question.findMany({
      where: { subject, id: f.questionId, currentVersionId: { not: null } },
      select: { id: true, currentVersionId: true },
      orderBy: { id: "asc" },
    }),
  ]);
  const dictionary = new Map(
    defs.map((d) => [
      keyOf(d),
      {
        definition: d.definition,
        aliases: JSON.parse(d.aliasesJson) as string[],
        revision: d.revision,
      },
    ]),
  );
  const byQuestion = new Map<string, Mark[]>();
  for (const m of links) {
    if (f.teacherOnly && m.source !== "teacher") continue;
    const group = byQuestion.get(m.questionId) ?? [];
    group.push(m);
    byQuestion.set(m.questionId, group);
  }
  const ref = new Map(items.map((i) => [i.id, i.currentVersionId]));
  const seeds = new Set((byQuestion.get(f.similarTo ?? "") ?? []).map(keyOf));
  const anchor = f.questionId ?? f.similarTo;
  const connections = await relatedLinks(
    f.terms ?? [],
    anchor,
    ref.get(anchor ?? ""),
  );
  const linked = new Set(
    connections.flatMap((l) =>
      l.active && !l.stale && l.relation.type === "question"
        ? [l.direct ? l.relation.right[0] : l.relation.left[0]]
        : [],
    ),
  );
  const filtered = !!(
    f.district ||
    f.school ||
    f.kind ||
    f.from ||
    f.to ||
    f.paperKey
  );
  const sources = new Map<string, typeof places>();
  for (const p of places) {
    const e = p.examHistory[0];
    if (
      filtered &&
      (!e ||
        e.versionId !== ref.get(p.questionId) ||
        (f.district && f.district !== e.district) ||
        (f.school && f.school !== e.school) ||
        (f.kind && f.kind !== e.kind) ||
        (f.from && e.year < f.from) ||
        (f.to && e.year > f.to) ||
        (f.paperKey && e.paperKey !== f.paperKey))
    )
      continue;
    const group = sources.get(p.questionId) ?? [];
    group.push(p);
    sources.set(p.questionId, group);
  }
  const hits: { id: string; shared: number }[] = [];
  const facets = new Map<
    string,
    Term & { questions: number; teachers: number }
  >();
  const papers = new Map<
    string,
    {
      paperKey: string;
      school: string;
      district: string;
      year: number;
      kind: string;
      ids: Set<string>;
    }
  >();
  const needle = norm(f.search ?? "");
  for (const { id } of items) {
    if (
      (f.questionId && id !== f.questionId) ||
      (filtered && !sources.has(id)) ||
      f.similarTo === id
    )
      continue;
    if (textIds && !textIds.has(ref.get(id)!)) continue;
    const marks = byQuestion.get(id) ?? [];
    if (!covers(marks, f)) continue;
    const keys = new Set(marks.map(keyOf));
    const shared = [...keys].filter((k) => seeds.has(k)).length;
    if (f.similarTo && !shared && !linked.has(id)) continue;
    if (
      needle &&
      !marks.some((m) =>
        [m.tag, ...(dictionary.get(keyOf(m))?.aliases ?? [])].some((t) =>
          norm(t).includes(needle),
        ),
      )
    )
      continue;
    hits.push({ id, shared });
    for (const k of keys) {
      const { dimension, tag } = marks.find((m) => keyOf(m) === k)!;
      const count = facets.get(k) ?? {
        dimension,
        tag,
        questions: 0,
        teachers: 0,
      };
      count.questions++;
      if (marks.some((m) => keyOf(m) === k && m.source === "teacher"))
        count.teachers++;
      facets.set(k, count);
    }
    for (const p of sources.get(id) ?? []) {
      const exam = p.examHistory[0];
      if (!exam || exam.versionId !== ref.get(id)) continue;
      const { paperKey, school, district, year, kind } = exam;
      const k = JSON.stringify([paperKey, school, district, year, kind]);
      const group = papers.get(k) ?? {
        paperKey,
        school,
        district,
        year,
        kind,
        ids: new Set<string>(),
      };
      group.ids.add(id);
      papers.set(k, group);
    }
  }
  if (f.similarTo)
    hits.sort(
      (a, b) =>
        Number(linked.has(b.id)) - Number(linked.has(a.id)) ||
        b.shared - a.shared,
    );
  if (f.match === "any" && f.terms?.length && limit === 0) {
    // Keep disjoint alternatives selectable while the counters reflect the current result.
    for (const marks of byQuestion.values())
      for (const { tag, dimension } of marks) {
        const key = keyOf({ tag, dimension });
        if (!facets.has(key))
          facets.set(key, { tag, dimension, questions: 0, teachers: 0 });
      }
  }
  const terms = [...facets.values()].sort(
    (a, b) => b.questions - a.questions || a.tag.localeCompare(b.tag, "zh-CN"),
  );
  const describe = <T extends Term>(m: T) => ({
    ...m,
    ...dictionary.get(keyOf(m)),
  });
  const page = hits.slice(offset, offset + limit);
  const evidence = page.map(({ id, shared }) => ({
    questionId: id,
    versionId: ref.get(id),
    shared,
    tags: (byQuestion.get(id) ?? []).map(
      ({ tag, dimension, source, targetPart }) => ({
        tag,
        dimension,
        source,
        targetPart,
      }),
    ),
    sources: (sources.get(id) ?? []).map((p) => ({
      appearanceId: p.id,
      title: p.material.title,
      number: p.questionNo,
      page: p.pageStart,
      maxScore: p.maxScore,
      exam: p.examHistory[0] ?? null,
      stale:
        !!p.examHistory.length && p.examHistory[0].versionId !== ref.get(id),
    })),
  }));
  return {
    connections,
    examReport:
      f.questionId || f.similarTo
        ? []
        : examReport(sources, ref, new Set(hits.map((h) => h.id))),
    ids: hits.map((h) => h.id),
    total: hits.length,
    evidence,
    terms: terms.map(describe),
    selected: (f.terms ?? []).map(describe),
    papers: [...papers.values()].map(({ ids, ...p }) => ({
      ...p,
      questions: ids.size,
    })),
    nextOffset: offset + limit < hits.length ? offset + limit : null,
  };
}
export async function researchBank(
  f: NetworkFilter,
  offset?: number,
  limit?: number,
) {
  const {
    total,
    evidence,
    terms,
    papers,
    nextOffset,
    selected,
    connections,
    examReport,
  } = await network(f, offset, limit);
  return {
    total,
    nextOffset,
    evidence,
    selected,
    connections: connections
      .filter((c) => c.active)
      .map(({ relation, direct, stale, title }) => ({
        relation,
        direct,
        stale,
        title,
      })),
    examReport,
    terms: terms.slice(0, 30),
    termCount: terms.length,
    papers: papers.slice(0, 30),
    paperCount: papers.length,
    basis:
      "当前版本及通用标签。试卷按教师登记的卷名、学校、地区、年份与考试类型分组，按题去重，频次为已登记样本的命中卷/登记卷，不推断区域考频。分值仅累计已知题号整题分，非考点独占分值。shared 是共有标签数，不代表等价。",
  };
}
