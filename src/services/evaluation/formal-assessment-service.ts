import { inTransaction, type LedgerDatabase } from "./transaction";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { dimensions, rulesSchema } from "@/config/evaluation";
type Dimension = (typeof dimensions)[number];
type EvaluationRules = z.output<typeof rulesSchema>;
import { type DimensionEntry } from "@/lib/b4-ui/catalog";

const FORMAL_DIMENSION_META: Record<Dimension, { label: string; group: "upper" | "lower" }> = {
  initiative: { label: "主动性", group: "upper" },
  ability: { label: "学习能力", group: "upper" },
  compliance: { label: "依从性", group: "upper" },
  external: { label: "外部表现", group: "lower" },
  internal: { label: "内部表现", group: "lower" },
  relationship: { label: "客户关系", group: "lower" },
};
import { replay } from "@/services/evaluation/replay";
import { loadOpportunityRoster, projectExternalEvidence } from "@/services/evaluation/confirmed-evidence";
import { evidenceTimeAtOrBefore } from "@/services/evidence/time";
import { registerSimulationRules } from "@/services/evaluation/candidates";
import type { EvidenceAuthorization } from "@/services/evidence/episodes";
import { ServiceError } from "@/services/service-error";

export type FormalAssessmentActor = {
  role: "teacher" | "agent";
  actorId: string;
};

export type FormalAssessmentAccess = EvidenceAuthorization & {
  semesterId: string;
};

const idSchema = z.string().trim().min(1);
const sourceSchema = z.strictObject({
  kind: z.enum(["event", "question_response"]),
  id: idSchema,
});

const submitCandidateSchema = z.strictObject({
  source: sourceSchema,
  rulesId: idSchema,
  dimension: z.enum(dimensions),
  expectedRevision: z.int().nonnegative(),
  expectedSourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  signedGrade: z.int().min(-5).max(5).nullable(),
  baseWeight: z.literal(1).optional(),
  proposedMultiplier: z.literal(1).nullable().optional(),
  assessorKind: z.enum(["agent", "simulation"]).default("agent"),
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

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

function assertTeacherActor(actor: FormalAssessmentActor, actionLabel: string) {
  if (actor.role !== "teacher" || !actor.actorId.trim()) {
    throw new ServiceError(`仅教师本人可执行${actionLabel}，禁止 Agent 代签或越权操作`, 403);
  }
}

export async function registerFormalScoringRules(db: PrismaClient, rawRules: unknown) {
  return registerSimulationRules(db, rawRules);
}

export async function activateScoringRule(
  db: PrismaClient,
  input: {
    rulesId: string;
    scopeKey?: string;
    note?: string;
    actor: FormalAssessmentActor;
  },
) {
  assertTeacherActor(input.actor, "激活评分规则");
  const scopeKey = input.scopeKey?.trim() || "global";
  const rule = await db.scoringRuleVersion.findUnique({ where: { id: input.rulesId } });
  if (!rule) throw new ServiceError("指定的评分规则版本不存在", 404);
  return db.scoringRuleActivation.upsert({
    where: { scopeKey },
    update: {
      rulesId: rule.id,
      activatedBy: input.actor.actorId,
      activatedAt: new Date(),
      note: input.note ?? null,
    },
    create: {
      scopeKey,
      rulesId: rule.id,
      activatedBy: input.actor.actorId,
      note: input.note ?? null,
    },
    include: { rules: true },
  });
}

const sessionSelect = {
  id: true,
  classId: true,
  semesterId: true,
  date: true,
  semester: { select: { deletedAt: true } },
} as const;

async function resolveAssessmentSource(
  tx: Prisma.TransactionClient,
  key: { source: z.output<typeof sourceSchema>; rulesId: string; dimension: Dimension },
  access: FormalAssessmentAccess,
) {
  const { kind, id } = key.source;
  const row =
    kind === "event"
      ? await tx.event.findUnique({ where: { id }, include: { session: { select: sessionSelect } } })
      : await tx.studentQuestionResponse.findUnique({
          where: { id },
          include: {
            session: { select: sessionSelect },
            questionVersion: { select: { questionId: true } },
          },
        });
  if (!row || !access.studentIds.includes(row.studentId)) {
    throw new ServiceError("评价来源不存在或超出授权范围", 403);
  }
  const isResponse = "questionVersionId" in row;
  const classId = isResponse ? row.classId : row.session.classId;
  if (
    !classId ||
    !access.classIds.includes(classId) ||
    (row.session &&
      (row.session.classId !== classId ||
        row.session.semesterId !== access.semesterId ||
        row.session.semester.deletedAt)) ||
    (isResponse && (row.questionId !== row.questionVersion.questionId || row.submissionStatus !== "submitted"))
  ) {
    throw new ServiceError("评价来源状态无效或不在当前活跃学期班级范围内", 403);
  }
  const liveClass = await tx.class.findFirst({
    where: {
      id: classId,
      semesterId: access.semesterId,
      deletedAt: null,
      semester: { deletedAt: null },
    },
    select: { id: true },
  });
  if (!liveClass) throw new ServiceError("评价来源所属班级已归档或不可用", 403);

  const rule = await tx.scoringRuleVersion.findUnique({ where: { id: key.rulesId } });
  if (!rule) throw new ServiceError("评分规则版本不存在", 404);
  const parsedRules = rulesSchema.parse(JSON.parse(rule.configJson));
  const canonicalConfig = canonical(parsedRules);
  if (rule.contentHash !== sha256(rule.algorithmVersion + "\n" + canonicalConfig)) {
    throw new ServiceError("评分规则快照哈希校验失败", 409);
  }

  return {
    chain: {
      studentId: row.studentId,
      episodeKey: `${kind}:${id}`,
      dimension: key.dimension,
      rulesId: rule.id,
    },
    seal: {
      sourceHash: sha256(canonical({ kind, semesterId: access.semesterId, row })),
      sourceVersion: isResponse
        ? `${row.questionVersionId}:${row.updatedAt.toISOString()}`
        : row.createdAt.toISOString(),
    },
    rubricVersion: rule.version,
  };
}

export async function submitFormalAssessmentCandidate(
  db: PrismaClient,
  rawInput: unknown,
  access: FormalAssessmentAccess,
) {
  const input = submitCandidateSchema.parse(rawInput);
  return db.$transaction(async (tx) => {
    const { chain, seal, rubricVersion } = await resolveAssessmentSource(tx, input, access);
    const last = await tx.eventAssessment.findFirst({
      where: chain,
      orderBy: { revision: "desc" },
      select: { id: true, revision: true },
    });
    if (input.expectedSourceHash !== seal.sourceHash || input.expectedRevision !== (last?.revision ?? 0)) {
      throw new ServiceError("评价候选基线已过期，请刷新来源摘要后重试", 409);
    }
    return tx.eventAssessment.create({
      data: {
        ...chain,
        ...seal,
        rubricVersion,
        ...(input.source.kind === "event" ? { eventId: input.source.id } : { responseId: input.source.id }),
        assessorKind: input.assessorKind,
        signedGrade: input.signedGrade,
        baseWeight: input.baseWeight ?? 1,
        proposedMultiplier: input.proposedMultiplier ?? null,
        createdAt: BigInt(Date.now()),
        revision: input.expectedRevision + 1,
        previousRevision: last?.revision ?? null,
        supersedesId: last?.id ?? null,
      },
    });
  });
}

export async function approveAssessmentCandidate(
  db: LedgerDatabase,
  input: {
    assessmentId: string;
    approvalRef: string;
    effectiveMultiplier?: number | null;
    effectiveAtMs?: number;
    revokePrevious?: boolean;
    actor: FormalAssessmentActor;
  },
) {
  assertTeacherActor(input.actor, "发布正式评价");
  if (input.effectiveMultiplier != null && input.effectiveMultiplier !== 1)
    throw new ServiceError("单事件倍率规则及理由审批尚未配置，仅允许默认倍率", 409);
  const approvalRef = input.approvalRef.trim();
  if (!approvalRef) throw new ServiceError("必须提供教师审批引用 approvalRef", 400);

  return inTransaction(db, async (tx) => {
    const target = await tx.eventAssessment.findUnique({ where: { id: input.assessmentId } });
    if (!target) throw new ServiceError("待发布评价不存在", 404);
    if (target.status !== "pending") {
      throw new ServiceError(`当前评价状态为 ${target.status}，无法重复发布`, 409);
    }
    if (target.baseWeight !== 1 || (target.proposedMultiplier != null && target.proposedMultiplier !== 1))
      throw new ServiceError("评价候选包含未经规则批准的权重", 409);
    if (target.invalidated) {
      throw new ServiceError("源事件已漂移失效，无法发布过期评价候选", 409);
    }

    const baseNow = BigInt(input.effectiveAtMs ?? Date.now());
    let effectiveAt = baseNow >= target.createdAt ? baseNow : target.createdAt;

    const currentEffective = await tx.eventAssessment.findFirst({
      where: {
        studentId: target.studentId,
        episodeKey: target.episodeKey,
        dimension: target.dimension,
        rulesId: target.rulesId,
        status: "effective",
      },
    });
    if (currentEffective) {
      if (!input.revokePrevious) {
        throw new ServiceError("同维度同事件已存在生效评价，请显式撤销或启用 revokePrevious", 409);
      }
      const prevEff = currentEffective.effectiveAt ?? BigInt(0);
      const prevRevokeAt = effectiveAt > prevEff ? effectiveAt : prevEff + BigInt(1);
      effectiveAt = prevRevokeAt;
      await tx.eventAssessment.update({
        where: { id: currentEffective.id },
        data: {
          status: "revoked",
          revokedAt: prevRevokeAt,
          closureRef: `superseded_by:${target.id}`,
        },
      });
    }

    return tx.eventAssessment.update({
      where: { id: target.id },
      data: {
        status: "effective",
        effectiveAt,
        approvalRef,
        effectiveMultiplier: input.effectiveMultiplier ?? target.proposedMultiplier ?? 1,
      },
    });
  });
}

export async function rejectAssessmentCandidate(
  db: PrismaClient,
  input: {
    assessmentId: string;
    closureRef: string;
    rejectedAtMs?: number;
    actor: FormalAssessmentActor;
  },
) {
  assertTeacherActor(input.actor, "驳回评价候选");
  const closureRef = input.closureRef.trim();
  if (!closureRef) throw new ServiceError("必须提供驳回说明 closureRef", 400);
  const target = await db.eventAssessment.findUnique({ where: { id: input.assessmentId } });
  if (!target) throw new ServiceError("评价候选不存在", 404);
  if (target.status !== "pending") throw new ServiceError("仅 pending 状态评价可驳回", 409);
  const now = BigInt(input.rejectedAtMs ?? Date.now());
  return db.eventAssessment.update({
    where: { id: target.id },
    data: {
      status: "rejected",
      rejectedAt: now >= target.createdAt ? now : target.createdAt,
      closureRef,
    },
  });
}

export async function revokeEffectiveAssessment(
  db: PrismaClient,
  input: {
    assessmentId: string;
    closureRef: string;
    revokedAtMs?: number;
    actor: FormalAssessmentActor;
  },
) {
  assertTeacherActor(input.actor, "撤销生效评价");
  const closureRef = input.closureRef.trim();
  if (!closureRef) throw new ServiceError("必须提供撤销原因 closureRef", 400);
  const target = await db.eventAssessment.findUnique({ where: { id: input.assessmentId } });
  if (!target) throw new ServiceError("评价不存在", 404);
  if (target.status !== "effective" || target.effectiveAt === null) {
    throw new ServiceError("仅 effective 状态评价可撤销", 409);
  }
  const now = BigInt(input.revokedAtMs ?? Date.now());
  const revokedAt = now > target.effectiveAt ? now : target.effectiveAt + BigInt(1);
  return db.eventAssessment.update({
    where: { id: target.id },
    data: {
      status: "revoked",
      revokedAt,
      closureRef,
    },
  });
}

/**
 * Product Decision (Issue #120 #issuecomment-7732804661):
 * EventAssessment is correctable/deletable teaching research data owned by teachers.
 * Teachers may delete; Agents are strictly forbidden from deleting.
 */
export async function deleteAssessmentByTeacher(
  db: PrismaClient,
  input: {
    assessmentId: string;
    actor: FormalAssessmentActor;
  },
) {
  assertTeacherActor(input.actor, "删除评价记录");
  const existing = await db.eventAssessment.findUnique({
    where: { id: input.assessmentId },
    select: { id: true, studentId: true, dimension: true, revision: true },
  });
  if (!existing) throw new ServiceError("待删除的评价记录不存在", 404);
  const child = await db.eventAssessment.findFirst({
    where: { supersedesId: existing.id },
    select: { id: true },
  });
  if (child) {
    throw new ServiceError("该评价存在后续修订版本，请先删除最新修订后再删除前置版本", 409);
  }
  await db.eventAssessment.delete({ where: { id: existing.id } });
  return { deletedId: existing.id, studentId: existing.studentId, dimension: existing.dimension };
}

export interface StudentEffectiveDimensionsResult {
  ruleVersion: string | null;
  rulesId: string | null;
  dimensions: DimensionEntry[];
  episodeDimensionMap: Record<string, Dimension[]>;
  activeAssessmentCount: number;
}

export async function queryEffectiveStudentDimensions(
  db: PrismaClient,
  input: {
    studentId: string;
    rulesId?: string;
    scopeKey?: string;
    asOfMs?: number;
  },
): Promise<StudentEffectiveDimensionsResult> {
  let ruleRow = input.rulesId
    ? await db.scoringRuleVersion.findUnique({ where: { id: input.rulesId } })
    : null;
  if (!ruleRow) {
    const scopeKey = input.scopeKey?.trim() || "global";
    const activation = await db.scoringRuleActivation.findUnique({
      where: { scopeKey },
      include: { rules: true },
    });
    ruleRow = activation && activation.activatedAt.getTime() <= (input.asOfMs ?? Date.now()) ? activation.rules : null;
  }

  if (!ruleRow) {
    return {
      ruleVersion: null,
      rulesId: null,
      dimensions: dimensions.map((key) => ({
        key,
        label: FORMAL_DIMENSION_META[key].label,
        group: FORMAL_DIMENSION_META[key].group,
        score: null,
        status: "unknown",
        evidenceCount: 0,
      })),
      episodeDimensionMap: {},
      activeAssessmentCount: 0,
    };
  }

  const parsedRules: EvaluationRules = rulesSchema.parse(JSON.parse(ruleRow.configJson));
  const at = BigInt(input.asOfMs ?? Date.now());
  if (ruleRow.algorithmVersion !== "b4-replay-v2" ||
      ruleRow.contentHash !== sha256(ruleRow.algorithmVersion + "\n" + canonical(parsedRules)))
    throw new ServiceError("正式评价规则版本摘要无效", 409);
  const rows = await db.eventAssessment.findMany({
    where: {
      studentId: input.studentId,
      rulesId: ruleRow.id,
      invalidated: false,
      status: { in: ["effective", "revoked"] },
      effectiveAt: { lte: at },
      OR: [{ revokedAt: null }, { revokedAt: { gt: at } }],
    },
    orderBy: [{ effectiveAt: "asc" }, { revision: "asc" }],
    include: {
      event: { select: { type: true, createdAt: true, sessionId: true, session: { select: { date: true } } } },
      response: { select: { occurredAt: true, createdAt: true, sessionId: true, submissionStatus: true, classification: true } },
    },
  });

  const byDim = new Map<Dimension, typeof rows>();
  const episodeDimensionMap: Record<string, Dimension[]> = {};
  for (const dim of dimensions) byDim.set(dim, []);
  for (const row of rows) {
    const dim = row.dimension as Dimension;
    if (!byDim.has(dim)) continue;
    byDim.get(dim)!.push(row);
    const list = episodeDimensionMap[row.episodeKey] ?? [];
    if (!list.includes(dim)) list.push(dim);
    episodeDimensionMap[row.episodeKey] = list;
  }

  const asOf = new Date(Number(at));
  const entries: DimensionEntry[] = await Promise.all(dimensions.map(async (key): Promise<DimensionEntry> => {
    const allDimRows = byDim.get(key) ?? [];
    const meta = { key, ...FORMAL_DIMENSION_META[key] };
    if (key === "external") return projectExternalEvidence(db,input.studentId,asOf,parsedRules);
    const level = key === "ability" || key === "relationship";
    const confirmed = level ? await loadOpportunityRoster(db,input.studentId,key,asOf) : null;
    if(level && !confirmed)
      return {...meta,score:null,status:allDimRows.length?"provisional":"unknown",evidenceCount:0,
        explanation:"没有当前有效、经过教师逐项确认的完整观察机会窗口；不能从已有评价条数推算覆盖率"};
    const dimRows = confirmed ? allDimRows.filter(r=>confirmed.links.has(r.episodeKey)) : allDimRows;
    const policy = parsedRules.policies[key];
    const events = dimRows.flatMap((row) => {
      const source = row.event ? "event" : "question_response";
      const type = row.event?.type ?? row.response?.classification;
      const occurredAt = row.event?.session.date ?? row.response?.occurredAt;
      const recordedAt = row.event?.createdAt ?? row.response?.createdAt;
      if (row.signedGrade === null || !type || !occurredAt || !recordedAt ||
          recordedAt > asOf || !evidenceTimeAtOrBefore(occurredAt, asOf) ||
          row.baseWeight !== 1 || (row.effectiveMultiplier !== null && row.effectiveMultiplier !== 1) ||
          !Object.hasOwn(policy.sourceWeights, source) || !Object.hasOwn(policy.typeWeights, type) ||
          !Object.hasOwn(policy.verificationWeights, "teacher_confirmed") ||
          (row.response && row.response.submissionStatus !== "submitted")) return [];
      // Date-only evidence is known only to day precision; use the conservative
      // end of that day, not the later database insertion/approval timestamp.
      const time = Date.parse(occurredAt.length === 10 ? occurredAt + "T23:59:59.999Z" : occurredAt);
      return [{ key: row.episodeKey, studentId: row.studentId, time, score: row.signedGrade,
        source, type, verification: "teacher_confirmed", sessionId: row.event?.sessionId ?? row.response?.sessionId ?? undefined,
        ...(confirmed ? {opportunityId:confirmed.links.get(row.episodeKey)} : {}) }];
    });
    // A missing weight mapping must not silently turn a published assessment into a zero.
    if (events.length !== dimRows.filter((r) => r.signedGrade !== null).length || !events.length) {
      return { ...meta, score: null, status: "unknown", evidenceCount: events.length,
        explanation: "缺少适用的规则权重、有效发生时点或已确认评价；历史机会覆盖尚未核实" };
    }
    // Repeat factors use chronological order within the same observed session/type.
    const repeats = new Map<string, number>();
    const ordered = events.sort((a,b) => a.time-b.time || a.key.localeCompare(b.key)).map((e) => {
      const k = JSON.stringify([e.sessionId ?? e.key, e.source, e.type]);
      const repeatIndex = repeats.get(k) ?? 0;
      repeats.set(k, repeatIndex+1);
      return { ...e, repeatIndex };
    });
    const result = replay({ studentId: input.studentId, dimension: key, asOf: Number(at),
      opportunities: null, events: ordered }, parsedRules, confirmed?.roster);
    const status: DimensionEntry["status"] = result.status === "available" ? "published"
      : result.status === "inactive" ? "unknown"
      : result.status === "stale" ? "stale"
      : result.status === "provisional" ? "provisional" : "unknown";
    return { ...meta, score: result.value === 0 ? null : result.value, status,
      evidenceCount: result.episodes, decayRecovery: result.negative < 0,
      explanation: (confirmed ? `已确认观察窗口 ${confirmed.window.from} 至 ${confirmed.window.through} · r${confirmed.window.revision}；有效评分覆盖 ${result.coveredOpportunities ?? 0}/${result.opportunities ?? "未知"}；` : "") + result.reason };
  }));

  return {
    ruleVersion: ruleRow.version,
    rulesId: ruleRow.id,
    dimensions: entries,
    episodeDimensionMap,
    activeAssessmentCount: rows.length,
  };
}
