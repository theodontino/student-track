import "dotenv/config";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "../src/lib/prisma";
import { studentMediaRoot } from "../src/services/student-media-storage";
import { prepareAssets } from "./chem-qb-import-writer";

async function main() {
  const root = fs.realpathSync(process.argv[2]);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  using src = new DatabaseSync(path.join(root, "data/sprint0.db"), {
    readOnly: true,
  });
  src.exec("BEGIN");
  const list = src
    .prepare(
      "select id,source_sha256,question_no,image_paths,recognized_text,grade,prerequisites,level,ai_model from questions where included=1",
    )
    .all();
  let count = 0,
    units = 0;
  for (const row of list) {
    const material = await prisma.sourceMaterial.findUniqueOrThrow({
      where: { sha256: row.source_sha256 },
    });
    const notes = src
      .prepare("select * from teaching_units where question_id=? order by id")
      .all(row.id);
    units += notes.length;
    const assets: {bytes:Buffer; expectedRelPath:string; expectedSha256:string}[] = [];
    for (const ref of JSON.parse(row.image_paths)) {
      if (!/^data\/sprint0_assets\/[\w-]+\.png$/.test(ref))
        throw Error("untrusted image");
      const f = fs.realpathSync(path.join(root, ref));
      if (!f.startsWith(root + "/data/sprint0_assets/"))
        throw Error("invalid image");
      const bytes = fs.readFileSync(f);
      if ((await sharp(bytes).metadata()).format !== "png")
        throw Error("PNG expected");
      assets.push({
        expectedRelPath: ref,
        bytes,
        expectedSha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
    const id = "sprint0:" + row.id;
    const originalJson = JSON.stringify({
      ...row,
      teachingUnits: notes,
      q_num: String(row.question_no),
      stem: row.recognized_text,
      raw_text: [
        row.recognized_text,
        ...notes.map(
          (n: { label: string; explanation: string }) =>
            n.label + " · " + n.explanation,
        ),
      ].join("\n"),
    });
    const existing = await prisma.bankIntake.findUnique({ where: { id } });
    if (existing && existing.originalJson !== originalJson)
      throw Error("source changed");
    if (existing || process.argv[3] !== "--apply") continue;
    const batch = prepareAssets({ root: studentMediaRoot(), assets });
    if (batch.durabilityDegraded || batch.results.some((r) => !r.durable))
      throw Error("sync failed");
    await prisma.$transaction(async (tx) => {
      const images = [];
      for (const [i, r] of batch.results.entries()) {
        const a = await tx.questionAsset.upsert({
          where: { sha256: r.sha256 },
          update: {},
          create: {
            sha256: r.sha256,
            relativeLocator: r.locator,
            mimeType: "image/png",
            sizeBytes: assets[i].bytes.length,
            assetKind: "question_crop",
          },
        });
        if (a.assetKind === "response_crop" || a.relativeLocator !== r.locator)
          throw Error("unsafe image");
        images.push({ ref: assets[i].expectedRelPath, id: a.id });
      }
      await tx.bankIntake.create({
        data: {
          id,
          materialId: material.id,
          fingerprint: id,
          originalJson,
          imagesJson: JSON.stringify(images),
          issues: '["MISSING_ANSWER"]',
        },
      });
    });
    count++;
  }
  console.log({ included: list.length, units, inserted: count });
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
