import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { buildQuestionSemanticIR, evaluatePrerequisiteVerification, type SemanticAssetInfo } from "@/lib/question-bank/semantic-ir";
import {
  assertCleanQuestionContent,
  reviseQuestionVersion,
} from "./question-capture-service";
import { ServiceError } from "./service-error";
import { mapAnnotationDto, mapVersionDto } from "./question-response-service";

export async function libraryList(view: string, text: string, offset: number, pageIds?: string[]) {
  const q = text.trim();
  const take = 30;
  const skip = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  const counts = await Promise.all([
    prisma.question.count(),
    prisma.bankIntake.count({ where: { questionId: null } }),
    prisma.sourceMaterial.count(),
  ]);
  if (view === "materials") {
    const where = { title: { contains: q } };
    const rows = await prisma.sourceMaterial.findMany({
      where,
      take,
      skip,
      orderBy: [{ title: "asc" }, { id: "asc" }],
      select: { id: true, title: true, fileAssetId: true, pageCount: true, sourceKind:true },
    });
    return {
      counts,
      total: await prisma.sourceMaterial.count({ where }),
      items: rows,
    };
  }
  if (view === "pending") {
    const where = {
      questionId: null,
      OR: [
        { originalJson: { contains: q } },
        { draft: { contains: q } },
        { issues: { contains: q } },
      ],
    };
    const rows = await prisma.bankIntake.findMany({
      where,
      take,
      skip,
      orderBy: { id: "asc" },
    });
    const materials = await prisma.sourceMaterial.findMany({
      where: { id: { in: rows.map((r) => r.materialId) } },
      select: { id: true, title: true, fileAssetId: true },
    });
    return {
      counts,
      total: await prisma.bankIntake.count({ where }),
      items: rows.map((r) => {
        const raw = JSON.parse(r.originalJson);
        const doc = materials.find((m) => m.id === r.materialId);
        const fields = r.draft
          ? JSON.parse(r.draft)
          : {
              stem: raw.stem || raw.raw_text,
              answer: raw.answer,
              analysis: raw.analysis,
              options: options(raw.options_json),
            };
        return {
          id: r.id,
          revision: r.revision,
          issues: JSON.parse(r.issues),
          title: raw.web ? [doc?.title,raw.section_title].filter(Boolean).join(' · ') : doc?.title,
          fileAssetId: doc?.fileAssetId,
          no: raw.q_num || "q" + raw.q_seq,
          images: JSON.parse(r.imagesJson),
          raw: raw.raw_text,
          ...fields,
        };
      }),
    };
  }
  const variants = Array.from(new Set([q,q.normalize("NFKC"),q.replace(/[0-9]/g,d=>"₀₁₂₃₄₅₆₇₈₉"[Number(d)])]));
  const where:Prisma.QuestionWhereInput = pageIds!==undefined ? {id:{in:pageIds}} : q
    ? {
        OR: [
          {
            versions: {
              some: {
                OR: variants.flatMap(contains=>[
                  { stemText: { contains } },
                  { optionsJson: { contains } },
                  { analysisText: { contains } },
                  { answerText: { contains } },
                ]),
              },
            },
          },
          {
            appearances: {
              some: {
                OR: [
                  { material: { title: { contains: q } } },
                  { sectionTitle: { contains: q } },
                  { questionNo: { contains: q } },
                ],
              },
            },
          },
          { annotations: { some: { tag: { contains: q }, isActive: true } } },
        ],
      }
    : {};
  const rows = await prisma.question.findMany({
    where,
    take,
    skip:pageIds===undefined?skip:0,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    include: {
      versions: true,
      appearances: {
        take: 1,
        include: { material: { select: { title: true, fileAssetId: true } } },
      },
      annotations: {
        where: { isActive: true },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          questionId: true,
          questionVersionId:true,
          dimension: true,
          tag: true,
          description: true,
          evidence: true,
          source: true,
          supersedesId: true,
          targetPart: true,
          isActive: true,
          createdAt: true,
        },
      },
    },
  });
  const currentVersions = new Map(rows.map((row) => [row.id, row.versions.find((version) => version.id === row.currentVersionId)]));
  const assetIds = pageIds ? [...new Set([...currentVersions.values()].flatMap((version) => version
    ? [version.originalImageAssetId, ...options(version.diagramAssetIdsJson)].filter((id): id is string => Boolean(id))
    : []))] : [];
  const assets = assetIds.length ? await prisma.questionAsset.findMany({
    where: { OR: [{ id: { in: assetIds } }, { derivedFromAssetId: { in: assetIds }, assetKind: "display_derivative" }] },
    select: { id: true, mimeType: true, assetKind: true, width: true, height: true, derivedFromAssetId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  }) : [];
  const derivatives = new Map(assets.filter((asset) => asset.assetKind === "display_derivative" && asset.derivedFromAssetId)
    .map((asset) => [asset.derivedFromAssetId, asset.id]));
  const semanticAssets: SemanticAssetInfo[] = assets.map((asset) => ({
    ...asset,
    displayDerivativeAssetId: derivatives.get(asset.id) ?? null,
    displayDerivativeReady: derivatives.has(asset.id),
  }));
  return {
    counts,
    total: await prisma.question.count({ where }),
    items: rows.map((r) => {
      const a = r.appearances[0];
      const v = currentVersions.get(r.id);
      const semanticInput = pageIds && v ? {
        questionId: r.id,
        currentVersion: { ...mapVersionDto(v), options: options(v.optionsJson) },
        annotations: r.annotations.map(mapAnnotationDto),
        assets: semanticAssets,
      } : null;
      const semantic = semanticInput ? buildQuestionSemanticIR({ ...semanticInput, includeAnswerAnalysis: true }) : null;
      return {
        id: r.id,
        title: a?.material.title,
        no: a?.questionNo,
        fileAssetId: a?.material.fileAssetId,
        version: v?.id,
        versionNumber: v?.versionNumber,
        ...(semantic && semanticInput ? {
          semantic: { blocks: semantic.blocks, contentGaps: semantic.contentGaps },
          verificationTier: evaluatePrerequisiteVerification({ ...semanticInput, verificationMode: "any_active" }).tier,
        } : {}),
        stem: v?.stemText,
        shared: v?.sharedStemText,
        options: options(v?.optionsJson),
        answer: v?.answerText,
        analysis: v?.analysisText,
        images: [
          v?.originalImageAssetId,
          ...JSON.parse(v?.diagramAssetIdsJson || "[]"),
        ]
          .filter(Boolean)
          .map((id) => ({ id })),
        annotations: r.annotations.filter(ann=>!ann.questionVersionId||ann.questionVersionId===v?.id).map((ann) => ({
          id: ann.id,
          dimension: ann.dimension,
          tag: ann.tag,
          description: ann.description,
          evidence: ann.evidence,
          source: ann.source,
          supersedesId: ann.supersedesId,
        })),
      };
    }),
  };
}

function options(s?: string): string[] {
  try {
    return JSON.parse(s || "[]").map(
      (o: string | { key: string; text: string }) =>
        typeof o === "string" ? o : o.key + ". " + o.text,
    );
  } catch {
    return [];
  }
}

const edit = z
  .object({
    action: z.enum(["save", "publish", "new", "revise"]),
    id: z.string().optional(),
    revision: z.number().int().optional(),
    version: z.string().optional(),
    stem: z.string().max(30000),
    options: z.array(z.string().max(5000)).max(50),
    answer: z.string().max(20000),
    analysis: z.string().max(50000),
  })
  .strict();

export async function libraryWrite(body: unknown, recovery?: {source:string;objects:(number|null)[]}) {
  const { action, id, version, revision, ...fields } = edit.parse(body);
  const { stem, answer, analysis, options } = fields;
  const stale = () => new ServiceError("内容已变更，请刷新后重试", 409);
  if (action === "save") {
    if (!id || revision === undefined) throw stale();
    const result = await prisma.bankIntake.updateMany({
      where: { id, questionId: null, revision },
      data: { draft: JSON.stringify(fields), revision: { increment: 1 } },
    });
    if (!result.count) throw stale();
    return { id };
  }
  if (
    !stem.trim() ||
    !answer.trim() ||
    Object.values(fields)
      .flat()
      .some((t) => t.includes("[FORMULA]")||t.includes("[缺图]"))
  )
    throw new ServiceError("请补齐题干、答案并替换所有公式占位符", 400);
  const analysisStatus = analysis.trim() ? "complete" : "pending_supplement";
  if (action === "revise") {
    if (!id || !version) throw stale();
    const result = await reviseQuestionVersion({
      questionId: id,
      expectedVersionId: version,
      changeKind: "content_revision",
      stemText: stem,
      answerText: answer,
      analysisText: analysis || null,
      analysisStatus,
      options,
      createdBy: "teacher",
    });
    return { id: result.question.id };
  }
  return prisma.$transaction(async (tx) => {
    const entry =
      action === "publish" && id
        ? await tx.bankIntake.findUnique({ where: { id } })
        : null;
    if (
      action === "publish" &&
      (!entry || entry.questionId || entry.revision !== revision)
    )
      throw stale();
    const images: Array<{ id: string; ref: string }> = JSON.parse(
      entry?.imagesJson || "[]",
    );
    const refs = Object.values(fields)
      .flat()
      .flatMap((t) =>
        Array.from(t.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g), (m) => m[1]),
      );
    if (refs.some((ref) => !images.some((i) => i.ref === ref)))
      throw new ServiceError("仍有无法对应的图片引用，请核对原件", 400);
    const ids = images.map((i) => i.id);
    await assertCleanQuestionContent({
      sharedStemText: null,
      stemText: [stem, ...options].join("\n"),
      answerText: answer,
      analysisText: analysis,
      assetIds: ids,
      assetClient: tx,
    });
    const question = await tx.question.create({ data: { analysisStatus } });
    const v = await tx.questionVersion.create({
      data: {
        questionId: question.id,
        versionNumber: 1,
        changeKind: "initial_capture",
        createdBy: recovery ? "import" : "teacher",
        changeNote: recovery ? JSON.stringify({chemqb:{formulaCheck:"MTEF+WMF",...recovery}}) : null,
        stemText: stem,
        optionsJson: JSON.stringify(options),
        answerText: answer,
        analysisText: analysis || null,
        analysisStatus,
        diagramAssetIdsJson: JSON.stringify(ids),
      },
    });
    await tx.question.update({
      where: { id: question.id },
      data: { currentVersionId: v.id },
    });
    if (entry) {
      const raw = JSON.parse(entry.originalJson);
      await tx.questionSourceAppearance.create({
        data: {
          materialId: entry.materialId,
          questionId: question.id,
          locatorFingerprint: entry.fingerprint,
          questionNo: raw.q_num || "q" + raw.q_seq,
          sectionTitle: raw.section_title || null,
          pageStart: null,
          pageEnd: null,
        },
      });
      if(raw.web&&Array.isArray(raw.labels)){
        for(const [dimension,tag] of raw.labels) {
          if(!["knowledge_point","difficulty","response_format"].includes(dimension))continue;
          await tx.questionAnnotation.create({data:{questionId:question.id,questionVersionId:v.id,dimension,tag,
            source:"ai",evidence:"网页原标记，待教师核实"}});
        }
      }
      const updated = await tx.bankIntake.updateMany({
        where: { id: entry.id, questionId: null, revision },
        data: { questionId: question.id, revision: { increment: 1 } },
      });
      if (!updated.count) throw stale();
    }
    return { id: question.id };
  });
}
