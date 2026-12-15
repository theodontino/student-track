import { readPaperCatalog } from "@/services/paper-catalog-service";
import { libraryList, libraryWrite } from "@/services/bank-library";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    if(p.get("catalog")==="1"&&(p.get("view")??"ready")==="ready")
      return Response.json(await readPaperCatalog(JSON.parse(p.get("scope")??"{}"),Number(p.get("offset"))),{headers:{"Cache-Control":"no-store"}});
    return Response.json(
      await libraryList(
        p.get("view") || "ready",
        p.get("q") || "",
        Number(p.get("offset")),
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return questionBankRouteError(e, "题库读取失败");
  }
}
export async function POST(req: Request) {
  try {
    if (!req.headers.get("content-type")?.includes("application/json"))
      return new Response(null, { status: 415 });
    return Response.json(await libraryWrite(await req.json()));
  } catch (e) {
    return questionBankRouteError(e, "题库保存失败");
  }
}
