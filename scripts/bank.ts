import "dotenv/config";
import { exportLesson } from "../src/services/lesson-plan-service";
import { readFileSync, writeFileSync } from "node:fs";
import { libraryList, libraryWrite } from "../src/services/bank-library";
import { bankWord, exportSessionShortlistWord } from "../src/services/bank-word";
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
  if(op==="lesson-word" && (arg==="teacher"||arg==="student") && text && offset && [6,7].includes(process.argv.length)){
    const revision=process.argv[6]===undefined?undefined:Number(process.argv[6]);
    if(revision!==undefined&&(!Number.isSafeInteger(revision)||revision<1))throw Error("invalid revision");
    writeFileSync(text,await exportLesson(offset,arg,revision),{flag:"wx",mode:0o600});
    return {saved:true};
  }
  if (op === "shortlist-word" && arg && text && offset && process.argv.length === 6) {
    if (arg !== "student" && arg !== "teacher") {
      throw Error("mode must be student or teacher");
    }
    writeFileSync(
      text,
      await exportSessionShortlistWord(offset, arg),
      { flag: "wx", mode: 0o600 },
    );
    return { saved: true };
  }
  throw Error(
    "bank ready|pending|materials [query] [offset] / write --apply < edit.json / word student|teacher output.docx id ... / lesson-word student|teacher output.docx sessionId [revision] / shortlist-word student|teacher output.docx sessionId",
  );
}
main()
  .then((x) => console.log(JSON.stringify(x)))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
