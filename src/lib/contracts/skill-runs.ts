import {z} from "zod";
import type {SkillId} from "./teaching-skills";

const id=z.string().trim().min(1).max(200);
const revision=z.int().positive();
const requestKey=z.string().trim().min(8).max(200);
const text=z.string().trim().min(1).max(2000);
const scope={
  skills:z.array(z.strictObject({id,revision})).min(1).max(7),
  semesterId:id,classId:id,studentId:id.optional(),sessionId:id.optional(),
};
export const skillOps=[
  z.strictObject({operation:z.literal("list_teaching_skills")}),
  z.strictObject({operation:z.literal("compose_teaching_skills"),...scope}),
  z.strictObject({operation:z.literal("start_skill_run"),...scope,goal:text,requestKey}),
  z.strictObject({operation:z.literal("get_skill_run"),runId:id}),
  z.strictObject({operation:z.literal("step_skill_run"),runId:id,requestKey,expectedRevision:revision,
    action:z.enum(["call","advance","blocked","failed","resume"]),request:z.record(z.string(),z.unknown()).optional(),note:text.optional()}),
] as const;
export type SkillOp=z.output<typeof skillOps[number]>;
export type SkillScope=Pick<Extract<SkillOp,{operation:"start_skill_run"}>,"semesterId"|"classId"|"studentId"|"sessionId">;
export const reviewSchema=z.strictObject({runId:id,expectedRevision:revision,
  rating:z.enum(["accepted","rework","rejected"]),reason:text,interventions:z.int().nonnegative()});
export type SkillRunSummary=SkillScope & {
  id:string;goal:string;revision:number;state:"active"|"blocked"|"failed"|"completed";current:number;
  steps:{id:string;name:string;base:SkillId;revision:number;version:string;method:string|null}[];
  events:{at:string;action:string;operation?:string;ok:boolean;note?:string;elapsedMs?:number;index:number;fingerprint?:string}[];
  review?:Pick<z.output<typeof reviewSchema>,"rating"|"reason"|"interventions">&{at:string};
  usage:{tokens:number|null;cost:number|null};createdAt:string;updatedAt:string;
};
export const skillCatalog=skillOps.map(schema=>{
  const name=schema.shape.operation.value;
  const effect={
    list_teaching_skills:"Discover current teaching presets and enabled, explicitly shared teacher workflows.",
    compose_teaching_skills:"Resolve an ordered composition and scope without starting a run.",
    start_skill_run:"Start a version-pinned skill run. Not approval or delegated write authority.",
    get_skill_run:"Read progress and current instructions. No access to teacher review notes.",
    step_skill_run:"Call a scoped read or preview. Advance with a summary, report failure or resume.",
  }[name];
  return {name,input:z.toJSONSchema(schema,{io:"input"}).properties,effect,next:[] as string[]};
});
