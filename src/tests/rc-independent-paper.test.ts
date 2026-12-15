import { afterEach,describe,expect,it } from "vitest";
import { execFileSync } from "node:child_process";
import { prisma } from "@/lib/prisma";
import { saveIndependentBasket,publishIndependentPaper,readIndependentBasket,readIndependentPaper,exportIndependentPaper,listIndependentPapers } from "@/services/independent-paper-service";
const P="test-rc-paper-";
const teacher={role:"teacher" as const,actorId:"local_teacher"};
const agent={role:"agent" as const,actorId:"local_agent"};
async function question(n:number,prereq?:string) {
  const q=await prisma.question.create({data:{id:P+"q"+n,subject:"chemistry",currentVersionId:P+"v"+n}});
  const v=await prisma.questionVersion.create({data:{id:P+"v"+n,questionId:q.id,versionNumber:1,
    changeKind:"initial_capture",stemText:"合成题干 "+n+"：写出离子方程式。",answerText:"合成参考答案 "+n,
    analysisText:"合成解析 "+n,createdBy:"teacher"}});
  await prisma.questionAnnotation.createMany({data:[
    {questionId:q.id,questionVersionId:v.id,dimension:"prerequisite_check",tag:prereq?"checked_with_prerequisites":"checked_none",source:"teacher",isActive:true},
    {questionId:q.id,questionVersionId:v.id,dimension:"capability",tag:"离子方程式",source:"teacher",isActive:true},
    {questionId:q.id,questionVersionId:v.id,dimension:"knowledge_point",tag:"离子反应",source:"teacher",isActive:true},
    ...(prereq?[{questionId:q.id,questionVersionId:v.id,dimension:"prerequisite_knowledge",tag:prereq,source:"teacher",isActive:true}]:[]),
  ]});
  return {questionId:q.id,versionId:v.id};
}
function text(buffer:Buffer){
  return execFileSync("python3",["-c","from docx import Document\nimport io,sys\nd=Document(io.BytesIO(sys.stdin.buffer.read()))\nprint('\\n'.join(p.text for p in d.paragraphs))"],
    {input:buffer,encoding:"utf8"});
}
afterEach(async()=>{
  await prisma.paperSetRevision.deleteMany({where:{paperKey:{startsWith:P}}});
  await prisma.questionBasketRevision.deleteMany({where:{basketKey:{startsWith:P}}});
  await prisma.questionAnnotation.deleteMany({where:{questionId:{startsWith:P}}});
  await prisma.questionVersion.deleteMany({where:{questionId:{startsWith:P}}});
  await prisma.question.deleteMany({where:{id:{startsWith:P}}});
});
describe("RC A independent question assets",()=>{
  it("saves ordered revisions, freezes exact paper versions and exports without fake sessions or usage",async()=>{
    const [a,b]=await Promise.all([question(1),question(2)]);
    const counts=await Promise.all([prisma.classSession.count(),prisma.questionUsageRecord.count()]);
    const input={basketKey:P+"basket",expectedRevision:0,requestKey:P+"request-1",title:"合成独立组卷",
      selection:{searchText:"离子方程式",capabilityTags:["离子方程式"],focusTags:["离子反应"],coveredPrerequisites:[]},items:[b,a]};
    await expect(saveIndependentBasket(prisma,input,agent)).rejects.toThrow("仅可信教师");
    const r1=await saveIndependentBasket(prisma,input,teacher);
    expect(r1.items.map(i=>i.questionId)).toEqual([b.questionId,a.questionId]);
    expect((await saveIndependentBasket(prisma,input,teacher)).id).toBe(r1.id);
    await expect(saveIndependentBasket(prisma,{...input,items:[a,b]},teacher)).rejects.toThrow("请求键");
    const r2=await saveIndependentBasket(prisma,{...input,expectedRevision:1,requestKey:P+"request-2",items:[a,b]},teacher);
    expect((await readIndependentBasket(prisma,r1.id)).items.map(i=>i.questionId)).toEqual([b.questionId,a.questionId]);
    const publish={paperKey:P+"paper",expectedRevision:0,requestKey:P+"paper-1",title:"合成固定试卷",
      basketRevisionId:r1.id,expectedContentHash:r1.contentHash};
    await expect(publishIndependentPaper(prisma,publish,agent)).rejects.toThrow("仅可信教师");
    await expect(publishIndependentPaper(prisma,{...publish,expectedContentHash:r2.contentHash},teacher)).rejects.toThrow("不一致");
    const p1=await publishIndependentPaper(prisma,publish,teacher);
    const p2=await publishIndependentPaper(prisma,{...publish,expectedRevision:1,requestKey:P+"paper-2",basketRevisionId:r2.id,expectedContentHash:r2.contentHash},teacher);
    expect(p2.revision).toBe(2);
    // A newer question revision must never replace the frozen version.
    const v2=await prisma.questionVersion.create({data:{id:P+"v1-new",questionId:a.questionId,versionNumber:2,
      changeKind:"content_revision",stemText:"新版不应进入旧卷",answerText:"新版答案",createdBy:"teacher"}});
    await prisma.question.update({where:{id:a.questionId},data:{currentVersionId:v2.id}});
    const pinned=await readIndependentPaper(prisma,p1.id);
    expect(pinned.basket.items.map(i=>i.versionId)).toEqual([b.versionId,a.versionId]);
    expect(pinned.basket.items[1]?.stale).toBe(true);
    const args={paperRevisionId:p1.id,expectedContentHash:p1.basketContentHash};
    const student=text(await exportIndependentPaper({...args,mode:"student"},teacher));
    const teacherText=text(await exportIndependentPaper({...args,mode:"teacher"},teacher));
    expect(student).toContain("合成固定试卷");
    expect(student.indexOf("合成题干 2")).toBeLessThan(student.indexOf("合成题干 1"));
    expect(student).not.toContain("合成参考答案");
    expect(student).not.toContain("新版不应进入旧卷");
    expect(teacherText).toContain("合成参考答案 1");
    expect(teacherText).toContain("合成解析 2");
    expect(await Promise.all([prisma.classSession.count(),prisma.questionUsageRecord.count()])).toEqual(counts);
    expect((await listIndependentPapers(prisma)).papers.filter(p=>p.paperKey===P+"paper")).toHaveLength(2);
    await expect(prisma.questionBasketItem.updateMany({where:{basketRevisionId:r1.id},data:{position:3}})).rejects.toThrow();
    expect((await readIndependentBasket(prisma,r1.id)).contentHash).toBe(r1.contentHash);
  });
  it("blocks mismatched versions, negative constraints, absent prerequisites and changed frozen content",async()=>{
    const a=await question(3);
    await expect(saveIndependentBasket(prisma,{basketKey:P+"invalid",expectedRevision:0,requestKey:P+"bad",title:"无效",selection:{},items:[{questionId:a.questionId,versionId:P+"missing"}]},teacher)).rejects.toThrow("不匹配");
    const base={basketKey:P+"guard",expectedRevision:0,requestKey:P+"guard-1",title:"合成",selection:{excludedKnowledgeTags:["离子方程式"]},items:[a]};
    const r=await saveIndependentBasket(prisma,base,teacher);
    const publish=(basket:typeof r,key:string)=>publishIndependentPaper(prisma,{paperKey:P+"guardpaper",expectedRevision:0,
      requestKey:P+key,title:"合成",basketRevisionId:basket.id,expectedContentHash:basket.contentHash},teacher);
    await expect(publish(r,"bad-exclusion")).rejects.toThrow("excluded_knowledge_tag");
    const q=await question(4,"电离平衡");
    const r2=await saveIndependentBasket(prisma,{...base,expectedRevision:1,requestKey:P+"guard-2",selection:{coveredPrerequisites:[]},items:[q]},teacher);
    await expect(publish(r2,"bad-prereq")).rejects.toThrow("beyond_covered_prerequisites");
    const r3=await saveIndependentBasket(prisma,{...base,expectedRevision:2,requestKey:P+"guard-3",selection:{coveredPrerequisites:["电离平衡"]},items:[q]},teacher);
    const paper=await publish(r3,"good-prereq");
    await prisma.questionVersion.update({where:{id:q.versionId},data:{stemText:"被改写的旧版"}});
    await expect(exportIndependentPaper({paperRevisionId:paper.id,expectedContentHash:paper.basketContentHash,mode:"student"},teacher)).rejects.toThrow("已变化");
  });
});
