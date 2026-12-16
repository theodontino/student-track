import { requireB5Actor } from "@/lib/b5-teacher-access";
import { outlineOperation } from "@/lib/contracts/teaching-documents";
import { questionBankRouteError } from "@/lib/question-bank/route-helpers";
import {
  importTeachingFile,
  saveSection,
  teachingOutline,
  sectionHistory,
} from "@/services/teaching-documents";
export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const sectionId = p.get("sectionId");
    const result = sectionId
      ? await sectionHistory(sectionId)
      : await teachingOutline(
          outlineOperation.parse({
            operation: "get_teaching_outline",
            documentId: p.get("documentId") || undefined,
            offset: Number(p.get("offset") || 0),
            search: p.get("search") || undefined,
          }),
          true,
        );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return questionBankRouteError(e, "无法读取教学目录");
  }
}
export async function POST(req: Request) {
  try {
    await requireB5Actor(req.headers);
    if (req.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await req.formData(),
        file = form.get("file");
      if (!(file instanceof File))
        return Response.json({ error: "请选择文件" }, { status: 400 });
      return Response.json(
        await importTeachingFile(
          file.name,
          Buffer.from(await file.arrayBuffer()),
          form.get("kind"),
        ),
      );
    }
    return Response.json(await saveSection(await req.json()));
  } catch (e) {
    return questionBankRouteError(e, "无法保存，请核对文件格式或刷新版本");
  }
}
