import { AgentOperationSchema, type AgentOperation } from "@/lib/agent-operations";
import type { SkillScope } from "@/lib/contracts/skill-runs";
import { presets, type SkillId, type Workflow } from "@/lib/contracts/teaching-skills";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-errors";

function denied():never {
  throw new ApiError("该操作不在当前步骤或授权范围内，请核对班级、课次与对象。",403);
}

export async function validateSkillScope({semesterId,classId,sessionId,studentId}:SkillScope){
  const klass=await prisma.class.findFirst({where:{id:classId,semesterId,deletedAt:null,semester:{deletedAt:null}},select:{id:true}});
  if(!klass)denied();
  if(sessionId&&!await prisma.classSession.count({where:{id:sessionId,semesterId,classId}}))denied();
  if(studentId&&!await prisma.studentClassEnrollment.count({where:{semesterId,classId,studentId}}))denied();
}

// Never forward an arbitrary nested operation. Reconstruct the allowed read with
// the scope from the persisted run, and validate it with the original contract.
export async function scopedRequest(scope:SkillScope,base:SkillId,raw:Record<string,unknown>,budget?:Workflow["lesson"]):Promise<AgentOperation>{
  const {semesterId,classId,studentId,sessionId}=scope;
  const op=raw.operation;
  if(typeof op!=="string"||!presets[base].tools.includes(op))denied();
  const parse=(q:object)=>{
    const parsed=AgentOperationSchema.safeParse({operation:op,...q});
    if(!parsed.success)throw new ApiError("操作参数不完整，请查阅当前工具的输入契约。",400);
    return parsed.data;
  };
  const student=studentId??raw.studentId;
  for(const [key,value] of Object.entries({semesterId,classId,studentId,sessionId,targetSessionId:sessionId})){
    if(value&&raw[key]!==undefined&&raw[key]!==value)denied();
  }
  if(raw.classIds!==undefined&&(!Array.isArray(raw.classIds)||raw.classIds.length!==1||raw.classIds[0]!==classId))denied();
  const students=async(ids:unknown)=>{
    if(ids===undefined)return studentId?[studentId]:undefined;
    if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(v=>typeof v!=="string"||studentId&&v!==studentId))denied();
    if(await prisma.studentClassEnrollment.count({where:{classId,semesterId,studentId:{in:ids}}})!==ids.length)denied();
    return ids;
  };
  if(raw.history!==undefined&&(base!=="st-research"||op!=="get_question_matrix"||
    typeof raw.history!=="boolean"||!sessionId))denied();
  const sessions=async(ids:unknown)=>{
    if(raw.history===true){
      if(ids!==undefined||raw.sessionId!==undefined)denied();
      const target=await prisma.classSession.findFirst({
        where:{id:sessionId,semesterId,classId},select:{date:true},
      });
      if(!target)denied();
      const previous=await prisma.classSession.findMany({
        where:{semesterId,classId,date:{lt:target.date}},select:{id:true},
        orderBy:[{date:"desc"},{code:"desc"}],take:50,
      });
      if(!previous.length)throw new ApiError("目标日期之前没有本班课次。",422);
      return previous.map(row=>row.id);
    }
    if(ids===undefined)return sessionId?[sessionId]:undefined;
    if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(v=>typeof v!=="string"||sessionId&&v!==sessionId))denied();
    if(await prisma.classSession.count({where:{classId,semesterId,id:{in:ids}}})!==ids.length)denied();
    return ids;
  };
  const pick=(keys:string[])=>Object.fromEntries(keys.filter(k=>raw[k]!==undefined).map(k=>[k,raw[k]]));
  switch(op){
    case "get_research_context":
    case "get_research_dataset":{
      if(studentId)denied();
      const target=sessionId?await prisma.classSession.findFirst({where:{id:sessionId,semesterId,classId,type:"REGULAR"},select:{lessonNumber:true}}):null;
      if(sessionId&&(!target?.lessonNumber||raw.targetLesson!==undefined&&target.lessonNumber!==raw.targetLesson))denied();
      return parse({...pick(["topic","recent","asOf","dataset","offset"]),semesterId,classIds:[classId],targetLesson:target?.lessonNumber??raw.targetLesson});
    }
    case "get_question_matrix":
    case "get_fixed_report":
    case "get_student_profile_analytics":{
      if(raw.viewId||raw.filters)denied();
      const ids=await students(raw.studentIds??(student?[student]:undefined));
      if(op==="get_student_profile_analytics"&&ids?.length!==1)denied();
      return parse({...pick(["reportKind","dateFrom","dateTo","questionIds","classifications","questionVersionMode","denominatorMode"]),
        semesterId,classIds:[classId],sessionIds:await sessions(raw.sessionIds),
        ...(op==="get_student_profile_analytics"?{studentId:ids?.[0],mode:"profile"}:{studentIds:ids})});
    }
    case "resolve_report_selection":return parse({selectionId:raw.selectionId});
    case "compare_question_budget":return parse(pick(["items","minutes","reserved","covered"]));
    case "get_teaching_outline":return parse(pick(["documentId","sectionId","questionId","tag","search","offset"]));
    case "find_annotation_terms":return parse(pick(["dimension","search","offset"]));
    case "get_annotation_guide":return parse({});
    case "read_annotation_batch":return parse(pick(["questionIds"]));
    case "research_question_bank":
      return parse(pick(["terms","match","teacherOnly","school","district","kind","from","to","paperKey","questionId","fullText","search","similarTo","offset","limit"]));
    case "query_questions":
      return parse({...pick(["subject","level","searchText","requiredTags","excludedKnowledgeTags","materialIds","offset","limit","questionId","detailLevel"]),
        requireVerifiedPrerequisites:true,verificationMode:"teacher_only",includeResponses:false,
        excludeUsedForStudentIds:await students(raw.excludeUsedForStudentIds)});
    case "get_question_lineage":return parse({questionId:raw.questionId});
    case "get_question_detail":
      return parse({...pick(["questionId","detailLevel","includeAnswerAnalysis","includeVersionHistory"]),includeResponses:false});
    case "get_lesson_context":
    case "prepare_lesson":
    case "plan_lesson":{
      if(!sessionId||studentId||raw.action!==undefined&&raw.action!=="preview")denied();
      const brief=op==="plan_lesson"?raw.brief:raw;
      if(!brief||typeof brief!=="object"||Array.isArray(brief))throw new ApiError("请提供备课目标和主题范围。",400);
      const b=brief as Record<string,unknown>;
      if(b.selectionSnapshotId||b.responseId||b.progressByStudent)denied();
      const inputs={...Object.fromEntries(["semesterGoal","focusTags","targetCount","coveredPrerequisites","excludedKnowledgeTags","lessonMode","excludeSeen","schoolProgress","subject","materialIds"].filter(k=>k in b).map(k=>[k,b[k]])),
        studentIds:await students(b.studentIds),minutes:raw.minutes??b.minutes??budget?.minutes};
      if(op!=="plan_lesson")return parse({...inputs,targetSessionId:sessionId});
      return parse({...pick(["revision","edits","add","carryMinutes","title"]),targetSessionId:sessionId,action:"preview",brief:inputs,
        minutes:inputs.minutes,walkMinutes:raw.walkMinutes??budget?.walk});
    }
    case "get_session_shortlist":
      if(!sessionId||studentId)denied();
      return parse({targetSessionId:sessionId});
    case "list_session_facts":
    case "get_collection_status":{
      if(studentId)denied();
      const ids=await sessions(raw.sessionIds??(raw.sessionId?[raw.sessionId]:undefined));
      if(!ids?.length)denied();
      return op==="get_collection_status"?parse({sessionIds:ids}):parse({sessionId:ids[0],...pick(["kind","limit","cursor"])});
    }
    case "b5_class_overview":
    case "list_due_commitments":
      if(studentId)denied();
      return op==="b5_class_overview"?parse({classId,semesterId}):parse({classId,through:raw.through});
    case "list_commitments":
    case "b5_student_work":
      if(!student)denied();
      await students([student]);
      return parse({studentId:student,...(op==="b5_student_work"?{classId,semesterId}:{})});
    case "rc_report":
      if(student)await students([student]);
      return parse({semesterId,classId,studentId:student});
    case "list_plans":
      return parse({semesterId,classId,sessionId,studentId,...pick(["limit","cursor"])});
    case "get_feedback_items":{
      if(typeof raw.planId!=="string"||!sessionId||studentId)denied();
      const plan=await prisma.feedbackPlan.findFirst({where:{id:raw.planId,semesterId,classId,sessionId,archivedAt:null},
        select:{items:{select:{classId:true,sessionId:true}}}});
      if(!plan||plan.items.some(i=>i.classId&&i.classId!==classId||i.sessionId&&i.sessionId!==sessionId))denied();
      return parse({planId:raw.planId,...pick(["itemIds","statuses"])});
    }
    default: return denied();
  }
}
