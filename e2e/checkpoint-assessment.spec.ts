import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("teacher creates an exam checkpoint, records raw marks, revises and exports", async ({ page, request }) => {
  // Creation, editing, export, transfer and historical read-back share one database.
  test.setTimeout(90_000);
  const semesterId = TEST_FIXTURE.semester.id;
  const classResponse = await request.post(`/api/semesters/${semesterId}/classes`, { data: { code: "TEST-CHECKPOINT-EXAM", name: "合成考试班" } });
  expect(classResponse.ok()).toBe(true);
  const klass = await classResponse.json();
  const students: Array<{ id: string; name: string }> = [];
  for (const [index, name] of ["张三", "李四", "王五"].entries()) {
    const student = await request.post("/api/students", { data: { semesterId, classId: klass.id, studentId: `TEST-EXAM-${index}`, name, gender: "未知" } });
    expect(student.ok()).toBe(true);
    students.push(await student.json());
  }
  await page.goto(`/semesters/${semesterId}`);
  await page.getByRole("button", { name: "新建检查点", exact: true }).click();
  const creation = page.getByRole("dialog", { name: "新建教学检查点" });
  await creation.getByRole("combobox", { name: "班级", exact: true }).selectOption(klass.id);
  await creation.getByLabel("记录日期").fill("2026-06-30");
  await creation.getByLabel("新节点显示名称").fill("合成9月月考");
  await creation.getByRole("button", { name: "创建检查点", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "检查点原始成绩", exact: true });
  await expect(editor.getByText("合成9月月考", { exact: true })).toBeVisible();
  await editor.getByLabel("批量预填满分", { exact: true }).fill("120");
  await editor.getByRole("button", { name: "仅填空白满分" }).click();
  await expect(editor.getByRole("button", { name: "保存成绩（0）" })).toBeDisabled();
  await editor.getByLabel("张三原始得分", { exact: true }).fill("83");
  await editor.getByLabel("李四原始得分", { exact: true }).fill("0");
  await editor.getByLabel("李四满分", { exact: true }).fill("100");
  await editor.getByLabel("王五测评状态", { exact: true }).selectOption("ABSENT");
  const save = page.waitForResponse((response) => response.url().includes("/assessments") && response.request().method() === "POST");
  await editor.getByRole("button", { name: "保存成绩（3）" }).click();
  expect((await save).ok()).toBe(true);
  await expect(editor.getByText("已保存 3 名学生的成绩", { exact: false })).toBeVisible();
  const sessions = await (await request.get(`/api/sessions?semesterId=${semesterId}&classId=${klass.id}`)).json();
  const checkpoint = sessions.find((session: { type: string }) => session.type === "CHECKPOINT");
  expect(checkpoint.lessonNumber).toBeNull();
  const endpoint = `/api/sessions/${checkpoint.id}/assessments`;
  let saved = await (await request.get(endpoint)).json();
  expect(saved.roster.find((row: { id: string }) => row.id === students[0].id)).toMatchObject({ rawScore: 83, maxScore: 120, scoreA: 3.5, assessmentStatus: "RECORDED" });
  expect(saved.roster.find((row: { id: string }) => row.id === students[1].id)).toMatchObject({ rawScore: 0, maxScore: 100, scoreA: 0 });
  expect(saved.roster.find((row: { id: string }) => row.id === students[2].id)).toMatchObject({ rawScore: null, scoreA: null, assessmentStatus: "ABSENT" });
  await expect(editor.getByLabel("张三原始得分", { exact: true })).toHaveValue("83");
  await editor.getByLabel("张三原始得分", { exact: true }).fill("96");
  await editor.getByRole("button", { name: "保存成绩（1）" }).click();
  await expect(editor.getByText("已保存 1 名学生的成绩", { exact: false })).toBeVisible();
  saved = await (await request.get(endpoint)).json();
  expect(saved.roster.find((row: { id: string }) => row.id === students[0].id)).toMatchObject({ rawScore: 96, maxScore: 120, scoreA: 4, history: [expect.objectContaining({ rawScore: 83, scoreA: 3.5 })] });
  const download = page.waitForEvent("download");
  await editor.getByRole("button", { name: "导出成绩", exact: true }).click();
  expect(await (await download).failure()).toBeNull();
  await editor.getByRole("button", { name: "关闭", exact: true }).last().click();
  const sessionRow = page.getByRole("row").filter({ hasText: checkpoint.code });
  await expect(sessionRow.getByRole("button", { name: "发送到 STEP" })).toHaveCount(0);
  await sessionRow.getByRole("button", { name: "显示与指标" }).click();
  await page.getByLabel("A 本次含义").fill("校内月考");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();

  await page.goto(`/students/${students[0].id}?semesterId=${semesterId}`);
  const resultRow = page.getByRole("row").filter({ hasText: "合成9月月考" });
  await expect(resultRow).toContainText("96 / 120");
  await expect(resultRow).toContainText("校内月考");
  await resultRow.getByRole("button", { name: "查看成绩历史" }).click();
  await expect(page.getByRole("dialog")).toContainText("83 / 120");

  // Both raw-score records and older A-only records remain visible, but a
  // transfer must not make the old checkpoint editable through quick-score.
  const legacyResponse = await request.post("/api/students", { data: { semesterId, classId: klass.id, studentId: "TEST-EXAM-LEGACY", name: "合成旧评价学生", gender: "未知" } });
  expect(legacyResponse.ok()).toBe(true);
  const legacyStudent = await legacyResponse.json();
  expect((await request.post("/api/quick-score", { data: { sessionCode: checkpoint.code, scores: [{ studentId: legacyStudent.id, scoreA: 3 }] } })).ok()).toBe(true);
  const targetResponse = await request.post(`/api/semesters/${semesterId}/classes`, { data: { code: "TEST-CHECKPOINT-TRANSFER", name: "合成考试转入班" } });
  expect(targetResponse.ok()).toBe(true);
  const target = await targetResponse.json();
  for (const studentId of [students[0].id, legacyStudent.id]) {
    expect((await request.patch(`/api/students/${studentId}/enrollment`, { data: { semesterId, classId: target.id } })).ok()).toBe(true);
  }
  const query = new URLSearchParams({ semesterId, classId: klass.id, class: klass.name, sessionCode: checkpoint.code });
  await page.goto(`/quick-score?${query}`);
  await expect(page.getByLabel("课次", { exact: true })).toHaveValue(checkpoint.code);
  for (const name of [students[0].name, legacyStudent.name]) {
    const card = page.locator(".quick-score-card").filter({ hasText: name });
    await expect(card).toContainText("历史记录 · 只读");
    await expect(card.locator("button:enabled, textarea:enabled")).toHaveCount(0);
  }
  await page.getByRole("button", { name: "录入原始成绩", exact: true }).click();
  await expect(editor.getByLabel("张三原始得分", { exact: true })).toHaveValue("96");
  await expect(editor.getByLabel("张三原始得分", { exact: true })).toBeDisabled();
  const historicalRow = editor.getByRole("row").filter({ hasText: "TEST-EXAM-0" });
  await expect(historicalRow).toContainText("历史记录 · 只读");
});
