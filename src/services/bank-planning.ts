import { prisma } from "@/lib/prisma";
import { ServiceError } from "./service-error";
import { keyOf } from "@/lib/contracts/question-network";
import {
  planScope,
  reviewRequest,
  tagDecision,
} from "@/lib/contracts/bank-planning";
import { verifyPinnedLessonActivities } from "./lesson-plan-service";

// These are hypotheses attached to an exact span. They do not certify prerequisite coverage.
const clues: [string, string, RegExp][] = [
  ["exam_pattern", "实验方案评价", /实验方案|实验操作|验证.{1,10}性质/],
  ["exam_pattern", "操作目的解释", /目的(?:是|为)|作用(?:是|为)/],
  ["exam_pattern", "工艺流程分析", /工艺流程|工艺如下|流程图|工业流程/],
  ["exam_pattern", "离子方程式书写", /写出.{0,30}离子方程式|离子方程式为/],
  ["exam_pattern", "原因解释", /原因|为什么|解释/],
  ["capability", "信息提取", /由图|根据图|如图|根据表|由表/],
  ["capability", "定量推理", /计算|物质的量之比|质量分数/],
  ["capability", "符号表达", /写出.{0,30}方程式/],
  ["common_pitfall", "少量与过量条件", /少量|足量|过量/],
  ["solution_method", "电子守恒", /电子守恒|得失电子/],
  ["solution_method", "元素守恒", /元素守恒|原子守恒/],
  ["solution_method", "电荷守恒", /电荷守恒/],
  ["response_format", "选择题", /下列.{0,40}(?:正确|错误|符合)/],
  ["knowledge_point", "二氧化硫", /二氧化硫|SO[2₂](?![0-9₀-₉])/],
  ["knowledge_point", "浓硫酸", /浓硫酸/],
  ["knowledge_point", "氧化还原反应", /氧化还原|氧化剂|还原剂/],
];
export function suggest(text: string) {
  return clues.flatMap(([dimension, tag, pattern]) => {
    const evidence = text.match(pattern)?.[0];
    return evidence ? [{ dimension, tag, original: tag, evidence }] : [];
  });
}
async function load(items: { questionId: string; versionId: string }[]) {
  if (new Set(items.map((i) => i.questionId)).size !== items.length)
    throw new ServiceError("候选题目重复", 400);
  const rows = await prisma.questionVersion.findMany({
    where: { id: { in: items.map((i) => i.versionId) } },
    select: {
      id: true,
      questionId: true,
      stemText: true,
      sharedStemText: true,
      answerText: true,
      analysisText: true,
      optionsJson: true,
      question: {
        select: {
          currentVersionId: true,
          annotations: {
            where: { isActive: true },
            select: {
              dimension: true,
              tag: true,
              questionVersionId: true,
              source: true,
              targetPart: true,
            },
          },
        },
      },
    },
  });
  return items.map((i) => {
    const v = rows.find(
      (r) => r.id === i.versionId && r.questionId === i.questionId,
    );
    if (!v || v.question.currentVersionId !== v.id)
      throw new ServiceError("题面已变化，须重新选题", 409);
    return {
      v,
      annotations: v.question.annotations.filter(
        (a) => !a.questionVersionId || a.questionVersionId === v.id,
      ),
    };
  });
}
export async function suggestions(raw: unknown) {
  const { items } = reviewRequest.parse(raw);
  const loaded = await load(items);
  return loaded.flatMap(({ v, annotations }, index) => {
    const text = [
      v.sharedStemText,
      v.stemText,
      v.optionsJson,
      v.analysisText,
    ].join(" ");
    return suggest(text)
      .filter((s) => !annotations.some((a) => keyOf(a) === keyOf(s)))
      .map((s) => ({ ...items[index], ...s, index }));
  });
}
export async function calibrate(raw: unknown) {
  const { items } = tagDecision.parse(raw);
  const pins = [
    ...new Map(
      items.map((i) => [
        i.versionId,
        { questionId: i.questionId, versionId: i.versionId },
      ]),
    ).values(),
  ];
  const valid = await suggestions({ items: pins });
  return prisma.$transaction(async (tx) => {
    let count = 0;
    for (const i of items) {
      if (
        !valid.some(
          (s) =>
            s.questionId === i.questionId &&
            s.versionId === i.versionId &&
            s.dimension === i.dimension &&
            s.original === i.original &&
            s.evidence === i.evidence,
        )
      )
        throw new ServiceError("候选依据或版本已变化", 409);
      if (
        !(await tx.question.count({
          where: { id: i.questionId, currentVersionId: i.versionId },
        }))
      )
        throw new ServiceError("题面已变化", 409);
      const data = {
        questionId: i.questionId,
        questionVersionId: i.versionId,
        dimension: i.dimension,
        tag: i.tag,
        source: "teacher",
        targetPart: null,
      };
      if (
        await tx.questionAnnotation.count({
          where: { ...data, isActive: true },
        })
      )
        continue;
      await tx.questionAnnotation.create({
        data: {
          ...data,
          evidence: i.evidence,
          description: "教师核对 · 规则候选 " + i.original,
        },
      });
      count++;
    }
    return { count };
  });
}
export async function compareBudget(raw: unknown) {
  const { items, minutes, reserved, covered } = planScope.parse(raw);
  if (
    items.some(
      (i) => (i.practiceMinutes ?? 0) + (i.followupMinutes ?? 0) > i.minutes,
    )
  )
    throw new ServiceError("独练和补讲时间之和不得超过整题用时", 400);
  if (reserved > minutes) throw new ServiceError("预留时间超过课时", 400);
  const loaded = await load(items);
  const verified = await verifyPinnedLessonActivities(
    items.map((i, n) => ({ ...i, number: n + 1 })),
    { verificationMode: "teacher_only", excludedKnowledgeTags: [] },
    prisma,
  );
  const rows = loaded.map(({ v, annotations }, index) => {
    const terms = annotations.filter((a) => a.source === "teacher");
    const signatures = new Map<string, Map<string, Set<string>>>();
    for (const mark of terms) {
      const k = mark.targetPart ?? "";
      const m = signatures.get(k) ?? new Map<string, Set<string>>();
      const tags = m.get(mark.dimension) ?? new Set<string>();
      tags.add(mark.tag);
      m.set(mark.dimension, tags);
      signatures.set(k, m);
    }
    const requirements = [
      "knowledge_point",
      "exam_pattern",
      "response_format",
      "cognitive_level",
      "integration",
    ];
    const profiles = [...signatures.values()].filter((m) =>
      requirements.some((k) => m.has(k)),
    );
    const complete =
      profiles.length > 0 &&
      profiles.every((m) => requirements.every((k) => m.has(k)));
    const codes = complete
      ? profiles
          .map((m) =>
            JSON.stringify(
              [
                ...requirements,
                "question_type",
                "capability",
                "difficulty",
                "common_pitfall",
                "context_familiarity",
                "solution_method",
                "prerequisite_knowledge",
              ].map((k) => [...(m.get(k) ?? [])].sort()),
            ),
          )
          .sort()
      : [];
    const prerequisites = verified.verifiedPrerequisitesByKey.get(
      v.questionId + ":" + v.id,
    );
    const missing = prerequisites?.filter((t) => !covered?.includes(t)) ?? [];
    const blocked =
      verified.slotConflicts.find((c) => c.questionId === v.questionId)
        ?.reason ??
      (!prerequisites
        ? "待核先备"
        : missing.length
          ? "未确认已学：" + missing.join("、")
          : !v.answerText?.trim()
            ? "答案待补"
            : null);
    return {
      ...items[index],
      number: index + 1,
      complete,
      codes,
      blocked,
      patterns: [
        ...new Set(
          terms.filter((t) => t.dimension === "exam_pattern").map((t) => t.tag),
        ),
      ],
    };
  });
  const available = minutes - reserved;
  const total = rows.reduce((a, b) => a + b.minutes, 0);
  let remaining = total;
  const alternatives = new Map<number, number>();
  // A conservative comparison, never an automatic edit. Keep at least one representative.
  const order = [...rows].sort(
    (a, b) => Number(!!b.locked) - Number(!!a.locked) || a.minutes - b.minutes,
  );
  const keep = new Map<string, number>();
  for (const r of order) {
    if (!r.complete || r.blocked) continue;
    const key = JSON.stringify(r.codes),
      prior = keep.get(key);
    if (!prior) keep.set(key, r.number);
    else if (!r.locked) alternatives.set(r.number, prior);
  }
  const merge = new Set<number>();
  for (const r of [...order].reverse()) {
    if (remaining > available && alternatives.has(r.number)) {
      const saving =
        r.minutes - (r.practiceMinutes ?? 0) - (r.followupMinutes ?? 0);
      if (!saving) continue;
      remaining -= saving;
      merge.add(r.number);
    }
  }
  return {
    available,
    total,
    remaining,
    over: Math.max(0, remaining - available),
    rows: rows.map(
      ({
        number,
        questionId,
        versionId,
        minutes,
        patterns,
        blocked,
        complete,
        locked,
      }) => ({
        number,
        questionId,
        versionId,
        minutes,
        blocked,
        complete,
        locked,
        patterns,
        compareWith: alternatives.get(number),
        practiceMinutes: items[number - 1].practiceMinutes ?? 0,
        explanationMinutes: minutes - (items[number - 1].practiceMinutes ?? 0),
        followupMinutes: items[number - 1].followupMinutes ?? 0,
        merge: merge.has(number),
        reason:
          blocked ??
          (locked
            ? "教师锁定"
            : !complete
              ? "标注不全，无法判断"
              : merge.has(number)
                ? "超时，存在同标注题，可考虑合讲"
                : alternatives.has(number)
                  ? "同标注，当前无需或无法再压缩"
                  : [...alternatives.values()].includes(number)
                    ? "同组保留题"
                    : "未找到完全匹配的标注"),
        replacementConfirmed: false,
        unique: patterns.filter((t) =>
          rows.every(
            (other) =>
              other.number === number ||
              other.blocked ||
              !other.patterns.includes(t),
          ),
        ),
      }),
    ),
    basis:
      "仅比较教师标注齐全且先备可用的题。整题分钟含独练，合讲保留独练和补讲分钟（未填按零估算），锁定题与待核题仍占总预算。保留练习次数及测评隔离由教师判断。",
  };
}
