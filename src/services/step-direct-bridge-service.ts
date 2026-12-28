import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/prisma";
import { LessonFeedbackMaterialSchema } from "@/lib/contracts/feedback";
import {
  STEP_BRIDGE_RECEIPT_V1,
  STEP_CLASSROOM_PRESET_V1,
  StepClassroomPresetV1Schema,
  StepClassroomResultV1Schema,
  type StepBridgeReceiptV1,
  type StepClassroomPresetV1,
  type StepClassroomResultV1,
} from "@/lib/contracts/step-direct-bridge";
import { assertProductCapability } from "@/lib/product-capability-guard";
import {
  createStepDeterministicResult,
  parseStepClassroomEnvelope,
  StepClassroomImportError,
} from "@/services/step-classroom-import-service";
import { ServiceError } from "@/services/service-error";
import { isExplicitNoneMaterialSnapshot } from "@/services/common-material-service";

type BridgeTx = Prisma.TransactionClient;

const TRANSFER_SELECT = {
  id: true,
  direction: true,
  transferId: true,
  revision: true,
  stepSessionId: true,
  sessionId: true,
  draftId: true,
  status: true,
  resultCode: true,
  studentCount: true,
  createdAt: true,
  updatedAt: true,
  committedAt: true,
} as const;

function parseMaterial(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const parsed = LessonFeedbackMaterialSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function loadPresetContent(db: PrismaClient | BridgeTx, sessionId: string) {
  const session = await db.classSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      code: true,
      date: true,
      lessonNumber: true,
      type: true,
      displayLabel: true,
      semesterId: true,
      classId: true,
      commonMaterialSnapshot: true,
      commonMaterialConfirmedAt: true,
      semester: { select: { id: true, name: true } },
      class: { select: { id: true, code: true, name: true } },
      groupLessonSession: {
        select: {
          groupLesson: {
            select: {
              title: true,
              revisions: {
                orderBy: { revision: "desc" },
                take: 1,
                select: { materialSnapshot: true },
              },
            },
          },
        },
      },
    },
  });
  if (!session) throw new ServiceError("课次不存在", 404);
  if (session.type !== "REGULAR" || session.lessonNumber === null) throw new ServiceError("只有具有稳定授课编号的正常课可以发送到 STEP", 409);
  if (!session.classId || !session.class) throw new ServiceError("全校课次不能发送到 STEP", 409);

  const students = await db.student.findMany({
    where: {
      enrollments: {
        some: {
          semesterId: session.semesterId,
          classId: session.classId,
          rosterStatus: "ACTIVE",
        },
      },
    },
    select: {
      studentId: true,
      name: true,
      photos: {
        where: { status: "current" },
        orderBy: [{ reviewedAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { avatarSha256: true },
      },
    },
    orderBy: { studentId: "asc" },
  });
  if (students.length === 0) throw new ServiceError("当前班级没有在读学生，无法发送到 STEP", 409);
  if (students.length > 60) throw new ServiceError("STEP 单个课堂最多支持 60 名学生", 409);

  const groupLesson = session.groupLessonSession?.groupLesson;
  // An explicit per-session opt-out wins over the shared lesson for this
  // export only. It does not mutate the shared revision or other classes.
  const optedOut = isExplicitNoneMaterialSnapshot(session.commonMaterialSnapshot);
  const material = optedOut ? null : parseMaterial(
    groupLesson?.revisions[0]?.materialSnapshot
      ?? (session.commonMaterialConfirmedAt ? session.commonMaterialSnapshot : null),
  );
  const title = session.displayLabel?.trim() || material?.lessonTitle.trim()
    || groupLesson?.title.trim()
    || `${session.class.name ?? session.class.code} ${session.date}`;

  return {
    semester: { id: session.semester.id, name: session.semester.name },
    session: {
      id: session.id,
      code: session.code,
      number: session.lessonNumber,
      date: session.date,
      title,
    },
    class: { id: session.class.id, code: session.class.code, name: session.class.name ?? "" },
    materials: {
      knowledgePoints: material?.assessmentFocus ?? [],
      classroomFocus: material?.classroomFocus ?? [],
      homework: material?.homework ?? [],
    },
    students: students.map((student) => ({
      studentId: student.studentId,
      name: student.name,
      ...(student.photos[0] ? { avatarHash: student.photos[0].avatarSha256.slice(0, 16) } : {}),
    })),
  };
}

export async function getStepClassroomPresetPreview(
  sessionId: string,
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  return loadPresetContent(db, sessionId);
}

export async function queueStepClassroomPreset(
  sessionId: string,
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  return db.$transaction(async (tx) => {
    const latest = await tx.stepBridgeTransfer.findFirst({
      where: { direction: "to_step", sessionId },
      orderBy: { revision: "desc" },
      select: { ...TRANSFER_SELECT, presetSnapshot: true },
    });
    if (latest?.status === "pending_send") {
      if (!latest.presetSnapshot) throw new ServiceError("STEP 发送记录缺少已确认预设", 409);
      let preset: StepClassroomPresetV1;
      try {
        preset = StepClassroomPresetV1Schema.parse(JSON.parse(latest.presetSnapshot));
      } catch {
        throw new ServiceError("STEP 已确认预设无法读取", 409);
      }
      return {
        transfer: {
          id: latest.id,
          direction: latest.direction,
          transferId: latest.transferId,
          revision: latest.revision,
          stepSessionId: latest.stepSessionId,
          sessionId: latest.sessionId,
          draftId: latest.draftId,
          status: latest.status,
          resultCode: latest.resultCode,
          studentCount: latest.studentCount,
          createdAt: latest.createdAt,
          updatedAt: latest.updatedAt,
          committedAt: latest.committedAt,
        },
        preset,
      };
    }
    const content = await loadPresetContent(tx, sessionId);
    const transferId = latest?.transferId ?? randomUUID();
    const revision = (latest?.revision ?? 0) + 1;
    const preset = {
      format: STEP_CLASSROOM_PRESET_V1,
      transferId,
      revision,
      ...content,
    } satisfies StepClassroomPresetV1;
    const transfer = await tx.stepBridgeTransfer.create({
      data: {
        direction: "to_step",
        transferId,
        revision,
        sessionId,
        presetSnapshot: JSON.stringify(preset),
        status: "pending_send",
        studentCount: content.students.length,
      },
      select: TRANSFER_SELECT,
    });
    return {
      transfer,
      preset,
    };
  });
}

export async function getNextQueuedStepPreset(db: PrismaClient = defaultPrisma) {
  assertProductCapability("stepDirectBridge");
  const transfer = await db.stepBridgeTransfer.findFirst({
    where: { direction: "to_step", status: "pending_send" },
    orderBy: { createdAt: "asc" },
    select: { ...TRANSFER_SELECT, presetSnapshot: true },
  });
  if (!transfer) return null;
  if (!transfer.presetSnapshot) throw new ServiceError("STEP 发送记录缺少已确认预设", 409);
  let preset: StepClassroomPresetV1;
  try {
    preset = StepClassroomPresetV1Schema.parse(JSON.parse(transfer.presetSnapshot));
  } catch {
    throw new ServiceError("STEP 已确认预设无法读取", 409);
  }
  return {
    transfer: {
      id: transfer.id,
      direction: transfer.direction,
      transferId: transfer.transferId,
      revision: transfer.revision,
      stepSessionId: transfer.stepSessionId,
      sessionId: transfer.sessionId,
      draftId: transfer.draftId,
      status: transfer.status,
      resultCode: transfer.resultCode,
      studentCount: transfer.studentCount,
      createdAt: transfer.createdAt,
      updatedAt: transfer.updatedAt,
      committedAt: transfer.committedAt,
    },
    preset,
  };
}

export async function markStepPresetDelivered(
  input: { transferId: string; revision: number; pairId?: string },
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  const transfer = await db.stepBridgeTransfer.findUnique({
    where: {
      direction_transferId_revision: {
        direction: "to_step",
        transferId: input.transferId,
        revision: input.revision,
      },
    },
    select: TRANSFER_SELECT,
  });
  if (!transfer) throw new ServiceError("发送记录不存在", 404);
  if (transfer.status === "sent") return transfer;
  if (transfer.status !== "pending_send") throw new ServiceError("发送记录当前不能确认送达", 409);
  return db.stepBridgeTransfer.update({
    where: { id: transfer.id },
    data: {
      status: "sent",
      resultCode: "received_by_step",
      ...(input.pairId ? { pairId: input.pairId } : {}),
    },
    select: TRANSFER_SELECT,
  });
}

function receiptFromTransfer(transfer: {
  transferId: string;
  revision: number;
  status: string;
  resultCode: string | null;
  studentCount: number;
}): StepBridgeReceiptV1 {
  const status = transfer.status === "committed"
    ? "committed"
    : transfer.status === "received_pending_action"
      ? "received_pending_action"
      : "needs_attention";
  return {
    format: STEP_BRIDGE_RECEIPT_V1,
    transferId: transfer.transferId,
    revision: transfer.revision,
    status,
    studentCount: transfer.studentCount,
    ...(transfer.resultCode ? { resultCode: transfer.resultCode } : {}),
  };
}

async function validateResultTarget(tx: BridgeTx, input: StepClassroomResultV1) {
  const matches = await tx.classSession.findMany({
    where: {
      semesterId: input.semester.id,
      classId: input.class.id,
      lessonNumber: input.session.number,
      type: "REGULAR",
    },
    select: {
      id: true,
      code: true,
      lessonNumber: true,
      semesterId: true,
      classId: true,
      semester: { select: { id: true } },
      class: { select: { id: true, code: true } },
    },
  });
  if (matches.length === 0) {
    throw new ServiceError(`当前班级找不到稳定授课编号 #${input.session.number}，请从 Student Track 重新发送该课次`, 409);
  }
  if (matches.length > 1) {
    throw new ServiceError(`当前班级稳定授课编号 #${input.session.number} 不唯一，不能自动绑定`, 409);
  }
  const session = matches[0];
  if (
    session.id !== input.session.id
    || session.code !== input.session.code
    || session.semester.id !== input.semester.id
    || session.lessonNumber !== input.session.number
  ) {
    throw new ServiceError(`稳定授课编号 #${input.session.number} 的绑定已变化，请从 Student Track 重新发送后再同步`, 409);
  }
  if (!session.class || session.classId !== input.class.id || session.class.code !== input.class.code) {
    throw new ServiceError("STEP 绑定的班级与目标课次不一致", 409);
  }
  return session;
}

async function createAttentionTransfer(
  tx: BridgeTx,
  input: StepClassroomResultV1,
  studentCount: number,
  resultCode: string,
) {
  const transfer = await tx.stepBridgeTransfer.create({
    data: {
      direction: "from_step",
      transferId: input.transferId,
      revision: input.revision,
      stepSessionId: input.stepSessionId,
      sessionId: input.session.id,
      status: "needs_attention",
      resultCode,
      studentCount,
    },
    select: TRANSFER_SELECT,
  });
  return receiptFromTransfer(transfer);
}

export async function receiveStepClassroomResult(
  unknownInput: unknown,
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  const input = StepClassroomResultV1Schema.parse(unknownInput);
  const envelope = parseStepClassroomEnvelope(input.classroomExport, { rejectCoordinates: true });
  if (envelope.payload.stepSessionId !== input.stepSessionId) {
    throw new StepClassroomImportError("STEP 课堂身份与直连包络不一致", 409);
  }
  if (envelope.payload.class.code !== input.class.code) {
    throw new StepClassroomImportError("STEP 班号与直连绑定不一致", 409);
  }

  return db.$transaction(async (tx) => {
    const existing = await tx.stepBridgeTransfer.findUnique({
      where: {
        direction_transferId_revision: {
          direction: "from_step",
          transferId: input.transferId,
          revision: input.revision,
        },
      },
      select: TRANSFER_SELECT,
    });
    if (existing) {
      const draft = existing.draftId
        ? await tx.draftRecord.findUnique({
            where: { id: existing.draftId },
            select: { rawText: true, sessionCode: true },
          })
        : null;
      if (
        existing.sessionId !== input.session.id
        || existing.stepSessionId !== input.stepSessionId
        || (draft && (draft.sessionCode !== input.session.code || draft.rawText !== envelope.dataText))
      ) {
        return {
          format: STEP_BRIDGE_RECEIPT_V1,
          transferId: input.transferId,
          revision: input.revision,
          status: "needs_attention",
          studentCount: envelope.payload.students.length,
          resultCode: "revision_conflict",
        } satisfies StepBridgeReceiptV1;
      }
      return receiptFromTransfer(existing);
    }
    const session = await validateResultTarget(tx, input);
    const recording = await tx.sessionRecording.findUnique({
      where: {
        sourceType_transferId_revision: {
          sourceType: "step",
          transferId: input.transferId,
          revision: input.revision,
        },
      },
      select: { sessionId: true, sourceSessionId: true },
    });
    if (recording && (recording.sessionId !== session.id || recording.sourceSessionId !== input.stepSessionId)) {
      throw new ServiceError("STEP 录音档案与课堂结果身份不一致", 409);
    }

    const conflictingClassroom = await tx.stepBridgeTransfer.findFirst({
      where: {
        direction: "from_step",
        sessionId: session.id,
        stepSessionId: { not: input.stepSessionId },
        draftId: { not: null },
      },
      select: { id: true },
    });
    if (conflictingClassroom) {
      return createAttentionTransfer(
        tx,
        input,
        envelope.payload.students.length,
        "session_bound_to_another_step_classroom",
      );
    }

    const latest = await tx.stepBridgeTransfer.findFirst({
      where: { direction: "from_step", stepSessionId: input.stepSessionId },
      orderBy: [{ revision: "desc" }, { createdAt: "desc" }],
      select: TRANSFER_SELECT,
    });
    if (latest && input.revision < latest.revision) {
      return createAttentionTransfer(tx, input, envelope.payload.students.length, "stale_revision");
    }
    if (latest && input.revision === latest.revision) {
      return createAttentionTransfer(tx, input, envelope.payload.students.length, "duplicate_revision");
    }

    const roster = await tx.student.findMany({
      where: {
        enrollments: {
          some: {
            semesterId: session.semesterId,
            classId: session.classId!,
            rosterStatus: "ACTIVE",
          },
        },
      },
      select: { id: true, studentId: true, name: true },
    });
    const byBusinessId = new Map(roster.map((student) => [student.studentId, student]));
    for (const student of envelope.payload.students) {
      const target = byBusinessId.get(student.studentId);
      if (!target) throw new StepClassroomImportError(`学号 ${student.studentId} 不属于目标课次班级`, 409);
      if (target.name !== student.name) throw new StepClassroomImportError(`学号 ${student.studentId} 的姓名与 ST 花名册不一致`, 409);
    }

    // Keep the complete deterministic STEP candidate in the draft. Assistant
    // roster precedence is evaluated again at teacher confirmation time, so a
    // roster draft that is later rejected cannot permanently erase STEP facts.
    const parsedResult = createStepDeterministicResult(envelope.payload);

    if (latest?.draftId) {
      const latestDraft = await tx.draftRecord.findUnique({
        where: { id: latest.draftId },
        select: { status: true },
      });
      if (latestDraft?.status === "pending") {
        await tx.draftRecord.update({ where: { id: latest.draftId }, data: { status: "superseded" } });
        await tx.stepBridgeTransfer.update({
          where: { id: latest.id },
          data: { status: "needs_attention", resultCode: "superseded_by_new_revision" },
        });
      }
    }

    const draft = await tx.draftRecord.create({
      data: {
        rawText: envelope.dataText,
        parsedResult: JSON.stringify(parsedResult),
        reviewResult: null,
        status: "pending",
        kind: latest?.draftId ? "replacement" : "standard",
        supersedesDraftId: latest?.draftId ?? null,
        sessionCode: session.code,
        studentId: envelope.payload.students[0]
          ? byBusinessId.get(envelope.payload.students[0].studentId)?.id ?? null
          : null,
      },
      select: { id: true },
    });
    const transfer = await tx.stepBridgeTransfer.create({
      data: {
        direction: "from_step",
        transferId: input.transferId,
        revision: input.revision,
        stepSessionId: input.stepSessionId,
        sessionId: session.id,
        draftId: draft.id,
        status: "received_pending_action",
        studentCount: envelope.payload.students.length,
      },
      select: TRANSFER_SELECT,
    });
    return receiptFromTransfer(transfer);
  }, { timeout: 15_000 });
}

export async function getStepBridgeReceipt(
  transferId: string,
  revision: number,
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  const transfer = await db.stepBridgeTransfer.findUnique({
    where: {
      direction_transferId_revision: {
        direction: "from_step",
        transferId,
        revision,
      },
    },
    select: TRANSFER_SELECT,
  });
  return transfer ? receiptFromTransfer(transfer) : null;
}

export async function getStepBridgeTransfer(
  id: string,
  db: PrismaClient = defaultPrisma,
) {
  assertProductCapability("stepDirectBridge");
  return db.stepBridgeTransfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
}

export async function getStepBridgeInboxSummary(db: PrismaClient = defaultPrisma) {
  assertProductCapability("stepDirectBridge");
  const inboxSelect = {
    id: true,
    revision: true,
    draftId: true,
    status: true,
    resultCode: true,
    studentCount: true,
    updatedAt: true,
    session: {
      select: {
        id: true,
        code: true,
        semesterId: true,
        semesterNumber: true,
        lessonNumber: true,
        displayLabel: true,
        classId: true,
        class: { select: { code: true, name: true } },
      },
    },
  } as const;
  const [pendingCount, latestPending, latestOverall] = await Promise.all([
    db.stepBridgeTransfer.count({
      where: { direction: "from_step", status: "received_pending_action" },
    }),
    db.stepBridgeTransfer.findFirst({
      where: { direction: "from_step", status: "received_pending_action" },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      select: inboxSelect,
    }),
    db.stepBridgeTransfer.findFirst({
      where: { direction: "from_step" },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      select: inboxSelect,
    }),
  ]);
  return { pendingCount, latest: latestPending ?? latestOverall };
}
