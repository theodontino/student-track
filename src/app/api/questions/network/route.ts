import { reviewQueue, reviewTags } from "@/services/tag-proposals";
import {
  calibrate,
  compareBudget,
  suggestions,
} from "@/services/bank-planning";
import { requireB5Actor } from "@/lib/b5-teacher-access";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import { networkFilter } from "@/lib/contracts/question-network";
import { editNetwork, network } from "@/services/question-network";
export async function GET(req: Request) {
  try {
    const filter = networkFilter.parse(
      JSON.parse(new URL(req.url).searchParams.get("q") ?? "{}"),
    );
    const result = await network(filter, 0, filter.questionId ? 1 : 0);
    return Response.json(
      { ...result, ids: undefined },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return questionBankRouteError(e, "读取题库关联失败");
  }
}
export async function POST(req: Request) {
  try {
    const { action, ...body } = await req.json();
    if (action === "queue") return Response.json(await reviewQueue());
    if (action === "suggest") return Response.json(await suggestions(body));
    if (action === "budget") return Response.json(await compareBudget(body));
    await requireB5Actor(req.headers);
    if (action === "review") return Response.json(await reviewTags(body.items));
    return Response.json(
      action === "calibrate"
        ? await calibrate({ action, ...body })
        : await editNetwork({ action, ...body }),
    );
  } catch (e) {
    return questionBankRouteError(e, "关联未保存，请核实当前版本");
  }
}
