import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { parseLessonFeedbackMaterial } from "@/lib/feedback-materials";
import { setSessionCommonMaterial } from "@/services/common-material-service";
import { createStudentFeedbackPlan } from "@/services/feedback-plan/student-plan";
import { parseStudentContext } from "@/services/feedback-plan/model";
import { confirmGroupLesson, createClassGroup, createGroupLesson, linkGroupLessonSession } from "@/services/group-lesson-service";

const marker = "test-group-material-opt-out";
const semesterId = `${marker}-semester`;
const scopes: Array<{ classId: string; sessionId: string; studentIds: string[] }> = [];
let groupLessonId = "";
let revisionId = "";

beforeAll(async () => {
  await prisma.semester.create({ data: { id: semesterId, name: "合成材料例外学期", startDate: "2045-01-01", endDate: "2045-12-31" } });
  for (const [index, name] of ["张三", "李四"].entries()) {
    const klass = await prisma.class.create({ data: { semesterId, code: `${marker}-${index}`, name: `合成材料班${index + 1}` } });
    const session = await prisma.classSession.create({ data: { semesterId, classId: klass.id, code: `204506010${index + 1}`, date: "2045-06-01", semesterNumber: index + 1, lessonNumber: 1 } });
    const student = await prisma.student.create({ data: { studentId: `${marker}-${index}`, name, gender: "未知", enrollments: { create: { semesterId, classId: klass.id } } } });
    await prisma.event.create({ data: { studentId: student.id, sessionId: session.id, type: "课堂表现", description: "完成合成练习", rawText: "合成事实" } });
    scopes.push({ classId: klass.id, sessionId: session.id, studentIds: [student.id] });
  }
  const group = await createClassGroup(semesterId, { name: "合成材料例外组", classIds: scopes.map((scope) => scope.classId), leadClassId: scopes[0].classId });
  const lesson = await createGroupLesson(group.id, { title: "合成共同内容", sequence: 1, material: parseLessonFeedbackMaterial("《合成共同内容》群反馈\n课堂内容\n合成共同知识点", "合成测评说明") });
  groupLessonId = lesson.id;
  const revision = await confirmGroupLesson(lesson.id);
  revisionId = revision.id;
  for (const scope of scopes) await linkGroupLessonSession(lesson.id, { sessionId: scope.sessionId, syncStatus: "synced", comparable: true });
});

afterAll(async () => {
  await prisma.feedbackPlan.deleteMany({ where: { semesterId } });
  await prisma.classGroup.deleteMany({ where: { semesterId } });
  await prisma.classSession.deleteMany({ where: { semesterId } });
  await prisma.student.deleteMany({ where: { studentId: { startsWith: marker } } });
  await prisma.class.deleteMany({ where: { semesterId } });
  await prisma.semester.deleteMany({ where: { id: semesterId } });
});

function createPlan(key: string) {
  return createStudentFeedbackPlan({ requestKey: `${marker}-${key}`, semesterId, type: "event_micro", outputRequirement: "合成反馈要求", groupLessonId, sharedLessonRevisionId: revisionId, sharedMaterialConfirmed: true, scopes });
}

describe("per-session material opt-out in a group plan", () => {
  it("keeps one session empty without stripping its sibling or rewriting a frozen plan", async () => {
    const original = await createPlan("before");
    expect(original.items.every((item) => parseStudentContext(item.contextSnapshot)?.lessonMaterial.lessonTitle === "合成共同内容")).toBe(true);
    const originalSnapshot = original.inputSnapshot;
    await setSessionCommonMaterial(scopes[0].sessionId, null, prisma);
    const afterOptOut = await createPlan("after-opt-out");
    const first = afterOptOut.items.find((item) => item.classId === scopes[0].classId)!;
    const sibling = afterOptOut.items.find((item) => item.classId === scopes[1].classId)!;
    expect(parseStudentContext(first.contextSnapshot)?.lessonMaterial).toMatchObject({ lessonTitle: "", groupFeedbackRaw: "", assessmentBriefRaw: "", classroomContent: [] });
    expect(parseStudentContext(sibling.contextSnapshot)?.lessonMaterial.lessonTitle).toBe("合成共同内容");
    expect((await prisma.feedbackPlan.findUniqueOrThrow({ where: { id: original.id } })).inputSnapshot).toBe(originalSnapshot);
    expect((await prisma.groupLessonRevision.findUniqueOrThrow({ where: { id: revisionId } })).materialSnapshot).toContain("合成共同知识点");

    await setSessionCommonMaterial(scopes[0].sessionId, "inherit", prisma);
    const restored = await createPlan("restored");
    expect(restored.items.every((item) => parseStudentContext(item.contextSnapshot)?.lessonMaterial.lessonTitle === "合成共同内容")).toBe(true);
    const frozenOptOut = await prisma.feedbackPlanItem.findUniqueOrThrow({ where: { id: first.id } });
    expect(parseStudentContext(frozenOptOut.contextSnapshot)?.lessonMaterial.lessonTitle).toBe("");
  });
});
