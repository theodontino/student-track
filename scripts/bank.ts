import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { libraryList, libraryWrite } from "../src/services/bank-library";
import { bankWord } from "../src/services/bank-word";
import { prisma } from "../src/lib/prisma";
async function main() {
  const [op, arg, text, offset] = process.argv.slice(2);
  if (["ready", "pending", "materials"].includes(op))
    return libraryList(op, arg || "", Number(text || 0));
  if (op === "write" && arg === "--apply")
    return libraryWrite(JSON.parse(readFileSync(0, "utf8")));
  if (op === "word" && arg && text && offset) {
    writeFileSync(
      text,
      await bankWord({ mode: arg, ids: process.argv.slice(5) }),
      { flag: "wx", mode: 0o600 },
    );
    return { saved: true };
  }
  throw Error(
    "bank ready|pending|materials [query] [offset] / write --apply < edit.json / word student|teacher output.docx id ...",
  );
}
main()
  .then((x) => console.log(JSON.stringify(x)))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
