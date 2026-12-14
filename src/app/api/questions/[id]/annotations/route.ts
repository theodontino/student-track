import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/lib/api-errors";
import { AnnotationSourceSchema } from "@/lib/contracts/question-bank";
import { prisma } from "@/lib/prisma";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  addQuestionAnnotation,
  confirmQuestionAnnotation,
  listQuestionAnnotations,
} from "@/services/question-capture-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AnnotationPostSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("add"),
      dimension: z.string().trim().min(1, "标注维度不能为空").max(120),
      tag: z.string().trim().min(1, "标注标签不能为空").max(200),
      description: z.string().trim().max(2000).nullable().optional(),
      evidence: z.string().trim().max(2000).nullable().optional(),
      targetPart: z.string().trim().max(200).nullable().optional(),
      source: AnnotationSourceSchema.default("teacher"),
      supersedesId: z.string().trim().min(1).nullable().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("confirm"),
      annotationId: z.string().trim().min(1, "标注 ID 不能为空"),
      teacherTag: z.string().trim().min(1).max(200).optional(),
      teacherDescription: z.string().trim().max(2000).nullable().optional(),
      teacherEvidence: z.string().trim().max(2000).nullable().optional(),
      teacherTargetPart: z.string().trim().max(200).nullable().optional(),
    })
    .strict(),
]);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const questionId = id.trim();
    if (!questionId) {
      throw new ApiError("题目 ID 不能为空", 400, "invalid_request", false);
    }
    const sp = request.nextUrl.searchParams;
    const dimension = sp.get("dimension")?.trim() || undefined;
    const rawSource = sp.get("source")?.trim();
    const source = rawSource ? AnnotationSourceSchema.parse(rawSource) : undefined;
    const rawActiveOnly = sp.get("activeOnly")?.trim().toLowerCase();
    const activeOnly =
      rawActiveOnly === "false"
        ? false
        : rawActiveOnly === "true"
          ? true
          : undefined;
    const result = await listQuestionAnnotations({
      questionId,
      dimension,
      source,
      activeOnly,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "读取题目标注失败");
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const questionId = id.trim();
    if (!questionId) {
      throw new ApiError("题目 ID 不能为空", 400, "invalid_request", false);
    }
    const parsed = AnnotationPostSchema.parse(await request.json().catch(() => null));
    if (parsed.action === "add") {
      const annotation = await addQuestionAnnotation({
        questionId,
        dimension: parsed.dimension,
        tag: parsed.tag,
        description: parsed.description,
        evidence: parsed.evidence,
        targetPart: parsed.targetPart,
        source: parsed.source,
        supersedesId: parsed.supersedesId,
      });
      return NextResponse.json(
        { annotation },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      );
    }

    const existing = await prisma.questionAnnotation.findUnique({
      where: { id: parsed.annotationId },
      select: { id: true, questionId: true },
    });
    if (existing && existing.questionId !== questionId) {
      throw new ApiError("标注不属于当前题目", 400, "invalid_request", false);
    }
    const result = await confirmQuestionAnnotation({
      annotationId: parsed.annotationId,
      teacherTag: parsed.teacherTag,
      teacherDescription: parsed.teacherDescription,
      teacherEvidence: parsed.teacherEvidence,
      teacherTargetPart: parsed.teacherTargetPart,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return questionBankRouteError(error, "保存题目标注失败");
  }
}
