import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { LessonFeedbackMaterialSchema } from "@/lib/contracts/feedback";
import { createEmptyLessonFeedbackMaterial, type LessonFeedbackMaterial } from "@/lib/feedback-materials";
import { prisma } from "@/lib/prisma";
import { getFeedbackScriptMaterial } from "@/services/feedback-script-library-service";
import { ServiceError } from "@/services/service-error";
import { assertSemesterAvailable, assertSessionAvailable } from "@/services/academic-scope-recycle-service";

type CommonMaterialDb = PrismaClient | Prisma.TransactionClient;

/**
 * A null database value historically meant "no independently saved snapshot".
 * Keep that meaning intact and use this tiny marker for a teacher's explicit
 * "本次不使用" choice. It is intentionally not a LessonFeedbackMaterial so
 * downstream code cannot accidentally treat it as usable course content.
 */
export const EXPLICIT_NONE_MATERIAL_SNAPSHOT = JSON.stringify({ version: 1, selection: "none" });
export type SessionMaterialSelection = "unselected" | "snapshot" | "explicit_none";

export function isExplicitNoneMaterialSnapshot(raw: string | null | undefined) {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { selection?: unknown };
    return parsed && parsed.selection === "none";
  } catch {
    return false;
  }
}

function parseMaterial(raw: string | null | undefined, sessionCode = "") {
  if (!raw || isExplicitNoneMaterialSnapshot(raw)) return null;
  try {
    const parsed = LessonFeedbackMaterialSchema.safeParse(JSON.parse(raw));
    return parsed.success ? { ...parsed.data, sessionCode: parsed.data.sessionCode || sessionCode } : null;
  } catch {
    return null;
  }
}

export function sessionMaterialSelection(
  raw: string | null | undefined,
  material: LessonFeedbackMaterial | null,
): SessionMaterialSelection {
  if (isExplicitNoneMaterialSnapshot(raw)) return "explicit_none";
  return material ? "snapshot" : "unselected";
}

function materialForSession(material: LessonFeedbackMaterial, sessionCode: string) {
  return sessionCode ? { ...material, sessionCode } : material;
}

function customMaterialForSession(material: LessonFeedbackMaterial, sessionCode: string) {
  const custom = materialForSession({ ...material }, sessionCode);
  delete custom.scriptLessonNumber;
  delete custom.semesterScriptSource;
  delete custom.perfectPrivateTemplate;
  delete custom.errorPrivateTemplate;
  delete custom.lessonSummary;
  delete custom.lessonSummarySourceHash;
  delete custom.lessonSummaryStatus;
  return custom;
}

/** Resolve a semester script without writing it or confirming it. */
export async function resolveSemesterCommonMaterial(
  db: CommonMaterialDb,
  semesterId: string,
  lessonNumber: number,
  sessionCode = "",
) {
  const material = await getFeedbackScriptMaterial(db, semesterId, lessonNumber);
  return material ? materialForSession(material, sessionCode) : null;
}

/** Save a script-derived draft on a GroupLesson. This never creates a revision. */
export async function setGroupLessonCommonMaterial(
  lessonId: string,
  lessonNumber: number | null,
  db: CommonMaterialDb,
) {
  const lesson = await db.groupLesson.findUnique({
    where: { id: lessonId },
    select: { id: true, sequence: true, materialSnapshot: true, group: { select: { semesterId: true } } },
  });
  if (!lesson) throw new ServiceError("共同课不存在", 404);
  await assertSemesterAvailable(lesson.group.semesterId, db);
  const material = lessonNumber === null
    ? createEmptyLessonFeedbackMaterial()
    : await resolveSemesterCommonMaterial(db, lesson.group.semesterId, lessonNumber);
  if (lessonNumber !== null && !material) throw new ServiceError(`学期公共材料库没有第 ${lessonNumber} 课`, 404);
  const next = material ?? createEmptyLessonFeedbackMaterial();
  const updated = await db.groupLesson.update({
    where: { id: lessonId },
    data: { materialSnapshot: JSON.stringify(next) },
    select: { id: true, title: true, sequence: true, revision: true, confirmedAt: true, materialSnapshot: true },
  });
  return { ...updated, material: next, hasUnconfirmedChanges: true };
}

/** Save a local snapshot, opt out, or restore shared-material inheritance. */
export async function setSessionCommonMaterial(
  sessionId: string,
  selection: number | null | LessonFeedbackMaterial | "inherit",
  db: CommonMaterialDb,
) {
  const session = await db.classSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      code: true,
      semesterId: true,
      groupLessonSession: { select: { groupLessonId: true } },
    },
  });
  if (!session) throw new ServiceError("课次不存在", 404);
  await assertSessionAvailable(session.id, db);
  // A linked session may explicitly opt out for its own feedback plan. The
  // marker lives on this session only and never edits the shared lesson.
  if (selection === "inherit" && !session.groupLessonSession) throw new ServiceError("当前课次没有关联共同课", 409);
  if (session.groupLessonSession && selection !== null && selection !== "inherit") throw new ServiceError("当前课次已关联共同课，请在共同课材料中调整", 409);
  const material = typeof selection === "object" && selection !== null
    ? customMaterialForSession(selection, session.code)
    : selection === null || selection === "inherit"
      ? null
      : await resolveSemesterCommonMaterial(db, session.semesterId, selection, session.code);
  if (typeof selection === "number" && !material) throw new ServiceError(`学期公共材料库没有第 ${selection} 课`, 404);
  const updated = await db.classSession.update({
    where: { id: session.id },
    data: {
      commonMaterialSnapshot: selection === "inherit" ? null : material ? JSON.stringify(material) : EXPLICIT_NONE_MATERIAL_SNAPSHOT,
      // Keep the old nullable timestamp contract. The explicit-none marker is
      // the durable source of truth, while a material snapshot still has the
      // historical confirmation timestamp.
      commonMaterialConfirmedAt: material ? new Date() : null,
    },
    select: { id: true, code: true, commonMaterialSnapshot: true, commonMaterialConfirmedAt: true },
  });
  return {
    ...updated,
    material: parseMaterial(updated.commonMaterialSnapshot, updated.code),
    selection: sessionMaterialSelection(updated.commonMaterialSnapshot, parseMaterial(updated.commonMaterialSnapshot, updated.code)),
  };
}

export async function getSessionCommonMaterial(sessionId: string, db: CommonMaterialDb = prisma) {
  const session = await db.classSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      code: true,
      commonMaterialSnapshot: true,
      commonMaterialConfirmedAt: true,
      groupLessonSession: { select: { groupLessonId: true } },
    },
  });
  if (!session) return null;
  const material = parseMaterial(session.commonMaterialSnapshot, session.code);
  return {
    linkedGroupLessonId: session.groupLessonSession?.groupLessonId ?? null,
    confirmedAt: session.commonMaterialConfirmedAt,
    material,
    selection: sessionMaterialSelection(session.commonMaterialSnapshot, material),
  };
}
