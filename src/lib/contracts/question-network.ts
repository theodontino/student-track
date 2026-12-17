import { z } from "zod";
const word = z.string().trim().min(1).max(200);
export const dimensions: Record<string, string> = {
  knowledge_point: "知识点",
  question_type: "题型",
  exam_pattern: "考法",
  solution_method: "解题方法",
  capability: "能力",
  prerequisite_knowledge: "先备",
  common_pitfall: "易错点",
  response_format: "作答形式",
  cognitive_level: "考查深度",
  integration: "综合程度",
  context_familiarity: "情境熟悉度",
  difficulty: "题目标注难度",
};
const term = z.strictObject({ dimension: word, tag: word });
const year = z.int().min(1900).max(2200);
export const networkFilter = z.strictObject({
  terms: z.array(term).max(12).optional(),
  match: z.enum(["any", "all", "same_part"]).optional(),
  teacherOnly: z.boolean().optional(),
  school: word.optional(),
  district: word.optional(),
  kind: word.optional(),
  from: year.optional(),
  to: year.optional(),
  paperKey: word.optional(),
  similarTo: word.optional(),
  questionId: word.optional(),
  search: word.optional(),
  fullText: word.optional(),
});
export type NetworkFilter = z.infer<typeof networkFilter>;
export type Term = z.infer<typeof term>;
export const networkOperation = networkFilter.extend({
  operation: z.literal("research_question_bank"),
  offset: z.int().min(0).optional(),
  limit: z.int().min(1).max(40).optional(),
});
const revision = z.int().nonnegative();
export const networkEdit = z.discriminatedUnion("action", [
  term.extend({
    action: z.literal("define"),
    revision,
    definition: z.string().trim().max(800),
    aliases: z.array(word).max(20),
  }),
  term.extend({
    action: z.literal("annotate"),
    questionId: word,
    versionId: word,
    part: z.string().trim().max(100),
  }),
  z.strictObject({
    action: z.literal("exam"),
    appearanceId: word,
    versionId: word,
    revision,
    paperKey: word,
    school: word,
    district: word,
    kind: word,
    year,
    pages: z
      .strictObject({ first: z.int().positive(), last: z.int().positive() })
      .optional(),
  }),
]);
export const keyOf = (t: Term) => JSON.stringify([t.dimension, t.tag]);
export const conceptKinds = {
  parent: "上级",
  requires: "先备",
  confusable: "易混淆",
  related: "关联",
} as const;
export const questionKinds = {
  same_source: "同源",
  isomorphic: "同构",
  progression: "进阶题（左题由右题递进）",
  variant: "变式",
  near: "近似",
} as const;
export const linkNames = { ...conceptKinds, ...questionKinds };
export const linkEdit = z.strictObject({
  action: z.literal("link"),
  revision,
  active: z.boolean(),
  note: z.string().trim().max(300),
  relation: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("concept"),
      kind: z.enum(["parent", "requires", "confusable", "related"]),
      left: term,
      right: term,
    }),
    z.strictObject({
      type: z.literal("question"),
      kind: z.enum(["same_source", "isomorphic", "variant", "near", "progression"]),
      left: z.tuple([word, word]),
      right: z.tuple([word, word]),
    }),
  ]),
});
