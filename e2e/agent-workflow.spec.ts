import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

const tokenHeader = { Authorization: "Bearer test-agent-token-0123456789abcdef0123456789" };
const headers = { ...tokenHeader, "X-ST-Agent-Data-Disclosure": "acknowledged" };

test("an external agent can recover one synthetic after-class workflow by stable IDs", async ({ request }) => {
  const endpoint = "/api/agent/v1";
  const call = async (data: Record<string, unknown>) => {
    const result = await request.post(endpoint, { headers, data });
    expect(result.ok(), JSON.stringify(await result.json())).toBeTruthy();
    return result.json();
  };

  expect((await request.get(endpoint)).status()).toBe(401);
  const catalog = await (await request.get(endpoint, { headers })).json();
  const missingDisclosure = await request.post(endpoint, { headers: tokenHeader, data: { operation: "list_semesters" } });
  expect(missingDisclosure.status()).toBe(400);
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("prepare_intake");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("list_teacher_tasks");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("list_observations");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("reapply_group_lesson_material");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("delete_unconfirmed_group_lesson");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("get_transcript_workspace");
  expect(catalog.operations.map((item: { name: string }) => item.name)).toContain("get_teaching_summary");
  expect(catalog.requestSchema.oneOf.length).toBeGreaterThan(20);
  expect(catalog.outOfScope).toContain("send");

  const semesterInput = { operation: "create_semester", requestKey: "test-agent-http-semester-1",
    name: "合成新学期", startDate: "2026-01-01", endDate: "2026-12-31" };
  const agentSemester = await call(semesterInput);
  const agentSemesterId = agentSemester.resource.id as string;
  expect((await call(semesterInput)).resource).toMatchObject({ id: agentSemesterId, duplicate: true });
  const classInput = { operation: "create_class", requestKey: "test-agent-http-class-1",
    semesterId: agentSemesterId, code: "TEST-AGENT-HTTP-C1", name: "合成班" };
  const agentClass = await call(classInput);
  const agentClassId = agentClass.resource.id as string;
  expect((await call(classInput)).resource.duplicate).toBe(true);
  const agentClassTwo = await call({ ...classInput, requestKey: "test-agent-http-class-2", code: "TEST-AGENT-HTTP-C2" });
  const studentInput = { operation: "create_student", requestKey: "test-agent-http-student-1",
    semesterId: agentSemesterId, classId: agentClassId, studentNumber: "TEST-AGENT-HTTP-S1", name: "张三", gender: "未知" };
  const agentStudent = await call(studentInput);
  const agentStudentId = agentStudent.resource.id as string;
  expect((await call(studentInput)).resource.duplicate).toBe(true);
  const agentStudentDetail = await call({ operation: "get_student", semesterId: agentSemesterId, studentId: agentStudentId });
  expect((await call({ operation: "set_student_roster_status", semesterId: agentSemesterId, studentId: agentStudentId,
    status: "INACTIVE", expectedStatusEffectiveAt: agentStudentDetail.resource.enrollment.statusEffectiveAt })).resource.rosterStatus).toBe("INACTIVE");
  expect((await call({ operation: "transfer_student", semesterId: agentSemesterId, studentId: agentStudentId,
    classId: agentClassTwo.resource.id, expectedClassId: agentClassId })).resource.classId).toBe(agentClassTwo.resource.id);
  const semesterDetail = await call({ operation: "get_semester", semesterId: agentSemesterId });
  expect((await call({ operation: "update_semester", semesterId: agentSemesterId,
    expectedProfileFingerprint: semesterDetail.resource.profileFingerprint,
    changes: { name: "合成新学期修订" } })).resource.name).toBe("合成新学期修订");
  const classDetail = await call({ operation: "get_class", classId: agentClassId });
  expect((await call({ operation: "update_class", classId: agentClassId,
    expectedProfileFingerprint: classDetail.resource.profileFingerprint,
    changes: { name: "合成班修订" } })).resource.name).toBe("合成班修订");
  const updatedStudent = await call({ operation: "update_student", semesterId: agentSemesterId, studentId: agentStudentId,
    expectedUpdatedAt: agentStudentDetail.resource.updatedAt,
    changes: { name: "李四" } });
  expect(updatedStudent.resource.name).toBe("李四");
  expect((await call({ operation: "set_student_labels", semesterId: agentSemesterId, studentId: agentStudentId,
    expectedUpdatedAt: updatedStudent.resource.updatedAt, labelNames: ["test-agent-课堂"] })).resource.labels).toEqual(["test-agent-课堂"]);
  const impact = await call({ operation: "preview_recycle_scope", kind: "class", scopeId: agentClassTwo.resource.id });
  expect((await call({ operation: "recycle_scope", kind: "class", scopeId: agentClassTwo.resource.id,
    expectedImpactFingerprint: impact.resource.impactFingerprint })).resource.duplicate).toBe(false);
  expect((await call({ operation: "restore_scope", kind: "class", scopeId: agentClassTwo.resource.id })).resource.restored).toBe(true);

  const semesters = await call({ operation: "list_semesters" });
  expect(semesters.resource.semesters.some((item: { id: string }) => item.id === TEST_FIXTURE.semester.id)).toBe(true);
  const semester = await call({ operation: "get_semester", semesterId: TEST_FIXTURE.semester.id });
  expect(semester.resource.id).toBe(TEST_FIXTURE.semester.id);
  const classes = await call({ operation: "list_classes", semesterId: TEST_FIXTURE.semester.id });
  expect(classes.resource.classes.some((item: { id: string }) => item.id === TEST_FIXTURE.independentClass.id)).toBe(true);
  const students = await call({ operation: "list_students", semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id });
  expect(students.resource.students.some((item: { id: string }) => item.id === TEST_FIXTURE.independentStudent.id)).toBe(true);
  const observations = await call({ operation: "list_observations", semesterId: TEST_FIXTURE.semester.id });
  expect(Array.isArray(observations.resource.observations)).toBe(true);
  const student = await call({ operation: "get_student", semesterId: TEST_FIXTURE.semester.id, studentId: TEST_FIXTURE.independentStudent.id });
  expect(student.resource.enrollment.classId).toBe(TEST_FIXTURE.independentClass.id);
  const preview = await call({ operation: "preview_session_creation", semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id, date: "2026-08-18" });
  expect(preview.resource.class.id).toBe(TEST_FIXTURE.independentClass.id);

  const sessionInput = {
    operation: "create_session", semesterId: TEST_FIXTURE.semester.id,
    classId: TEST_FIXTURE.independentClass.id,
    date: "2026-08-18",
    requestKey: "test-agent-workflow-session-20260818",
    groupProgressIntent: { type: "independent" },
    commonMaterialLessonNumber: null,
  };
  const created = await call(sessionInput);
  expect(created.resource.idempotentReplay).toBe(false);
  const session = created.resource as { id: string; code: string };
  expect((await call(sessionInput)).resource).toMatchObject({ id: session.id, idempotentReplay: true });
  const sessionDetail = await call({ operation: "get_session", sessionId: session.id });
  expect(sessionDetail.resource.code).toBe(session.code);
  const library = await call({ operation: "get_script_library", semesterId: TEST_FIXTURE.semester.id, sessionCode: session.code });
  expect(library.resource).toHaveProperty("recommendedLessonNumber");
  const transcript = await call({ operation: "get_transcript_workspace", sessionId: session.id });
  expect(transcript.resource.session.id).toBe(session.id);
  expect(transcript.resource.draft).toBeNull();
  const summary = await call({ operation: "get_teaching_summary", request: {
    scope: { type: "session", sessionCode: session.code }, includeCommunications: false,
  } });
  expect(summary.resource.facts).toBeDefined();
  const missingTranscriptConsent = await request.post(endpoint, { headers, data: {
    operation: "analyze_transcript", sessionId: session.id, rawText: "合成课堂记录",
  } });
  expect(missingTranscriptConsent.status()).toBe(400);
  const sessions = await call({ operation: "list_sessions", semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id });
  expect(sessions.resource.sessions.some((item: { id: string }) => item.id === session.id)).toBe(true);
  const scoreInput = { operation: "submit_quick_scores", sessionId: session.id, scores: [{
    studentId: TEST_FIXTURE.independentStudent.id, scoreA: 4, note: "合成课堂练习已完成",
  }] };
  expect((await call(scoreInput)).resource.duplicate).toBe(false);
  expect((await call(scoreInput)).resource.duplicate).toBe(true);
  const scoreFacts = await call({ operation: "list_session_facts", sessionId: session.id, kind: "scores" });
  expect(scoreFacts.resource.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ studentId: TEST_FIXTURE.independentStudent.id, scoreA: 4 }),
  ]));
  const metricHistory = await call({ operation: "get_student_metric_history",
    semesterId: TEST_FIXTURE.semester.id, studentId: TEST_FIXTURE.independentStudent.id });
  expect(Array.isArray(metricHistory.resource.items)).toBe(true);
  const attendanceInput = { operation: "set_attendance", sessionId: session.id,
    updates: [{ studentId: TEST_FIXTURE.independentStudent.id, present: false }] };
  expect((await call(attendanceInput)).resource.duplicate).toBe(false);
  expect((await call(attendanceInput)).resource.duplicate).toBe(true);
  const attendanceFacts = await call({ operation: "list_session_facts", sessionId: session.id, kind: "attendance" });
  expect(attendanceFacts.resource.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ studentId: TEST_FIXTURE.independentStudent.id, present: false }),
  ]));
  const checkpoint = await call({ operation: "create_session", semesterId: TEST_FIXTURE.semester.id,
    classId: TEST_FIXTURE.independentClass.id, date: "2026-08-19",
    requestKey: "test-agent-workflow-checkpoint-20260819", config: { type: "CHECKPOINT" } });
  const checkpointId = checkpoint.resource.id as string;
  const checkpointRoster = await call({ operation: "get_checkpoint_assessments", sessionId: checkpointId });
  expect(checkpointRoster.resource.roster).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: TEST_FIXTURE.independentStudent.id, editable: true }),
  ]));
  const assessmentInput = { operation: "save_checkpoint_assessments", sessionId: checkpointId,
    results: [{ studentId: TEST_FIXTURE.independentStudent.id, assessmentStatus: "RECORDED", rawScore: 83, maxScore: 100 }] };
  expect((await call(assessmentInput)).resource.updated).toBe(1);
  expect((await call(assessmentInput)).resource.duplicate).toBe(true);
  const checkpointDetail = await call({ operation: "get_session", sessionId: checkpointId });
  expect((await call({ operation: "update_session_configuration", sessionId: checkpointId,
    expectedConfigFingerprint: checkpointDetail.resource.configFingerprint,
    config: { displayLabel: "合成检查点" } })).resource.config.displayLabel).toBe("合成检查点");
  const draftQueue = await call({ operation: "list_drafts", status: "pending", semesterId: TEST_FIXTURE.semester.id });
  expect(draftQueue.resource.drafts.some((item: { id: string }) => item.id === TEST_FIXTURE.draft.id)).toBe(true);
  const draft = await call({ operation: "get_draft", draftId: TEST_FIXTURE.draft.id });
  expect(draft.resource.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const staleReview = await request.post(endpoint, { headers, data: {
    operation: "review_draft", draftId: TEST_FIXTURE.draft.id, action: "confirm", expectedFingerprint: "0".repeat(64),
  } });
  expect(staleReview.status()).toBe(409);

  const work = await call({ operation: "list_work", semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.independentClass.id });
  expect(work.resource.sessions.some((item: { id: string; next: string }) => item.id === session.id && item.next === "prepare_intake")).toBe(true);

  const prepared = await call({ operation: "prepare_intake", sessionCode: session.code, source: "existing_facts" });
  expect(prepared.state).toBe("completed");
  const runId = prepared.resource.run.id as string;
  const replayed = await call({ operation: "prepare_intake", sessionCode: session.code, source: "existing_facts", runId });
  expect(replayed.resource.run.id).toBe(runId);
  expect(replayed.resource.duplicate).toBe(true);

  const confirmed = await call({ operation: "confirm_intake", runId, studentIds: [TEST_FIXTURE.independentStudent.id] });
  expect(confirmed.resource.run.scope.studentIds).toEqual([TEST_FIXTURE.independentStudent.id]);
  const duplicateConfirmation = await call({ operation: "confirm_intake", runId, studentIds: [TEST_FIXTURE.independentStudent.id] });
  expect(duplicateConfirmation.resource.duplicate).toBe(true);

  const planInput = {
    operation: "create_plan", runId, requestKey: "test-agent-workflow-plan-20260818",
    type: "event_micro", outputRequirement: "为合成学生写一条可复核的简短反馈，不添加没有证据的具体事件。", generationApproach: "free",
  };
  const [createdPlan, concurrentReplay] = await Promise.all([call(planInput), call(planInput)]);
  const planId = createdPlan.resource.id as string;
  expect(concurrentReplay.resource.id).toBe(planId);
  expect(createdPlan.resource.items.map((item: { studentId: string }) => item.studentId)).toEqual([TEST_FIXTURE.independentStudent.id]);
  expect((await call(planInput)).resource.id).toBe(planId);
  const changedReplay = await request.post(endpoint, { headers, data: { ...planInput, outputRequirement: "另一份合成要求" } });
  expect(changedReplay.status()).toBe(409);
  expect((await changedReplay.json()).error.code).toBe("conflict");

  const revisedDraft = await call({ operation: "update_plan_draft", planId,
    patch: { expectedPlanRevision: createdPlan.resource.planRevision,
      outputRequirement: "合成课后反馈，说明已确认的课堂事实。" } });
  expect(revisedDraft.resource.planRevision).toBeGreaterThan(createdPlan.resource.planRevision);
  const staleDraft = await request.post(endpoint, { headers, data: { operation: "update_plan_draft", planId,
    patch: { expectedPlanRevision: createdPlan.resource.planRevision, outputRequirement: "旧版本改动" } } });
  expect(staleDraft.status()).toBe(409);
  const renamedDraft = await call({ operation: "rename_plan", planId,
    expectedPlanRevision: revisedDraft.resource.planRevision, displayName: "合成反馈计划" });
  expect(renamedDraft.resource.displayName).toBe("合成反馈计划");
  expect((await call({ operation: "rename_plan", planId,
    expectedPlanRevision: revisedDraft.resource.planRevision, displayName: "合成反馈计划" })).resource.duplicate).toBe(true);

  const launched = await call({ operation: "start_generation", planId, expectedPlanRevision: renamedDraft.resource.planRevision, teacherAcknowledgedExternalProcessing: true });
  expect(launched.resource.id).toBe(planId);
  await expect.poll(async () => {
    const result = await call({ operation: "get_plan", planId });
    return result.resource.items[0].status;
  }, { timeout: 30_000 }).toBe("needs_review");
  const progressOnly = await call({ operation: "get_plan", planId });
  expect(progressOnly.resource.items[0]).not.toHaveProperty("finalText");
  const current = await call({ operation: "get_plan", planId, includeText: true });
  expect(current.resource.id).toBe(planId);
  expect(current.resource.items[0].finalText).toBeTruthy();
  const reviewItemId = current.resource.items[0].id as string;
  const reviewItem = await call({ operation: "get_plan_item", itemId: reviewItemId });
  expect(reviewItem.resource).toMatchObject({ id: reviewItemId, planId, status: "needs_review" });
  expect(reviewItem.resource.evidence).toBeTruthy();
  const editInput = { operation: "edit_plan_item", itemId: reviewItemId,
    patch: { expectedItemRevision: reviewItem.resource.itemRevision,
      finalText: `${reviewItem.resource.finalText}\n合成课堂记录已复核。` } };
  const editedItem = await call(editInput);
  expect(editedItem.resource.itemRevision).toBeGreaterThan(reviewItem.resource.itemRevision);
  expect(editedItem.resource.finalText).toContain("合成课堂记录已复核");
  const staleEdit = await request.post(endpoint, { headers, data: editInput });
  expect(staleEdit.status()).toBe(409);
  expect(current.state).toBe("needs_attention");
  expect(current.next).toContain("teacher_review");
  expect((await call({ operation: "start_generation", planId, teacherAcknowledgedExternalProcessing: true })).resource.duplicate).toBe(true);
  expect((await call({ operation: "continue_generation", planId, teacherAcknowledgedExternalProcessing: true })).resource.duplicate).toBe(true);
  const teacherApproval = await request.post(`/api/report/feedback-plans/${planId}`, { data: {
    action: "approve", itemIds: [reviewItemId], expectedHashes: { [reviewItemId]: editedItem.resource.finalTextHash },
  } });
  expect(teacherApproval.ok(), JSON.stringify(await teacherApproval.json())).toBe(true);
  const wcgPackage = await call({ operation: "get_wcg_draft_package", planId, itemIds: [reviewItemId] });
  expect(wcgPackage.resource.contractVersion).toBe("student-track.wecom-draft-package.v1");
  expect(wcgPackage.resource.items).toHaveLength(1);
  expect(wcgPackage.resource.send ?? wcgPackage.resource.messages ?? null).toBeNull();
  const history = await call({ operation: "list_plans", semesterId: TEST_FIXTURE.semester.id, limit: 10 });
  expect(history.resource.plans).toEqual(expect.arrayContaining([expect.objectContaining({ id: planId })]));
  const beforeArchive = await call({ operation: "get_plan", planId });
  const archivedPlan = await call({ operation: "archive_plan", planId,
    expectedUpdatedAt: beforeArchive.resource.updatedAt });
  expect(archivedPlan.resource.archivedAt).toBeTruthy();
  const archivedDetail = await call({ operation: "get_plan", planId, includeText: true });
  expect(archivedDetail.resource.items[0].finalText).toBe(editedItem.resource.finalText);
  expect((await call({ operation: "archive_plan", planId,
    expectedUpdatedAt: beforeArchive.resource.updatedAt })).resource.duplicate).toBe(true);
  expect((await call({ operation: "list_plans", semesterId: TEST_FIXTURE.semester.id, archived: false })).resource.plans)
    .not.toEqual(expect.arrayContaining([expect.objectContaining({ id: planId })]));
  expect((await call({ operation: "list_plans", semesterId: TEST_FIXTURE.semester.id, archived: true })).resource.plans)
    .toEqual(expect.arrayContaining([expect.objectContaining({ id: planId })]));
  expect((await call({ operation: "unarchive_plan", planId,
    expectedUpdatedAt: archivedPlan.resource.updatedAt })).resource.archivedAt).toBeNull();
  const staleArchive = await request.post(endpoint, { headers, data: { operation: "archive_plan", planId,
    expectedUpdatedAt: beforeArchive.resource.updatedAt } });
  expect(staleArchive.status()).toBe(409);
  const sourceForClone = await call({ operation: "get_plan", planId });
  const cloneInput = { operation: "clone_plan_draft", planId,
    requestKey: "test-agent-workflow-plan-clone-20260818",
    expectedPlanRevision: sourceForClone.resource.planRevision, displayName: "合成修正计划" };
  const cloned = await call(cloneInput);
  expect(cloned.resource).toMatchObject({ basedOnPlanId: planId, status: "draft", duplicate: false });
  expect((await call(cloneInput)).resource).toMatchObject({ id: cloned.resource.id, duplicate: true });
  const changedClone = await request.post(endpoint, { headers, data: { ...cloneInput, displayName: "另一份修正计划" } });
  expect(changedClone.status()).toBe(409);
  const cloneDetail = await call({ operation: "get_plan", planId: cloned.resource.id });
  expect(cloneDetail.resource.items.every((item: { finalTextHash: string | null }) => item.finalTextHash === null)).toBe(true);

  const groupInput = { operation: "create_class_group", requestKey: "test-agent-workflow-group-20260818",
    semesterId: agentSemesterId, group: { name: "合成并行班", classIds: [agentClassId, agentClassTwo.resource.id], leadClassId: agentClassId } };
  const agentGroup = await call(groupInput);
  const groupId = agentGroup.resource.id as string;
  expect((await call(groupInput)).resource).toMatchObject({ id: groupId, duplicate: true });
  expect((await call({ operation: "list_class_groups", semesterId: agentSemesterId })).resource.groups)
    .toEqual(expect.arrayContaining([expect.objectContaining({ id: groupId })]));
  const groupDetail = await call({ operation: "get_class_group", groupId });
  const revisedGroup = await call({ operation: "update_class_group", groupId, expectedUpdatedAt: groupDetail.resource.updatedAt,
    group: { name: "合成并行班修订", classIds: [agentClassId, agentClassTwo.resource.id], leadClassId: agentClassTwo.resource.id } });
  expect(revisedGroup.resource.leadClassId).toBe(agentClassTwo.resource.id);
  expect((await call({ operation: "delete_empty_class_group", groupId,
    expectedUpdatedAt: revisedGroup.resource.updatedAt })).resource.deleted).toBe(true);

  const sharedGroup = await call({ operation: "create_class_group", requestKey: "test-agent-workflow-shared-group-20260818",
    semesterId: agentSemesterId, group: { name: "合成共同课组", classIds: [agentClassId, agentClassTwo.resource.id], leadClassId: agentClassId } });
  const sharedMaterial = { version: 1, groupFeedbackRaw: "", assessmentBriefRaw: "", lessonTitle: "合成课程主题",
    classroomContent: [], classroomFocus: [], classroomExplanation: [], homework: [], assessmentFocus: [],
    correctionAdvice: [], otherNotes: [] };
  const sharedLessonInput = { operation: "create_group_lesson", groupId: sharedGroup.resource.id,
    requestKey: "test-agent-workflow-shared-lesson-20260818",
    lesson: { title: "第 1 讲", sequence: 1, material: sharedMaterial } };
  const sharedLesson = await call(sharedLessonInput);
  expect((await call(sharedLessonInput)).resource).toMatchObject({ id: sharedLesson.resource.id, duplicate: true });
  const mistakenLesson = await call({ operation: "create_group_lesson", groupId: sharedGroup.resource.id,
    requestKey: "test-agent-workflow-mistaken-shared-lesson-20260818",
    lesson: { title: "合成误建讲次", sequence: 2, material: sharedMaterial } });
  expect((await call({ operation: "delete_unconfirmed_group_lesson", lessonId: mistakenLesson.resource.id,
    expectedUpdatedAt: mistakenLesson.resource.updatedAt })).resource.deleted).toBe(true);
  const lessonDetail = await call({ operation: "get_group_lesson", lessonId: sharedLesson.resource.id });
  const updatedLesson = await call({ operation: "update_group_lesson", lessonId: sharedLesson.resource.id,
    expectedUpdatedAt: lessonDetail.resource.updatedAt, changes: { title: "合成共同讲次修订" } });
  expect(updatedLesson.resource.title).toBe("合成共同讲次修订");
  expect((await call({ operation: "confirm_group_lesson", lessonId: sharedLesson.resource.id,
    expectedUpdatedAt: updatedLesson.resource.updatedAt })).resource.revision).toBe(1);
  const sharedSession = await call({ operation: "create_session", semesterId: agentSemesterId, classId: agentClassId,
    date: "2026-02-01", requestKey: "test-agent-workflow-group-session-20260201",
    groupProgressIntent: { type: "independent" }, commonMaterialLessonNumber: null });
  const unlinkedSession = await call({ operation: "get_session", sessionId: sharedSession.resource.id });
  const linkedProgress = await call({ operation: "set_session_group_progress", sessionId: sharedSession.resource.id,
    groupLessonId: sharedLesson.resource.id, expectedLinkFingerprint: unlinkedSession.resource.groupLessonLinkFingerprint });
  expect(linkedProgress.resource.progress.status).toBe("linked");
  expect((await call({ operation: "set_group_lesson_link_details", lessonId: sharedLesson.resource.id,
    expectedLinkFingerprint: linkedProgress.resource.linkFingerprint,
    link: { sessionId: sharedSession.resource.id, syncStatus: "partially_synced",
      differenceSummary: "合成进度差异", comparable: false } })).resource.syncStatus).toBe("partially_synced");
  const progressDetail = await call({ operation: "get_session_group_progress", sessionId: sharedSession.resource.id });
  expect((await call({ operation: "set_session_group_progress", sessionId: sharedSession.resource.id,
    groupLessonId: null, expectedLinkFingerprint: progressDetail.resource.linkFingerprint })).resource.progress.status).toBe("independent");

  const unsupported = await request.post(endpoint, { headers, data: { operation: "send", planId } });
  expect(unsupported.status()).toBe(400);
});

test("an agent can recover and review a classroom transcript draft", async ({ request }) => {
  const endpoint = "/api/agent/v1";
  const call = async (data: Record<string, unknown>) => {
    const response = await request.post(endpoint, { headers, data });
    expect(response.ok(), JSON.stringify(await response.json())).toBeTruthy();
    return response.json();
  };
  const semester = await call({ operation: "create_semester", requestKey: "test-agent-transcript-semester",
    name: "合成逐字稿学期", startDate: "2026-01-01", endDate: "2026-12-31" });
  const klass = await call({ operation: "create_class", requestKey: "test-agent-transcript-class",
    semesterId: semester.resource.id, code: "TEST-AGENT-TRANSCRIPT" });
  await call({ operation: "create_student", requestKey: "test-agent-transcript-student",
    semesterId: semester.resource.id, classId: klass.resource.id, studentNumber: "TEST-AGENT-TRANSCRIPT-S1",
    name: "张三", gender: "未知" });
  const session = await call({ operation: "create_session", requestKey: "test-agent-transcript-session",
    semesterId: semester.resource.id, classId: klass.resource.id, date: "2026-06-10" });
  const rawText = "今天讲解关系式法。\n张三回答了物质的量的关系，老师请他补充单位。\n课后完成练习一。";
  const analysis = await call({ operation: "analyze_transcript", sessionId: session.resource.id,
    rawText, teacherAcknowledgedExternalProcessing: true });
  expect(analysis.resource.analysisState).toBe("ready");
  const workspace = await call({ operation: "get_transcript_workspace", sessionId: session.resource.id,
    draftId: analysis.resource.draftId });
  expect(workspace.resource.current).toBeNull();
  const firstDraft = workspace.resource.draft;
  expect(firstDraft.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const edits = { lessonFacts: firstDraft.analysis.lessonFacts.map((fact: Record<string, unknown>) => ({
    ...fact, text: "合成教师核对后的课堂内容",
  })), studentEvents: firstDraft.analysis.studentEvents };
  await call({ operation: "save_transcript_edits", sessionId: session.resource.id,
    draftId: firstDraft.id, edits });
  const stale = await request.post(endpoint, { headers, data: { operation: "review_transcript_draft",
    draftId: firstDraft.id, action: "confirm", expectedFingerprint: firstDraft.fingerprint } });
  expect(stale.status()).toBe(409);
  const revised = await call({ operation: "get_transcript_workspace", sessionId: session.resource.id,
    draftId: firstDraft.id });
  await call({ operation: "review_transcript_draft", draftId: firstDraft.id,
    action: "confirm", expectedFingerprint: revised.resource.draft.fingerprint });
  const confirmed = await call({ operation: "get_transcript_workspace", sessionId: session.resource.id });
  expect(confirmed.resource.current.lessonFacts[0].text).toBe("合成教师核对后的课堂内容");
});
