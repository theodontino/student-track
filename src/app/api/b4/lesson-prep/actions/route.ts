import { traceOperation } from "@/services/b4-ui/operation-trace";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { ServiceError } from "@/services/service-error";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { resolveLocalTeacherB4Authorization } from "@/services/b4-ui/report-query-registry";
import {
  exportB4LessonDocument,
  saveB4LessonPlan,
  verifyB4LessonPlanVersion,
} from "@/services/b4-ui/lesson-prep-slice-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";



const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    semesterId: z.string().min(1),
    payload: z.unknown(),
  }),
  z.object({
    action: z.literal("verify"),
    semesterId: z.string().min(1),
    targetSessionId: z.string().min(1),
    revision: z.int().positive().optional(),
  }),
  z.object({
    action: z.literal("export"),
    semesterId: z.string().min(1),
    targetSessionId: z.string().min(1),
    mode: z.enum(["student", "teacher"]),
    revision: z.int().positive().optional(),
  }),
]);

export async function GET(request: NextRequest) {
  try {
    const semesterId = request.nextUrl.searchParams.get("semesterId")?.trim();
    const targetSessionId = request.nextUrl.searchParams.get("targetSessionId")?.trim();
    if (!semesterId || !targetSessionId) {
      throw new ServiceError("缺少 semesterId 或 targetSessionId", 400);
    }
    const revParam = request.nextUrl.searchParams.get("revision")?.trim();
    const revision = revParam ? Number(revParam) : undefined;
    const auth = await resolveLocalTeacherB4Authorization(semesterId);
    const verified = await verifyB4LessonPlanVersion({ targetSessionId, revision }, auth);
    return NextResponse.json(verified, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return questionBankRouteError(error, "核验教案版本失败");
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = actionSchema.parse(body);
    return await traceOperation("lesson-prep/actions."+parsed.action,parsed,async()=>{
    const actor = parsed.action === "verify" ? { role: "teacher" as const, actorId: "readonly" } : await requireB5Actor(request.headers);
    const auth = await resolveLocalTeacherB4Authorization(parsed.semesterId);

    switch (parsed.action) {
      case "save": {
        const result = await saveB4LessonPlan(parsed.payload, auth, actor);
        return NextResponse.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
      }
      case "verify": {
        const result = await verifyB4LessonPlanVersion(
          { targetSessionId: parsed.targetSessionId, revision: parsed.revision },
          auth,
        );
        return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
      }
      case "export": {
        const doc = await exportB4LessonDocument(
          {
            targetSessionId: parsed.targetSessionId,
            mode: parsed.mode,
            revision: parsed.revision,
          },
          auth,
          actor,
        );
        return new NextResponse(new Uint8Array(doc.buffer), {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "Content-Disposition": `attachment; filename="${encodeURIComponent(doc.fileName)}"`,
            "Cache-Control": "no-store",
          },
        });
      }
    }
      });
  } catch (error) {
    return questionBankRouteError(error, "执行备课闭环操作失败");
  }
}
