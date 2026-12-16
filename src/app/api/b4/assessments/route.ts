import { traceOperation } from "@/services/b4-ui/operation-trace";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { confirmSchoolIdentity, confirmSchoolExam, revokeSchoolExam, previewOpportunityWindow, confirmOpportunityWindow, revokeOpportunityWindow, listConfirmedEvaluationFacts } from "@/services/evaluation/confirmed-evidence";
import { runScoringComparison } from "@/services/evaluation/scoring-comparison";
import { previewIdentitySources,confirmEpisodeIdentity,confirmCommunicationAssessment } from "@/services/evaluation/episode-identity";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";
import {
  activateScoringRule, evaluateFormalSource,listProductionSources,
  approveAssessmentCandidate,
  deleteAssessmentByTeacher,
  queryEffectiveStudentDimensions,
  registerFormalScoringRules,
  rejectAssessmentCandidate,
  revokeEffectiveAssessment,
  submitFormalAssessmentCandidate,
} from "@/services/evaluation/formal-assessment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";



const postActionSchema = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("evaluate_source"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.strictObject({action:z.literal("confirm_episode_identity"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.strictObject({action:z.literal("confirm_communication_assessment"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({action:z.literal("confirm_school_identity"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({action:z.literal("confirm_school_exam"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({action:z.literal("revoke_school_exam"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({action:z.literal("confirm_opportunities"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({action:z.literal("revoke_opportunities"),semesterId:z.string().min(1),payload:z.unknown()}),
  z.object({ action: z.literal("register_rules"), rules: z.unknown() }),
  z.object({
    action: z.literal("activate_rules"),
    rulesId: z.string().min(1),
    scopeKey: z.string().optional(),
    note: z.string().optional(),
  }),
  z.object({
    action: z.literal("submit_candidate"),
    semesterId: z.string().min(1),
    candidate: z.unknown(),
  }),
  z.object({
    action: z.literal("approve"),
    assessmentId: z.string().min(1),
    approvalRef: z.string().min(1),
    effectiveMultiplier: z.number().finite().nonnegative().nullable().optional(),
    effectiveReason:z.string().trim().min(1).max(1000).optional(),
    revokePrevious: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("reject"),
    assessmentId: z.string().min(1),
    closureRef: z.string().min(1),
  }),
  z.object({
    action: z.literal("revoke"),
    assessmentId: z.string().min(1),
    closureRef: z.string().min(1),
  }),
]);

function serializeAssessment(row: Record<string, unknown>) {
  return JSON.parse(
    JSON.stringify(row, (_, v) => (typeof v === "bigint" ? Number(v) : v)),
  );
}

// Only internal calibration builds expose the experimental controls.
const experiments = process.env.STUDENT_TRACK_INTERNAL_CALIBRATION === "1";

export async function GET(request: NextRequest) {
  try {
    const studentId = request.nextUrl.searchParams.get("studentId")?.trim();
    const semesterId = request.nextUrl.searchParams.get("semesterId")?.trim();
    if (!studentId || !semesterId) {
      throw new ServiceError("缺少必填查询参数 studentId 或 semesterId", 400);
    }
    const auth = await resolveLocalTeacherB4Authorization(semesterId);
    if (!auth.studentIds.includes(studentId)) {
      throw new ServiceError("无权查询该学生评价数据", 403);
    }
    const mode=request.nextUrl.searchParams.get("mode");
    const access={...auth,semesterId};
    if(mode==="production_sources")return NextResponse.json(await listProductionSources(prisma,studentId,access),{headers:{"Cache-Control":"no-store"}});
    if(mode==="identity_sources"){
      const [identity,active]=await Promise.all([previewIdentitySources(prisma,studentId,access),
        prisma.scoringRuleActivation.findUnique({where:{scopeKey:"global"},select:{rulesId:true}})]);
      const rows=active?await prisma.communicationAssessment.findMany({where:{studentId,rulesId:active.rulesId},orderBy:{revision:"desc"}}):[];
      return NextResponse.json({...identity,rulesId:active?.rulesId??null,communicationAssessments:rows},{headers:{"Cache-Control":"no-store"}});
    }
    if(!experiments && (mode==="rule_comparison" || mode==="rule_history")) throw new ServiceError("当前版本未开放实验评分配置",403);
    if(mode==="rule_comparison"){
      const params=request.nextUrl.searchParams;
      return NextResponse.json(await runScoringComparison(prisma,{
        studentId,baselineRulesId:params.get("baselineRulesId"),experimentRulesId:params.get("experimentRulesId"),
        scope:params.get("comparisonScope")??"student",classId:params.get("classId")??undefined,
        asOfMs:Number(params.get("asOfMs")),previousAsOfMs:params.has("previousAsOfMs")?Number(params.get("previousAsOfMs")):undefined,
      },access),{headers:{"Cache-Control":"no-store"}});
    }
    if(mode==="rule_history")return NextResponse.json(await prisma.scoringRuleActivationHistory.findMany({
      where:{scopeKey:"global"},orderBy:{activatedAt:"desc"},include:{rules:{select:{id:true,version:true,contentHash:true}}}
    }),{headers:{"Cache-Control":"no-store"}});
    if(mode==="opportunity_preview") {
      const preview=await previewOpportunityWindow(prisma,{
        studentId,classId:request.nextUrl.searchParams.get("classId"),
        dimension:request.nextUrl.searchParams.get("dimension"),
        from:request.nextUrl.searchParams.get("from"),through:request.nextUrl.searchParams.get("through"),
      },{...auth,semesterId});
      return NextResponse.json(preview,{headers:{"Cache-Control":"no-store"}});
    }
    const [effective, candidates, evidence, rules] = await Promise.all([
      queryEffectiveStudentDimensions(prisma, { studentId }),
      prisma.eventAssessment.findMany({
        where: { studentId },
        orderBy: [{ createdAt: "desc" }],
        take: 50,
      }),
      listConfirmedEvaluationFacts(prisma,studentId,{...auth,semesterId}),
      experiments ? prisma.scoringRuleVersion.findMany({select:{id:true,version:true,contentHash:true,configJson:true},orderBy:{createdAt:"desc"}}) : [],
    ]);
    return NextResponse.json(
      {
        effective,evidence,rules,experiments,
        assessments: candidates.map((c) => serializeAssessment(c as unknown as Record<string, unknown>)),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return questionBankRouteError(error, "查询学生正式评价失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = postActionSchema.parse(body);
    if(!experiments && (parsed.action==="register_rules" || parsed.action==="activate_rules")) throw new ServiceError("当前版本未开放实验评分配置",403);
    return await traceOperation("assessments."+parsed.action,parsed,async()=>{
    const actor = await requireB5Actor(request.headers, parsed.action === "submit_candidate"||parsed.action==="evaluate_source");

    switch (parsed.action) {
      case "evaluate_source":
      case "confirm_episode_identity":
      case "confirm_communication_assessment": {
        const access={...await resolveLocalTeacherB4Authorization(parsed.semesterId),semesterId:parsed.semesterId};
        const handlers={evaluate_source:evaluateFormalSource,confirm_episode_identity:confirmEpisodeIdentity,
          confirm_communication_assessment:confirmCommunicationAssessment};
        const result=await handlers[parsed.action](prisma,parsed.payload,access,actor);
        return NextResponse.json({result:serializeAssessment(result as unknown as Record<string,unknown>)},{status:201,headers:{"Cache-Control":"no-store"}});
      }
      case "confirm_school_identity":
      case "confirm_school_exam":
      case "revoke_school_exam":
      case "confirm_opportunities":
      case "revoke_opportunities": {
        const access={...await resolveLocalTeacherB4Authorization(parsed.semesterId),semesterId:parsed.semesterId};
        const handlers={
          confirm_school_identity:confirmSchoolIdentity,confirm_school_exam:confirmSchoolExam,
          revoke_school_exam:revokeSchoolExam,confirm_opportunities:confirmOpportunityWindow,
          revoke_opportunities:revokeOpportunityWindow,
        };
        const result=await handlers[parsed.action](prisma,parsed.payload,access,actor);
        return NextResponse.json({evidence:result},{status:201,headers:{"Cache-Control":"no-store"}});
      }
      case "register_rules": {
        if (actor.role !== "teacher") throw new ServiceError("仅教师可注册评分规则", 403);
        const created = await registerFormalScoringRules(prisma, parsed.rules);
        return NextResponse.json({ rule: created }, { status: 201 });
      }
      case "activate_rules": {
        const activation = await activateScoringRule(prisma, {
          rulesId: parsed.rulesId,
          scopeKey: parsed.scopeKey,
          note: parsed.note,
          actor,
        });
        return NextResponse.json({ activation });
      }
      case "submit_candidate": {
        const auth = await resolveLocalTeacherB4Authorization(parsed.semesterId);
        const created = await submitFormalAssessmentCandidate(prisma, parsed.candidate, {
          ...auth,
          semesterId: parsed.semesterId,
        });
        return NextResponse.json(
          { assessment: serializeAssessment(created as unknown as Record<string, unknown>) },
          { status: 201 },
        );
      }
      case "approve": {
        const updated = await approveAssessmentCandidate(prisma, {
          assessmentId: parsed.assessmentId,
          approvalRef: parsed.approvalRef,
          effectiveMultiplier: parsed.effectiveMultiplier,
        effectiveReason:parsed.effectiveReason,
          revokePrevious: parsed.revokePrevious,
          actor,
        });
        return NextResponse.json({
          assessment: serializeAssessment(updated as unknown as Record<string, unknown>),
        });
      }
      case "reject": {
        const updated = await rejectAssessmentCandidate(prisma, {
          assessmentId: parsed.assessmentId,
          closureRef: parsed.closureRef,
          actor,
        });
        return NextResponse.json({
          assessment: serializeAssessment(updated as unknown as Record<string, unknown>),
        });
      }
      case "revoke": {
        const updated = await revokeEffectiveAssessment(prisma, {
          assessmentId: parsed.assessmentId,
          closureRef: parsed.closureRef,
          actor,
        });
        return NextResponse.json({
          assessment: serializeAssessment(updated as unknown as Record<string, unknown>),
        });
      }
    }
    });
  } catch (error) {
    return questionBankRouteError(error, "处理正式评价操作失败");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = await requireB5Actor(request.headers);
    const assessmentId = request.nextUrl.searchParams.get("assessmentId")?.trim();
    if (!assessmentId) throw new ServiceError("缺少 assessmentId", 400);
    const result = await deleteAssessmentByTeacher(prisma, { assessmentId, actor });
    return NextResponse.json(result);
  } catch (error) {
    return questionBankRouteError(error, "删除评价失败");
  }
}
