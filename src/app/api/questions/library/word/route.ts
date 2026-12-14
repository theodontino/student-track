import { bankWord } from "@/services/bank-word";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.includes("application/json"))
      return new Response(null, { status: 415 });
    return new Response(new Uint8Array(await bankWord(await req.json())), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": "attachment; filename=practice.docx",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return questionBankRouteError(e, "导出失败");
  }
}
