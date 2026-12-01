import { afterAll, describe, expect, it } from "vitest";
import { createEmptyLessonFeedbackMaterial } from "@/lib/feedback-materials";
import { prisma } from "@/lib/prisma";
import { runAgentOperation } from "@/services/agent-workflow-service";

const semesterId = "test-agent-group-lesson-semester";
const classId = "test-agent-group-lesson-class";
const groupId = "test-agent-group-lesson-group";
const sessionId = "test-agent-group-lesson-session";
let lessonId = "";

afterAll(async () => {
  await prisma.systemLog.deleteMany({ where: { targetId: { in: [groupId, lessonId, sessionId] } } });
  await prisma.groupLessonSession.deleteMany({ where: { sessionId } });
  await prisma.classSession.deleteMany({ where: { id: sessionId } });
  await prisma.groupLesson.deleteMany({ where: { groupId } });
  await prisma.classGroup.deleteMany({ where: { id: groupId } });
  await prisma.class.deleteMany({ where: { id: classId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

describe("agent shared lesson management", () => {
  it("creates one lesson per key, guards draft edits, and confirms a material revision", async () => {
    await prisma.semester.create({ data: { id: semesterId, name: "合成共同课学期", startDate: "2026-01-01", endDate: "2026-12-31" } });
    await prisma.class.create({ data: { id: classId, semesterId, code: "TEST-AGENT-GROUP-LESSON" } });
    await prisma.classGroup.create({ data: { id: groupId, semesterId, name: "合成并行班", leadClassId: classId,
      memberships: { create: [{ classId }] } } });

    const emptyMaterial = createEmptyLessonFeedbackMaterial();
    const creation = { operation: "create_group_lesson" as const, groupId, requestKey: "test-agent-shared-lesson-1",
      lesson: { title: "第 1 讲", sequence: 1, material: emptyMaterial } };
    const created = await runAgentOperation(creation);
    lessonId = (created.resource as { id: string }).id;
    expect(created).toMatchObject({ resource: { groupId, sequence: 1, duplicate: false } });
    expect(await runAgentOperation(creation)).toMatchObject({ resource: { id: lessonId, duplicate: true } });
    await expect(runAgentOperation({ ...creation, lesson: { ...creation.lesson, title: "另一讲" } }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });

    const detail = await runAgentOperation({ operation: "get_group_lesson", lessonId });
    const originalUpdatedAt = (detail.resource as { updatedAt: Date }).updatedAt.toISOString();
    const material = { ...emptyMaterial, lessonTitle: "合成课程主题" };
    const revisionInput = { operation: "update_group_lesson" as const, lessonId, expectedUpdatedAt: originalUpdatedAt,
      changes: { material } };
    const updated = await runAgentOperation(revisionInput);
    expect(updated).toMatchObject({ resource: { id: lessonId, duplicate: false } });
    expect(await runAgentOperation(revisionInput)).toMatchObject({ resource: { id: lessonId, duplicate: true } });
    await expect(runAgentOperation({ operation: "update_group_lesson", lessonId, expectedUpdatedAt: originalUpdatedAt,
      changes: { title: "旧状态标题" } })).rejects.toMatchObject({ status: 409, code: "conflict" });
    await expect(runAgentOperation({ operation: "confirm_group_lesson", lessonId, expectedUpdatedAt: originalUpdatedAt }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const updatedAt = (updated.resource as { updatedAt: Date }).updatedAt.toISOString();
    expect(await runAgentOperation({ operation: "confirm_group_lesson", lessonId, expectedUpdatedAt: updatedAt }))
      .toMatchObject({ resource: { lessonId, revision: 1, duplicate: false } });
    expect(await runAgentOperation({ operation: "confirm_group_lesson", lessonId, expectedUpdatedAt: updatedAt }))
      .toMatchObject({ resource: { lessonId, revision: 1, duplicate: true } });
    expect(await runAgentOperation({ operation: "get_group_lesson", lessonId }))
      .toMatchObject({ resource: { revision: 1, hasUnconfirmedChanges: false, material: { lessonTitle: "合成课程主题" } } });

    await prisma.classSession.create({ data: { id: sessionId, code: "test-agent-group-lesson-code", semesterId,
      classId, semesterNumber: 1, lessonNumber: 1, date: "2026-01-10" } });
    const session = await runAgentOperation({ operation: "get_session", sessionId });
    const emptyLinkFingerprint = (session.resource as { groupLessonLinkFingerprint: string }).groupLessonLinkFingerprint;
    const linkInput = { operation: "set_session_group_progress" as const, sessionId, groupLessonId: lessonId,
      expectedLinkFingerprint: emptyLinkFingerprint };
    const linked = await runAgentOperation(linkInput);
    expect(linked).toMatchObject({ resource: { duplicate: false,
      progress: { status: "linked", lesson: { id: lessonId } } } });
    expect(await runAgentOperation(linkInput)).toMatchObject({ resource: { duplicate: true } });
    const detailsInput = { operation: "set_group_lesson_link_details" as const, lessonId,
      expectedLinkFingerprint: (linked.resource as { linkFingerprint: string }).linkFingerprint,
      link: { sessionId, syncStatus: "partially_synced" as const, differenceSummary: "合成进度差异", comparable: false } };
    expect(await runAgentOperation(detailsInput)).toMatchObject({ resource: { duplicate: false,
      syncStatus: "partially_synced", comparable: false } });
    expect(await runAgentOperation(detailsInput)).toMatchObject({ resource: { duplicate: true } });
    await expect(runAgentOperation({ operation: "set_session_group_progress", sessionId,
      groupLessonId: null, expectedLinkFingerprint: emptyLinkFingerprint }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const progress = await runAgentOperation({ operation: "get_session_group_progress", sessionId });
    const linkedFingerprint = (progress.resource as { linkFingerprint: string }).linkFingerprint;
    expect(await runAgentOperation({ operation: "set_session_group_progress", sessionId,
      groupLessonId: null, expectedLinkFingerprint: linkedFingerprint }))
      .toMatchObject({ resource: { duplicate: false, progress: { status: "independent" } } });
    expect(await runAgentOperation({ operation: "set_session_group_progress", sessionId,
      groupLessonId: null, expectedLinkFingerprint: linkedFingerprint }))
      .toMatchObject({ resource: { duplicate: true } });
  });

  it("reapplies semester material at the read revision and backs up before deleting an unused draft", async () => {
    const emptyMaterial = createEmptyLessonFeedbackMaterial();
    const second = await runAgentOperation({ operation: "create_group_lesson", groupId,
      requestKey: "test-agent-shared-lesson-2", lesson: { title: "第 2 讲", sequence: 2, material: emptyMaterial } });
    const secondId = (second.resource as { id: string }).id;
    const originalUpdatedAt = (second.resource as { updatedAt: Date }).updatedAt.toISOString();
    await prisma.semester.update({ where: { id: semesterId }, data: {
      feedbackScriptLibraryName: "合成材料库",
      feedbackScriptLibraryJson: JSON.stringify({ version: 1, name: "合成材料库", warnings: [], entries: [
        { lessonNumber: 2, topic: "合成第二讲", groupFeedback: "合成群反馈", perfectPrivateFeedback: "全对", errorPrivateFeedback: "有误", note: "" },
      ] }),
      feedbackScriptLibraryUpdatedAt: new Date("2026-01-01T00:00:00.000Z"),
    } });
    const reapply = { operation: "reapply_group_lesson_material" as const, lessonId: secondId,
      expectedUpdatedAt: originalUpdatedAt, replaceExisting: false };
    expect(await runAgentOperation(reapply)).toMatchObject({ resource: { id: secondId, duplicate: false } });
    expect(await runAgentOperation(reapply)).toMatchObject({ resource: { id: secondId, duplicate: true } });
    expect(await runAgentOperation({ operation: "get_group_lesson", lessonId: secondId }))
      .toMatchObject({ resource: { title: "合成第二讲", material: { groupFeedbackRaw: "合成群反馈" } } });

    await prisma.semester.update({ where: { id: semesterId }, data: {
      feedbackScriptLibraryJson: JSON.stringify({ version: 1, name: "合成材料库", warnings: [], entries: [
        { lessonNumber: 2, topic: "合成第二讲新稿", groupFeedback: "合成新群反馈", perfectPrivateFeedback: "全对", errorPrivateFeedback: "有误", note: "" },
      ] }),
      feedbackScriptLibraryUpdatedAt: new Date("2026-01-02T00:00:00.000Z"),
    } });
    await expect(runAgentOperation({ ...reapply, replaceExisting: true }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
    const latest = await runAgentOperation({ operation: "get_group_lesson", lessonId: secondId });
    const latestUpdatedAt = (latest.resource as { updatedAt: Date }).updatedAt.toISOString();
    expect(await runAgentOperation({ ...reapply, expectedUpdatedAt: latestUpdatedAt, replaceExisting: true }))
      .toMatchObject({ resource: { title: "合成第二讲新稿", duplicate: false } });

    const third = await runAgentOperation({ operation: "create_group_lesson", groupId,
      requestKey: "test-agent-shared-lesson-3", lesson: { title: "合成误建讲次", sequence: 3, material: emptyMaterial } });
    const thirdId = (third.resource as { id: string }).id;
    await expect(runAgentOperation({ operation: "delete_unconfirmed_group_lesson", lessonId: thirdId,
      expectedUpdatedAt: originalUpdatedAt })).rejects.toMatchObject({ status: 409, code: "conflict" });
    const thirdUpdatedAt = (third.resource as { updatedAt: Date }).updatedAt.toISOString();
    expect(await runAgentOperation({ operation: "delete_unconfirmed_group_lesson", lessonId: thirdId,
      expectedUpdatedAt: thirdUpdatedAt })).toMatchObject({ resource: { id: thirdId, deleted: true } });
    expect(await prisma.groupLesson.findUnique({ where: { id: thirdId } })).toBeNull();
    const confirmed = await runAgentOperation({ operation: "get_group_lesson", lessonId });
    await expect(runAgentOperation({ operation: "delete_unconfirmed_group_lesson", lessonId,
      expectedUpdatedAt: (confirmed.resource as { updatedAt: Date }).updatedAt.toISOString() }))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
  });
});
