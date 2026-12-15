import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { dimensions, rulesSchema } from "@/config/evaluation";
import type { EvidenceAuthorization } from "@/services/evidence/episodes";

// No production route, default client, approval or rule activation. The caller supplies
// an isolated client and trusted access bounds separately from the candidate payload.
type Access = EvidenceAuthorization & { semesterId: string };
const algorithmVersion = "b4-replay-v2";
const id = z.string().min(1);
const source = z.strictObject({ kind: z.enum(["event", "question_response"]), id });
const selector = z.strictObject({ source, rulesId: id, dimension: z.enum(dimensions) });
const candidate = selector.extend({
  expectedRevision: z.int().nonnegative(),
  expectedSourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  signedGrade: z.int().min(-5).max(5).nullable(),
});
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

function ruleSnapshot(raw: unknown) {
  const rules = rulesSchema.parse(raw);
  const configJson = canonical(rules);
  return {
    version: rules.version,
    algorithmVersion,
    configJson,
    contentHash: sha(algorithmVersion + "\n" + configJson),
  };
}

export async function registerSimulationRules(db: PrismaClient, raw: unknown) {
  const data = ruleSnapshot(raw);
  const existing = await db.scoringRuleVersion.findUnique({ where: { version: data.version } });
  if (!existing) return db.scoringRuleVersion.create({ data });
  if (
    existing.contentHash !== data.contentHash ||
    existing.configJson !== data.configJson ||
    existing.algorithmVersion !== algorithmVersion
  )
    throw new Error("Rule version conflict");
  return existing;
}

const sessionFields = {
  id: true,
  classId: true,
  semesterId: true,
  date: true,
  semester: { select: { deletedAt: true } },
} as const;
async function resolve(tx: Prisma.TransactionClient, key: z.output<typeof selector>, access: Access) {
  const { kind, id } = key.source;
  const row =
    kind === "event"
      ? await tx.event.findUnique({ where: { id }, include: { session: { select: sessionFields } } })
      : await tx.studentQuestionResponse.findUnique({
          where: { id },
          include: {
            session: { select: sessionFields },
            questionVersion: { select: { questionId: true } },
          },
        });
  if (!row || !access.studentIds.includes(row.studentId)) throw new Error("Unavailable source");
  const response = "questionVersionId" in row;
  const classId = response ? row.classId : row.session.classId;
  if (
    !classId ||
    !access.classIds.includes(classId) ||
    (row.session &&
      (row.session.classId !== classId ||
        row.session.semesterId !== access.semesterId ||
        row.session.semester.deletedAt)) ||
    (response && (row.questionId !== row.questionVersion.questionId || row.submissionStatus !== "submitted"))
  ) {
    throw new Error("Unavailable source");
  }
  const live = await tx.class.findFirst({
    where: {
      id: classId,
      semesterId: access.semesterId,
      deletedAt: null,
      semester: { deletedAt: null },
    },
    select: { id: true },
  });
  if (!live) throw new Error("Unavailable source");
  const rule = await tx.scoringRuleVersion.findUniqueOrThrow({ where: { id: key.rulesId } });
  const snapshot = ruleSnapshot(JSON.parse(rule.configJson));
  if (
    rule.contentHash !== snapshot.contentHash ||
    rule.version !== snapshot.version ||
    rule.configJson !== snapshot.configJson ||
    rule.algorithmVersion !== algorithmVersion
  )
    throw new Error("Invalid rule snapshot");
  const chain = { studentId: row.studentId, episodeKey: kind + ":" + id, dimension: key.dimension, rulesId: rule.id };
  const seal = {
    sourceHash: sha(canonical({ kind, semesterId: access.semesterId, row })),
    sourceVersion: response ? row.questionVersionId + ":" + row.updatedAt.toISOString() : row.createdAt.toISOString(),
  };
  return { chain, seal, rubricVersion: rule.version };
}

export async function previewCandidate(db: PrismaClient, raw: unknown, access: Access) {
  const key = selector.parse(raw);
  return db.$transaction(async (tx) => {
    const { chain, seal } = await resolve(tx, key, access);
    const last = await tx.eventAssessment.findFirst({
      where: chain,
      orderBy: { revision: "desc" },
      select: { revision: true },
    });
    return { expectedRevision: last?.revision ?? 0, expectedSourceHash: seal.sourceHash };
  });
}

export async function appendSimulationCandidate(db: PrismaClient, raw: unknown, access: Access) {
  const input = candidate.parse(raw);
  return db.$transaction(async (tx) => {
    const { chain, seal, rubricVersion } = await resolve(tx, input, access);
    const last = await tx.eventAssessment.findFirst({
      where: chain,
      orderBy: { revision: "desc" },
      select: { id: true, revision: true },
    });
    if (input.expectedSourceHash !== seal.sourceHash || input.expectedRevision !== (last?.revision ?? 0))
      throw new Error("Stale candidate basis");
    // The unique revision constraint also arbitrates concurrent inserts from the same basis.
    return tx.eventAssessment.create({
      data: {
        ...chain,
        ...seal,
        rubricVersion,
        ...(input.source.kind === "event" ? { eventId: input.source.id } : { responseId: input.source.id }),
        assessorKind: "simulation",
        signedGrade: input.signedGrade,
        createdAt: BigInt(Date.now()),
        revision: input.expectedRevision + 1,
        previousRevision: last?.revision,
        supersedesId: last?.id,
      },
      select: { id: true, revision: true, status: true },
    });
  });
}

/** Inspect one specified rule in a simulation. Never infer which rule is active. */
export async function inspectSimulationAt(db: PrismaClient, raw: unknown, access: Access) {
  const input = selector.extend({ asOf: z.int().nonnegative() }).parse(raw);
  return db.$transaction(async (tx) => {
    const { chain, seal } = await resolve(tx, input, access);
    const at = BigInt(input.asOf);
    const row = await tx.eventAssessment.findFirst({
      where: {
        ...chain,
        status: { in: ["effective", "revoked"] },
        effectiveAt: { lte: at },
        OR: [{ revokedAt: null }, { revokedAt: { gt: at } }],
      },
    });
    if (!row) return { status: "absent" } as const;
    if (row.invalidated || row.sourceHash !== seal.sourceHash || row.sourceVersion !== seal.sourceVersion)
      return { status: "unavailable" } as const;
    return { status: "matched", rulesId: row.rulesId, revision: row.revision, signedGrade: row.signedGrade } as const;
  });
}
