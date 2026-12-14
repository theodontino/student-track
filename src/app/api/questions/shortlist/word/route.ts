import { z } from "zod";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { exportSessionShortlistWord } from "@/services/bank-word";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ShortlistWordBodySchema = z
  .object({
    sessionId: z.string().trim().min(1, "sessionId 不能为空"),
    mode: z.enum(["teacher", "student"]),
  })
  .strict();

export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.includes("application/json")) {
      return new Response(null, { status: 415 });
    }
    const parsed = ShortlistWordBodySchema.parse(await req.json().catch(() => null));
    const docx = await exportSessionShortlistWord(parsed.sessionId, parsed.mode);
    return new Response(new Uint8Array(docx), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename=shortlist-${parsed.mode}.docx`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return questionBankRouteError(error, "导出失败");
  }
}
