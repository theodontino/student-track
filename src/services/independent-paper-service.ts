import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { canonicalSha256 } from "@/services/evaluation/canonical-hash";
import { verifyPinnedLessonActivities } from "./lesson-plan-service";
import { bankWordForTargets } from "./bank-word";
import { ServiceError } from "./service-error";

const id=z.string().trim().min(1).max(200);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const tags=z.array(z.string().trim().min(1).max(120)).max(50);
const selectionSchema=z.strictObject({
  searchText:z.string().trim().max(200).default(""),
  subject:id.default("chemistry"), focusTags:tags.default([]), capabilityTags:tags.default([]),
  excludedKnowledgeTags:tags.default([]), coveredPrerequisites:tags.optional(),
  materialIds:z.array(id).min(1).max(50).optional(), lessonMode:z.enum(["sync","preview"]).default("sync"),
});
const saveSchema=z.strictObject({
  basketKey:id,expectedRevision:z.int().nonnegative(),requestKey:id,title:id,
  selection:selectionSchema,items:z.array(z.strictObject({questionId:id,versionId:id,expectedVersionHash:hash.optional()})).max(100),
});
const publishSchema=z.strictObject({
  paperKey:id,expectedRevision:z.int().nonnegative(),requestKey:id,title:id,basketRevisionId:id,expectedContentHash:hash,
});
type DB=PrismaClient|Prisma.TransactionClient;
type Actor={role:"teacher"|"agent";actorId:string};
const OWNER="local_teacher";
function assertTeacher(actor:Actor){if(actor.role!=="teacher"||actor.actorId!==OWNER)throw new ServiceError("仅可信教师可保存正式组卷资产",403);}
const serialize=(v:unknown)=>JSON.parse(JSON.stringify(v));
const versionHash=(v:unknown)=>canonicalSha256(serialize(v));
const includeBasket={items:{orderBy:{position:"asc" as const},include:{version:true,question:{select:{currentVersionId:true,subject:true}}}}} satisfies Prisma.QuestionBasketRevisionInclude;
type LoadedBasket=Prisma.QuestionBasketRevisionGetPayload<{include:typeof includeBasket}>;
function basketDigest(basket:Pick<LoadedBasket,"title"|"selectionJson"|"ownerKey">&{items:Array<Pick<LoadedBasket["items"][number],"position"|"questionId"|"versionId"|"versionHash"|"sourceRefsJson">>}){
  return canonicalSha256({title:basket.title,selection:JSON.parse(basket.selectionJson),ownerKey:basket.ownerKey,
    items:basket.items.map(i=>({position:i.position,questionId:i.questionId,versionId:i.versionId,versionHash:i.versionHash,
      sourceRefs:JSON.parse(i.sourceRefsJson)}))});
}
async function loadBasket(db:DB,id:string){
  const basket=await db.questionBasketRevision.findFirst({where:{id,ownerKey:OWNER},include:includeBasket});
  if(!basket)throw new ServiceError("题篮版本不存在",404);
  if(basketDigest(basket)!==basket.contentHash || basket.items.some((i,index)=>i.position!==index+1||
      i.version.questionId!==i.questionId||versionHash(i.version)!==i.versionHash))
    throw new ServiceError("固定题目版本或题篮内容已变化，不能静默替换",409);
  return basket;
}
function viewBasket(basket:LoadedBasket){
  return {id:basket.id,basketKey:basket.basketKey,revision:basket.revision,title:basket.title,
    selection:selectionSchema.parse(JSON.parse(basket.selectionJson)),contentHash:basket.contentHash,createdAt:basket.createdAt,
    items:basket.items.map(i=>({questionId:i.questionId,versionId:i.versionId,versionHash:i.versionHash,position:i.position,
      sourceRefs:JSON.parse(i.sourceRefsJson),stem:i.version.stemText,shared:i.version.sharedStemText,
      versionNumber:i.version.versionNumber,stale:i.question.currentVersionId!==i.versionId}))};
}
async function verifyBasket(db:DB,basket:LoadedBasket) {
  if(!basket.items.length)throw new ServiceError("空题篮不能成为正式试卷",400);
  const selection=selectionSchema.parse(JSON.parse(basket.selectionJson));
  if(basket.items.some(i=>i.question.subject!==selection.subject))throw new ServiceError("题目超出选定学科",409);
  const check=await verifyPinnedLessonActivities(basket.items.map(i=>({questionId:i.questionId,versionId:i.versionId,number:i.position})),
    {...selection,verificationMode:"teacher_only"},db);
  if(check.slotConflicts.length)throw new ServiceError("正式组卷门禁未通过："+check.slotConflicts.map(c=>c.number+"题 "+c.reason).join("；"),409);
  const prerequisites=[...new Set([...check.verifiedPrerequisitesByKey.values()].flat())];
  if(selection.lessonMode==="sync"&&selection.coveredPrerequisites===undefined&&prerequisites.length)
    throw new ServiceError("同步练习须确认已学先备知识，不能绕过核验",409);
  // Explicitly supplied focus/capability conditions are conjunctive at the asset
  // level: each requested tag must be represented by current pinned annotations.
  const annotations=await db.questionAnnotation.findMany({where:{isActive:true,source:"teacher",questionId:{in:basket.items.map(i=>i.questionId)}},
    select:{questionId:true,questionVersionId:true,dimension:true,tag:true}});
  const pinned=annotations.filter(a=>basket.items.some(i=>i.questionId===a.questionId&&(!a.questionVersionId||a.questionVersionId===i.versionId)));
  const norm=(s:string)=>s.trim().normalize("NFKC").toLowerCase();
  for(const [dimension,requested] of [["knowledge_point",selection.focusTags],["capability",selection.capabilityTags]] as const)
    for(const tag of requested)if(!pinned.some(a=>a.dimension===dimension&&norm(a.tag)===norm(tag)))
      throw new ServiceError("题集未覆盖教师核实的选题标签："+tag,409);
}
export async function saveIndependentBasket(db:PrismaClient,raw:unknown,actor:Actor) {
  assertTeacher(actor);const p=saveSchema.parse(raw);
  if(new Set(p.items.map(i=>i.questionId)).size!==p.items.length)throw new ServiceError("题篮中同一题目不得重复",400);
  const requestHash=canonicalSha256(p);
  return db.$transaction(async tx=>{
    const replay=await tx.questionBasketRevision.findUnique({where:{requestKey:p.requestKey}});
    if(replay){if(replay.ownerKey!==OWNER||replay.requestHash!==requestHash)throw new ServiceError("请求键已绑定其他题篮内容",409);
      return viewBasket(await loadBasket(tx,replay.id));}
    const prior=await tx.questionBasketRevision.findFirst({where:{basketKey:p.basketKey},orderBy:{revision:"desc"}});
    if(prior&&prior.ownerKey!==OWNER)throw new ServiceError("题篮超出授权范围",403);
    if((prior?.revision??0)!==p.expectedRevision)throw new ServiceError("题篮修订已变化，请重新读取",409);
    const versions=await tx.questionVersion.findMany({where:{id:{in:p.items.map(i=>i.versionId)}}});
    const questions=await tx.question.findMany({where:{id:{in:p.items.map(i=>i.questionId)}},select:{id:true,subject:true,
      appearances:{orderBy:{id:"asc"},select:{id:true,materialId:true,questionNo:true,locatorFingerprint:true,pageStart:true,pageEnd:true,
        material:{select:{title:true,usageScope:true,sha256:true}}}}}});
    const items=p.items.map((i,index)=>{
      const v=versions.find(v=>v.id===i.versionId&&v.questionId===i.questionId);
      const q=questions.find(q=>q.id===i.questionId);
      if(!v||!q||q.subject!==p.selection.subject)throw new ServiceError("题目、学科或固定版本不匹配",409);
      const digest=versionHash(v);
      if(i.expectedVersionHash&&i.expectedVersionHash!==digest)throw new ServiceError("原固定版本内容已变化，请重新核对",409);
      return {position:index+1,questionId:q.id,versionId:v.id,versionHash:digest,sourceRefsJson:JSON.stringify(q.appearances)};
    });
    const contentHash=basketDigest({title:p.title,selectionJson:JSON.stringify(p.selection),ownerKey:OWNER,items});
    const row=await tx.questionBasketRevision.create({data:{basketKey:p.basketKey,revision:p.expectedRevision+1,
      title:p.title,selectionJson:JSON.stringify(p.selection),ownerKey:OWNER,contentHash,requestKey:p.requestKey,requestHash,
      items:{create:items}}});
    return viewBasket(await loadBasket(tx,row.id));
  },{timeout:30000});
}
export async function publishIndependentPaper(db:PrismaClient,raw:unknown,actor:Actor) {
  assertTeacher(actor);const p=publishSchema.parse(raw);const requestHash=canonicalSha256(p);
  return db.$transaction(async tx=>{
    const replay=await tx.paperSetRevision.findUnique({where:{requestKey:p.requestKey}});
    if(replay){if(replay.ownerKey!==OWNER||replay.requestHash!==requestHash)throw new ServiceError("请求键已绑定其他正式试卷",409);return replay;}
    const prior=await tx.paperSetRevision.findFirst({where:{paperKey:p.paperKey},orderBy:{revision:"desc"}});
    if(prior&&prior.ownerKey!==OWNER)throw new ServiceError("试卷超出授权范围",403);
    if((prior?.revision??0)!==p.expectedRevision)throw new ServiceError("正式试卷修订已变化",409);
    const basket=await loadBasket(tx,p.basketRevisionId);
    if(basket.contentHash!==p.expectedContentHash)throw new ServiceError("教师确认的题篮版本或内容不一致",409);
    await verifyBasket(tx,basket);
    return tx.paperSetRevision.create({data:{paperKey:p.paperKey,revision:p.expectedRevision+1,requestKey:p.requestKey,requestHash,
      title:p.title,basketRevisionId:basket.id,basketContentHash:basket.contentHash,ownerKey:OWNER,approvedBy:actor.actorId,approvedAt:new Date()}});
  },{timeout:30000});
}
export async function listIndependentPapers(db:DB) {
  const [baskets,papers]=await Promise.all([
    db.questionBasketRevision.findMany({where:{ownerKey:OWNER},orderBy:[{createdAt:"desc"},{revision:"desc"}],take:200,
      select:{id:true,basketKey:true,revision:true,title:true,createdAt:true,contentHash:true,_count:{select:{items:true}}}}),
    db.paperSetRevision.findMany({where:{ownerKey:OWNER},orderBy:[{approvedAt:"desc"},{revision:"desc"}],take:200,
      select:{id:true,paperKey:true,revision:true,title:true,basketRevisionId:true,basketContentHash:true,approvedAt:true}}),
  ]);
  return {baskets,papers};
}
export async function readIndependentBasket(db:DB,revisionId:string) {
  return viewBasket(await loadBasket(db,revisionId));
}
export async function readIndependentPaper(db:DB,revisionId:string) {
  const paper=await db.paperSetRevision.findFirst({where:{id:revisionId,ownerKey:OWNER}});
  if(!paper)throw new ServiceError("正式试卷版本不存在",404);
  const basket=await loadBasket(db,paper.basketRevisionId);
  if(basket.contentHash!==paper.basketContentHash)throw new ServiceError("正式试卷冻结内容失效",409);
  return {paper,basket:viewBasket(basket)};
}
export async function exportIndependentPaper(raw:unknown,actor:Actor) {
  assertTeacher(actor);
  const p=z.strictObject({paperRevisionId:id,expectedContentHash:hash,mode:z.enum(["teacher","student"])}).parse(raw);
  const paper=await prisma.paperSetRevision.findFirst({where:{id:p.paperRevisionId,ownerKey:OWNER}});
  if(!paper||paper.basketContentHash!==p.expectedContentHash)throw new ServiceError("请重新核对所选正式试卷版本",409);
  const basket=await loadBasket(prisma,paper.basketRevisionId);
  if(basket.contentHash!==paper.basketContentHash)throw new ServiceError("正式试卷冻结内容失效",409);
  await verifyBasket(prisma,basket);
  const document=await bankWordForTargets({mode:p.mode,paperTitle:paper.title,targets:basket.items.map(i=>({questionId:i.questionId,versionId:i.versionId}))});
  const rechecked=await loadBasket(prisma,paper.basketRevisionId);
  if(rechecked.contentHash!==paper.basketContentHash)throw new ServiceError("导出期间冻结内容发生变化",409);
  await verifyBasket(prisma,rechecked);
  return document;
}
