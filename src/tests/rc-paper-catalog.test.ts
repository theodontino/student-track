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

import {editNetwork,network,researchBank} from "@/services/question-network";
import {POST as updateNetwork} from "@/app/api/questions/network/route";

it("searches current question links without merging distinct parts or AI and teacher evidence",async()=>{
  const a=await seed(41,true),b=await seed(42,false);
  const method={dimension:"solution_method",tag:P+"守恒"};
  const pattern={dimension:"exam_pattern",tag:P+"SO₂ 转化"};
  const terms=[method,pattern];
  for(const q of [a,b]){
    await editNetwork({action:"annotate",...q,...method,part:"1"});
    await editNetwork({action:"annotate",...q,...pattern,part:q===a?"1":"2"});
  }
  expect((await network({terms,match:"same_part"})).ids).toEqual([a.questionId]);
  expect((await network({terms})).total).toBe(2);
  expect((await network({terms:[method,{dimension:"exam_pattern",tag:"test-missing"}],match:"any"})).total).toBe(2);
  expect((await network({terms,similarTo:a.questionId})).ids).toEqual([b.questionId]);
  expect((await network({terms:[method,{dimension:"capability",tag:capability}],teacherOnly:true})).total).toBe(1);
  expect((await readPaperCatalog({network:{search:P+"SO2"}},0)).total).toBe(2);
  const edit={action:"define",...method,aliases:[P+"别名"],definition:"合成",revision:0};
  try{
    await editNetwork(edit);
    await expect(editNetwork(edit)).rejects.toMatchObject({status:409});
    expect((await researchBank({search:P+"别名"})).total).toBe(2);
    await prisma.question.update({where:{id:a.questionId},data:{currentVersionId:null}});
    expect((await researchBank({terms})).total).toBe(1);
    expect((await updateNetwork(new Request("http://localhost",{method:"POST",headers:{authorization:"Bearer test"},body:JSON.stringify(edit)}))).status).toBe(403);
  }finally{await prisma.questionConcept.deleteMany({where:method})}
});

it("keeps exam metadata on the correct appearance within a combined PDF",async()=>{
  const a=await seed(61,true),b=await seed(62,true);
  const materialId=P+"collection",mimeType="application/pdf";
  await prisma.questionAsset.create({data:{id:materialId,sha256:materialId,mimeType,assetKind:"source_material",relativeLocator:"test",sizeBytes:1}});
  try{
    await prisma.sourceMaterial.create({data:{id:materialId,fileAssetId:materialId,sha256:materialId,mimeType,title:"合成合订卷",sourceKind:"pdf"}});
    for(const q of [a,b]){
      const {id}=await prisma.questionSourceAppearance.create({data:{materialId,questionId:q.questionId,locatorFingerprint:q.questionId,questionNo:"1"}});
      const data={action:"exam",appearanceId:id,versionId:q.versionId,year:2025,school:q===a?"test-A":"test-B",district:P,kind:"月考",paperKey:"合成卷",revision:0};
      await editNetwork(data);
      await expect(editNetwork(data)).rejects.toMatchObject({status:409});
    }
    const res=await network({district:P,school:"test-A",from:2025,to:2025});
    expect(res.ids).toEqual([a.questionId]);
    expect(res.papers).toHaveLength(1);
    expect((await network({district:P,to:2024})).total).toBe(0);
  }finally{
    await prisma.sourceMaterial.deleteMany({where:{id:materialId}});
    await prisma.questionAsset.deleteMany({where:{id:materialId}});
  }
});

it("bulk registers only unassigned occurrences fully inside the selected pages",async()=>{
  const materialId=P+"pages",mimeType="application/pdf";
  await prisma.questionAsset.create({data:{id:materialId,sha256:materialId,mimeType,assetKind:"source_material",relativeLocator:"test",sizeBytes:1}});
  try{
    await prisma.sourceMaterial.create({data:{id:materialId,fileAssetId:materialId,sha256:materialId,mimeType,title:"合成合订卷",sourceKind:"pdf"}});
    for(let i=1;i<=4;i++){
      const q=await seed(70+i,true);
      await prisma.questionSourceAppearance.create({data:{id:q.questionId,materialId,questionId:q.questionId,locatorFingerprint:q.questionId,questionNo:String(i),pageStart:i,pageEnd:i===3?4:i}});
    }
    const data={action:"exam",appearanceId:P+"q71",versionId:P+"v71",year:2025,school:"test-A",district:P,kind:"月考",paperKey:"合成卷",revision:0,pages:{first:1,last:3}};
    expect(await editNetwork(data)).toMatchObject({count:2});
    expect((await network({district:P})).ids).toEqual([P+"q71",P+"q72"]);
    await expect(editNetwork({...data,revision:1,pages:{first:2,last:4}})).rejects.toMatchObject({status:400});
  }finally{
    await prisma.sourceMaterial.deleteMany({where:{id:materialId}});
    await prisma.questionAsset.deleteMany({where:{id:materialId}});
  }
});
