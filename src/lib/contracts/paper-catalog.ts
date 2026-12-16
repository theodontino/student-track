import {networkFilter} from "./question-network";
import { z } from "zod";
const id=z.string().trim().min(1).max(200);
const tags=z.array(z.string().trim().min(1).max(120)).max(50);
export const PaperSelectionSchema=z.strictObject({
  searchText:z.string().trim().max(200).default(""),
  subject:id.default("chemistry"),focusTags:tags.default([]),capabilityTags:tags.default([]),
  excludedKnowledgeTags:tags.default([]),coveredPrerequisites:tags.optional(),
  materialIds:z.array(id).min(1).max(50).optional(),level:id.optional(),lessonMode:z.enum(["sync","preview"]).default("sync"),
});
export type PaperSelection=z.infer<typeof PaperSelectionSchema>;
export const PaperCatalogFilterSchema=PaperSelectionSchema.extend({
  network:networkFilter.optional(),usableOnly:z.boolean().default(false),
});
export type PaperCatalogFilter=z.infer<typeof PaperCatalogFilterSchema>;
export const initialPaperCatalogFilter:PaperCatalogFilter={searchText:"",subject:"chemistry",focusTags:[],capabilityTags:[],
  excludedKnowledgeTags:[],lessonMode:"sync",usableOnly:false};
export type TagCount={tag:string;count:number;teacherCount:number};
export type PaperCatalogSummary={
  nominal:number;scopeMatched:number;verified:number;usable:number;annotated:number;teacherAnnotated:number;
  pending:number;analysisComplete:number;newLast30Days:number;papers:number;paperRevisions:number;
  submittedResponses:number;actualUsage:number;asOf:string;
  knowledge:TagCount[];capability:TagCount[];coverage:Array<{knowledge:string;capability:string;count:number;teacherCount:number}>;
  materials:Array<{id:string;title:string;usageScope:string}>;levels:string[];
};
export type CatalogItemStatus={verified:boolean;usable:boolean;reasons:string[];prerequisites:string[];
  submitted:number;graded:number;independentCorrect:number;promptedCorrect:number;actualUsage:number;
  sourceScopes:string[];level:string};
