import { prisma } from "@/lib/prisma";
interface DatabaseSync {
  exec(sql: string): void;
  close(): void;
  prepare(sql: string): {
    run(...args: string[]): unknown;
    all(...args: string[]): { version: string }[];
  };
}

// Derived, local, disposable. QuestionVersion is immutable, only current IDs are indexed.
let cache: DatabaseSync | undefined;
const known = new Set<string>();
export const normalizeQuestionText = (s: string) =>
  s.normalize("NFKC").replace(/[−–]/g, "-").replace(/\s+/g, " ").trim();
function getIndex() {
  if (!cache) {
    const sqlite = process.getBuiltinModule("node:sqlite") as {
      DatabaseSync: new (path: string) => DatabaseSync;
    };
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec(
      "CREATE VIRTUAL TABLE bank_text USING fts5(version UNINDEXED, body, tokenize='trigram case_sensitive 1')",
    );
    cache = db;
  }
  return cache;
}
let queue: Promise<unknown> = Promise.resolve();
export function searchQuestionText(input: string) {
  const job = queue.then(async () => {
    const db = getIndex();
    const rows = await prisma.question.findMany({
      where: { currentVersionId: { not: null } },
      select: { currentVersionId: true },
    });
    const ids = new Set(rows.map((r) => r.currentVersionId!));
    const stale = [...known].filter((k) => !ids.has(k));
    if (stale.length) {
      db.exec("DELETE FROM bank_text");
      known.clear();
    }
    const missing = [...ids].filter((k) => !known.has(k));
    const add = db.prepare("INSERT INTO bank_text(version,body) VALUES(?,?)");
    for (let i = 0; i < missing.length; i += 300) {
      const batch = await prisma.questionVersion.findMany({
        where: { id: { in: missing.slice(i, i + 300) } },
        select: {
          id: true,
          stemText: true,
          sharedStemText: true,
          optionsJson: true,
          answerText: true,
          analysisText: true,
        },
      });
      for (const v of batch) {
        add.run(
          v.id,
          normalizeQuestionText(
            [
              v.sharedStemText,
              v.stemText,
              v.optionsJson,
              v.answerText,
              v.analysisText,
            ].join(" "),
          ),
        );
        known.add(v.id);
      }
    }
    const text = normalizeQuestionText(input);
    const long = Array.from(text).length >= 3;
    const result = db
      .prepare(
        "SELECT version FROM bank_text WHERE " +
          (long ? "body MATCH ?" : "instr(body,?)>0"),
      )
      .all(long ? '"' + text.replaceAll('"', '""') + '"' : text);
    return new Set(result.map((r) => String(r.version)));
  });
  queue = job.catch(() => {
    cache?.close();
    cache = undefined;
    known.clear();
  });
  return job;
}
