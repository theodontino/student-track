import {z} from "zod";
const id=z.string().trim().min(1).max(160);
const scope={
  semesterId:id.optional(),
  classIds:z.array(id).min(1).max(6).optional(),
  topic:z.string().trim().min(1).max(80).optional(),
  targetLesson:z.int().positive().optional(),
  asOf:z.iso.date().optional(),
  recent:z.int().min(1).max(12).optional(),
};
export const researchOps=[
  z.strictObject({operation:z.literal("get_research_context"),...scope}),
  z.strictObject({operation:z.literal("get_research_dataset"),...scope,
    dataset:z.enum(["capability","sessions","assets"]),offset:z.int().min(0).max(100000).optional()}),
] as const;
export type ResearchInput=z.infer<typeof researchOps[number]>;
export const researchCatalog=researchOps.map(schema=>({
  name:schema.shape.operation.value,input:z.toJSONSchema(schema,{io:"input"}).properties,
  effect:schema===researchOps[0]?"课前教研首选。一次读取目标课、证据截止、班级能力、缺失与题库索引。":"紧凑研究数据，按能力、课次或题库分页，宿主自行绘图。",
  next:["get_question_matrix","get_question_detail"]
}));
