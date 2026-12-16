import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ServiceError } from "./service-error";
import { storeQuestionAsset } from "./question-asset-storage";

const label = z.string().max(500).default("");
const parsed = z
  .array(
    z.object({
      number: label,
      source: label,
      format: label,
      knowledge: z.string().max(4000).default(""),
      difficulty: label,
      stem: z.string().max(30000).default(""),
      options: z.array(z.string().max(5000)).max(50),
      images: z.array(z.string()).max(32),
      issues: z.array(z.string()),
    }),
  )
  .min(1)
  .max(200);

export async function parseWebArchive(bytes: Buffer) {
  if (!bytes.length || bytes.length > 64 * 1024 * 1024)
    throw new ServiceError("网页归档大小应在 64 MB 内", 400);
  const fail = () =>
    new ServiceError(
      "无法解析此网页归档，请确认是易组卷题目列表并已安装 Python 3。",
      422,
    );
  const text = await new Promise<string>((resolve, reject) => {
    const proc = execFile(
      "python3",
      ["-I", path.join(process.cwd(), "scripts/webarchive-questions.py")],
      { encoding: "utf8", timeout: 20000, maxBuffer: 24 * 1024 * 1024 },
      (err, out) => (err ? reject(fail()) : resolve(out)),
    );
    proc.stdin?.on("error", () => reject(fail()));
    proc.stdin?.end(bytes);
  });
  try {
    return parsed.parse(JSON.parse(text));
  } catch {
    throw fail();
  }
}

export async function importWebArchive(bytes: Buffer) {
  const cards = await parseWebArchive(bytes);
  const rows: {
    original: Record<string, unknown>;
    images: { id: string; ref: string }[];
    issues: string[];
  }[] = [];
  for (const [i, card] of cards.entries()) {
    const images = [];
    for (const [j, b64] of card.images.entries()) {
      const input = Buffer.from(b64, "base64");
      const img = sharp(input, { limitInputPixels: 24000000 });
      const info = await img.metadata().catch(() => null);
      if (!info?.format || !["jpeg", "png", "webp"].includes(info.format))
        throw new ServiceError("网页中有无法读取的题图，请补充原图后重试", 422);
      const asset = await storeQuestionAsset(
        await img.png().toBuffer(),
        "diagram_crop",
        "image/png",
      );
      images.push({ id: asset.id, ref: "图" + (j + 1) });
    }
    const original = {
      web: true,
      q_num: card.number || String(i + 1),
      stem: card.stem,
      raw_text: [card.stem, ...card.options].join("\n"),
      options_json: JSON.stringify(card.options),
      answer: "",
      analysis: "",
      section_title: card.source,
      labels: [
        ...card.knowledge.split("、").map((tag) => ["knowledge_point", tag]),
        ["difficulty", card.difficulty],
        ["response_format", card.format],
      ].filter(([, value]) => value && value.length <= 200),
    };
    rows.push({ original, images, issues: card.issues });
  }
  // Never archive the browser session, navigation, downloads, URLs, cookies or scripts.
  const summary = Buffer.from(JSON.stringify({ kind: "webarchive", rows }));
  const asset = await storeQuestionAsset(
    summary,
    "source_material",
    "application/json",
  );
  const sha256 = createHash("sha256").update(summary).digest("hex");
  const title = "网页选题 · " + sha256.slice(0, 10);
  return prisma.$transaction(async (tx) => {
    const material = await tx.sourceMaterial.upsert({
      where: { sha256 },
      create: {
        sha256,
        title,
        fileAssetId: asset.id,
        sourceKind: "webarchive",
        mimeType: "application/json",
        pagesJson: "{}",
        originNote: "仅保留提取后的题目及图片，原始网页由教师保管",
      },
      update: {},
    });
    let added = 0;
    for (const [i, row] of rows.entries()) {
      const fingerprint = "web-" + String(i + 1).padStart(4, "0");
      const id = "web-" + sha256 + "-" + fingerprint;
      if (await tx.bankIntake.findUnique({ where: { id } })) continue;
      await tx.bankIntake.create({
        data: {
          id,
          materialId: material.id,
          fingerprint,
          originalJson: JSON.stringify({
            ...row.original,
            archiveTitle: title,
          }),
          issues: JSON.stringify(row.issues),
          imagesJson: JSON.stringify(row.images),
        },
      });
      added++;
    }
    return {
      archive: true,
      material: { id: material.id, title },
      added,
      total: rows.length,
    };
  });
}
