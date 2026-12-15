import { NextRequest, NextResponse } from "next/server";
import {
  FindDuplicateQuestionsOpSchema,
  ResolveDuplicateQuestionOpSchema,
} from "@/lib/contracts/question-bank-agent-ops";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  findDuplicateQuestionCandidates,
  resolveDuplicateCandidate,
} from "@/services/question-maintenance-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DuplicatesQuerySchema = FindDuplicateQuestionsOpSchema.omit({ operation: true });
const DuplicatesResolveSchema = ResolveDuplicateQuestionOpSchema.omit({ operation: true });

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const minSimRaw = sp.get("minSimilarity");
    const limitRaw = sp.get("limit");

    const parsed = DuplicatesQuerySchema.parse({
      questionId: sp.get("questionId")?.trim() || undefined,
      materialId: sp.get("materialId")?.trim() || undefined,
      minSimilarity: minSimRaw !== null && minSimRaw.trim() !== "" ? Number(minSimRaw) : undefined,
      limit: limitRaw !== null && limitRaw.trim() !== "" ? Number.parseInt(limitRaw, 10) : undefined,
    });

    const result = await findDuplicateQuestionCandidates(parsed);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "检索重复题候选失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const parsed = DuplicatesResolveSchema.parse(body);
    const result = await resolveDuplicateCandidate({
      keepQuestionId: parsed.keepQuestionId,
      mergeQuestionId: parsed.mergeQuestionId,
      decision: parsed.decision,
      teacherConfirmed: parsed.teacherConfirmed,
      actor: "teacher",
      note: parsed.note,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "处理重复题候选失败");
  }
}
