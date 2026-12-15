import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "@/services/service-error";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";
import {
  activateScoringRule,
  approveAssessmentCandidate,
  deleteAssessmentByTeacher,
  queryEffectiveStudentDimensions,
  registerFormalScoringRules,
  rejectAssessmentCandidate,
  revokeEffectiveAssessment,
  submitFormalAssessmentCandidate,
  type FormalAssessmentActor,
} from "@/services/evaluation/formal-assessment-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveTeacherActor(request: NextRequest): FormalAssessmentActor {
  // Never trust an agent header to elevate or self-approve; only local teacher session is trusted.
  const callerKind = request.headers.get("x-st-caller-kind")?.trim();
  if (callerKind === "agent") {
    return { role: "agent", actorId: request.headers.get("x-st-actor-id")?.trim() || "agent" };
  }
  return { role: "teacher", actorId: "local_teacher" };
}

const postActionSchema = z.discriminatedUnion("action", [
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
    const [effective, candidates] = await Promise.all([
      queryEffectiveStudentDimensions(prisma, { studentId }),
      prisma.eventAssessment.findMany({
        where: { studentId },
        orderBy: [{ createdAt: "desc" }],
        take: 50,
      }),
    ]);
    return NextResponse.json(
      {
        effective,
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
    const actor = resolveTeacherActor(request);
    const body = await request.json().catch(() => ({}));
    const parsed = postActionSchema.parse(body);

    switch (parsed.action) {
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
  } catch (error) {
    return questionBankRouteError(error, "处理正式评价操作失败");
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const actor = resolveTeacherActor(request);
    const assessmentId = request.nextUrl.searchParams.get("assessmentId")?.trim();
    if (!assessmentId) throw new ServiceError("缺少 assessmentId", 400);
    const result = await deleteAssessmentByTeacher(prisma, { assessmentId, actor });
    return NextResponse.json(result);
  } catch (error) {
    return questionBankRouteError(error, "删除评价失败");
  }
}
