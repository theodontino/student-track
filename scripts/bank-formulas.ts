import "dotenv/config";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { studentMediaRoot } from "../src/services/student-media-storage";
import { libraryWrite } from "../src/services/bank-library";
import { prisma } from "../src/lib/prisma";

type Patch = {
  id: string;
  revision: number;
  publish: boolean;
  fields: Record<string, unknown>;
  source: string;
  trace: (number | null)[];
  restored: number;
};
async function main() {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("file:") || url.includes("?") || url.includes("#"))
    throw Error("Local SQLite required");
  const target = path.resolve(url.slice(5));
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "--apply"))
    throw Error("Only --apply is supported");
  const raw = execFileSync(
    "python3",
    [
      "scripts/bank-formulas.py",
      target,
      studentMediaRoot(),
      path.resolve("data/tools/mtef-go"),
    ],
    { encoding: "utf8", maxBuffer: 64000000 },
  );
  const { objects, items }: { objects: number; items: Patch[] } =
    JSON.parse(raw);
  const candidates = items.filter((i) => i.publish);
  console.log({
    objects,
    fieldsRestored: items.reduce((n, i) => n + i.restored, 0),
    publish: candidates.length,
    drafts: items.length - candidates.length,
  });
  if (!args.length || !items.length) return;
  execFileSync(
    "python3",
    [
      "-c",
      `import sqlite3,sys,pathlib,os,tempfile
p=pathlib.Path(sys.argv[1])
a=sqlite3.connect(p.as_uri()+'?mode=ro',uri=True)
dest=p.parent/'archives'/'before-formulas'
dest.mkdir(mode=0o700,parents=True,exist_ok=True)
f,name=tempfile.mkstemp(dir=dest,suffix=".db")
os.close(f)
b=sqlite3.connect(name)
a.backup(b)
if b.execute("pragma integrity_check").fetchone()[0]!="ok": raise RuntimeError("backup failed")
print(name)`,
      target,
    ],
    { stdio: "inherit" },
  );
  let saved = 0;
  for (const item of items) {
    await libraryWrite(
      {
        ...item.fields,
        action: item.publish ? "publish" : "save",
        id: item.id,
        revision: item.revision,
      },
      { source: item.source, objects: item.trace },
    );
    saved++;
  }
  console.log({ saved });
}
main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
