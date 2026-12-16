import { afterEach,describe,expect,it } from "vitest";
import { prisma } from "@/lib/prisma";
import { readPaperCatalog } from "@/services/paper-catalog-service";
import { saveIndependentBasket,publishIndependentPaper } from "@/services/independent-paper-service";
const P="test-rc-catalog-";
const teacher={role:"teacher" as const,actorId:"local_teacher"};
const tag="合成知识 > 电离平衡";
const capability="合成能力推导";
async function seed(n:number,checked:boolean,prereq?:string){
  const id=P+"q"+n,versionId=P+"v"+n;
  await prisma.question.create({data:{id,currentVersionId:versionId,subject:"chemistry",level:n===3?"L1":"L2"}});
  await prisma.questionVersion.create({data:{id:versionId,questionId:id,versionNumber:1,changeKind:"initial_capture",
    stemText:"合成目录检索题"+n,answerText:"合成答案",analysisText:"合成解析",createdBy:"teacher"}});
  await prisma.questionAnnotation.createMany({data:[
    {questionId:id,questionVersionId:versionId,dimension:"knowledge_point",tag,source:"teacher"},
    {questionId:id,questionVersionId:versionId,dimension:"capability",tag:capability,source:checked?"teacher":"ai"},
    ...(checked?[{questionId:id,questionVersionId:versionId,dimension:"prerequisite_check",tag:prereq?"checked_with_prerequisites":"checked_none",source:"teacher"}]:[]),
    ...(prereq?[{questionId:id,questionVersionId:versionId,dimension:"prerequisite_knowledge",tag:prereq,source:"teacher"}]:[]),
  ]});
  return {questionId:id,versionId};
}
afterEach(async()=>{
  await prisma.paperSetRevision.deleteMany({where:{paperKey:{startsWith:P}}});
  await prisma.questionBasketRevision.deleteMany({where:{basketKey:{startsWith:P}}});
  await prisma.questionAnnotation.deleteMany({where:{questionId:{startsWith:P}}});
  await prisma.questionVersion.deleteMany({where:{questionId:{startsWith:P}}});
  await prisma.question.deleteMany({where:{id:{startsWith:P}}});
});
describe("RC A4 real catalog",()=>{
  it("distinguishes nominal, verified and scoped usable assets; only counts actual current tag pairs",async()=>{
    const before=(await readPaperCatalog({},0)).summary;
    const [a,b,c]=await Promise.all([seed(1,true),seed(2,true,"合成先备"),seed(3,false)]);
    // Stale teacher labels must not silently count for the current version.
    const old=P+"v3-old";
    await prisma.questionVersion.create({data:{id:old,questionId:c.questionId,versionNumber:2,changeKind:"content_revision",stemText:"旧合成",createdBy:"teacher"}});
    await prisma.questionAnnotation.create({data:{questionId:c.questionId,questionVersionId:old,dimension:"capability",tag:"过期能力",source:"teacher"}});
    // Some legacy imports store options as objects, while the semantic preview expects strings.
    await prisma.questionVersion.update({ where: { id: a.versionId }, data: { optionsJson: JSON.stringify([{ key: "A", text: "合成选项" }]) } });
    const filter={searchText:"合成目录检索题",focusTags:[tag],capabilityTags:[capability]};
    const full=await readPaperCatalog(filter,0);
    expect(full.summary.nominal-before.nominal).toBe(3);
    expect(full.summary.verified-before.verified).toBe(2);
    expect(full.summary.annotated-before.annotated).toBe(3);
    expect(full.summary.scopeMatched).toBe(3);
    expect(full.summary.usable).toBe(1);
    expect(full.summary.coverage.find(x=>x.knowledge===tag&&x.capability===capability)).toMatchObject({count:3,teacherCount:2});
    expect(full.summary.capability.some(x=>x.tag==="过期能力")).toBe(false);
    expect(full.summary.submittedResponses).toBe(before.submittedResponses);
    expect(full.summary.actualUsage).toBe(before.actualUsage);
    const preview = full.items.find((item) => item.id === a.questionId);
    expect(preview).toMatchObject({ verificationTier: "teacher_verified", semantic: {
      blocks: expect.arrayContaining([{ kind: "text", sourcePart: "options", text: "A. 合成选项" }]),
    } });
    expect(full.items.find(i=>i.id===b.questionId)?.catalog?.reasons).toContain("prerequisite_scope_unconfirmed");
    expect(full.items.find(i=>i.id===c.questionId)?.catalog?.verified).toBe(false);
    const usable=await readPaperCatalog({...filter,coveredPrerequisites:["合成先备"],usableOnly:true},0);
    expect(usable.total).toBe(2);
    expect(new Set(usable.items.map(i=>i.id))).toEqual(new Set([a.questionId,b.questionId]));
    expect((await readPaperCatalog({...filter,excludedKnowledgeTags:["合成先备"],usableOnly:true,coveredPrerequisites:["合成先备"]},0)).total).toBe(1);
    expect((await readPaperCatalog({...filter,level:"L1",usableOnly:true},0)).total).toBe(0);
    // The same scope survives a real basket revision, and formal publication
    // uses the same negative/teacher verification gates, not UI badges.
    const selection={...filter,coveredPrerequisites:["合成先备"],level:"L2"};
    const basket=await saveIndependentBasket(prisma,{basketKey:P+"basket",expectedRevision:0,requestKey:P+"save",title:"合成目录组卷",selection,items:[a,b]},teacher);
    expect(basket.selection).toMatchObject(selection);
    await publishIndependentPaper(prisma,{paperKey:P+"paper",expectedRevision:0,requestKey:P+"publish",title:"合成目录试卷",basketRevisionId:basket.id,expectedContentHash:basket.contentHash},teacher);
    expect((await readPaperCatalog(filter,0)).summary.papers-before.papers).toBe(1);
  });
});

it("paginates and replays a synthetic 1000-question catalog",async()=>{
  const prefix=P+"scale";
  for(let group=0;group<10;group++){
    const ids=Array.from({length:100},(_,index)=>prefix+(100*group+index));
    await prisma.question.createMany({data:ids.map(id=>({id,currentVersionId:id+"v",subject:"chemistry",level:"L2"}))});
    await prisma.questionVersion.createMany({data:ids.map(id=>({id:id+"v",questionId:id,versionNumber:1,
      changeKind:"initial_capture",stemText:id,answerText:"合成",analysisText:"解析",createdBy:"teacher"}))});
  }
  const pages:string[][]=[];
  for(const offset of [0,30,0]){
    const start=performance.now();
    const result=await readPaperCatalog({searchText:prefix,subject:"chemistry"},offset);
    console.info("RC catalog",offset,Math.round(performance.now()-start),"ms",Buffer.byteLength(JSON.stringify(result)),"bytes");
    expect(result.total).toBe(1000);
    pages.push(result.items.map(row=>row.id));
  }
  expect(new Set([...pages[0],...pages[1]]).size).toBe(60);
  expect(pages[2]).toEqual(pages[0]);
},30000);
