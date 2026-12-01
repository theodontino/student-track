import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

const headers = {
  Authorization: "Bearer test-agent-token-0123456789abcdef0123456789",
  "X-ST-Agent-Data-Disclosure": "acknowledged",
};

test("an external agent previews and commits one reviewed student roster", async ({ request }) => {
  const endpoint = "/api/agent/v1";
  const call = async (data: Record<string, unknown>) => {
    const response = await request.post(endpoint, { headers, data });
    expect(response.ok(), JSON.stringify(await response.json())).toBeTruthy();
    return response.json();
  };
  const rows = [
    { studentNumber: "TEST-AGENT-ROSTER-E2E-001", name: "合成名单学生甲", gender: "未知",
      classCode: "TEST-AGENT-ROSTER-E2E", className: "合成名单班" },
    { studentNumber: "TEST-AGENT-ROSTER-E2E-002", name: "合成名单学生乙", gender: "女",
      classCode: "TEST-AGENT-ROSTER-E2E", className: "合成名单班" },
  ];

  const preview = await call({ operation: "preview_student_roster_import",
    semesterId: TEST_FIXTURE.semester.id, rows });
  expect(preview.state).toBe("completed");
  expect(preview.resource.summary).toMatchObject({ classesCreated: 1, studentsCreated: 2 });

  const commitInput = {
    operation: "commit_student_roster_import",
    semesterId: TEST_FIXTURE.semester.id,
    rows,
    expectedRowsFingerprint: preview.resource.rowsFingerprint,
    expectedPreviewFingerprint: preview.resource.previewFingerprint,
    teacherConfirmedPreview: true,
  };
  const committed = await call(commitInput);
  expect(committed.resource).toMatchObject({ duplicate: false,
    summary: { studentsCreated: 2, enrollmentsUpdated: 2, classesTouched: 1 } });
  expect((await call(commitInput)).resource.duplicate).toBe(true);

  const classes = await call({ operation: "list_classes", semesterId: TEST_FIXTURE.semester.id });
  const importedClass = classes.resource.classes.find((item: { code: string }) => item.code === "TEST-AGENT-ROSTER-E2E");
  expect(importedClass).toBeTruthy();
  const students = await call({ operation: "list_students", semesterId: TEST_FIXTURE.semester.id,
    classId: importedClass.id, scope: "all" });
  expect(students.resource.students.map((item: { studentId: string }) => item.studentId))
    .toEqual(expect.arrayContaining(["TEST-AGENT-ROSTER-E2E-001", "TEST-AGENT-ROSTER-E2E-002"]));
});
