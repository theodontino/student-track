import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

let testSemesterId = "";
test.afterEach(async ({ request }) => {
  if (testSemesterId) {
    expect((await request.delete(`/api/semesters/${testSemesterId}`)).ok()).toBe(true);
    testSemesterId = "";
  }
});

function workbook(rows: Array<Array<string | number>>) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["合成分批材料"],
    ["课次", "课程主题", "群反馈", "全对的私反馈", "有错误的私反馈"],
    ...rows,
  ]), "学期材料");
  return { name: "synthetic-materials.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer };
}

test("append material in place, resolve duplicates, and persist a per-session opt-out", async ({ page, request }) => {
  const termResponse = await request.post("/api/semesters", { data: { name: "合成材料追加学期", startDate: "2026-01-01", endDate: "2026-12-31" } });
  expect(termResponse.ok()).toBe(true);
  const term = await termResponse.json();
  testSemesterId = term.id;
  const classResponse = await request.post(`/api/semesters/${term.id}/classes`, { data: { code: "TEST-APPEND-MATERIAL", name: "合成分批材料班" } });
  expect(classResponse.ok()).toBe(true);
  const klass = await classResponse.json();
  const studentResponse = await request.post("/api/students", { data: { semesterId: term.id, classId: klass.id, studentId: "TEST-APPEND-MATERIAL-001", name: "合成材料学生", gender: "未知" } });
  expect(studentResponse.ok()).toBe(true);
  await page.goto(`/semesters/${term.id}`);
  const materials = page.locator(".semester-material-import");
  await materials.locator('input[type="file"]').setInputFiles(workbook([[1, "合成原主题", "合成原材料", "合成认可", "合成订正"]]));
  await expect(materials.getByText("学期公共材料已导入。", { exact: true })).toBeVisible();
  await materials.locator('input[type="file"]').setInputFiles(workbook([[1, "合成新主题", "合成新材料", "合成认可", "合成订正"], [2, "合成追加主题", "合成追加材料", "", ""]]));
  const preview = page.getByRole("dialog", { name: "预览追加学期公共材料", exact: true });
  await expect(preview.getByRole("button", { name: "按选择追加" })).toBeDisabled();
  let library = await (await request.get(`/api/feedback/script-library?semesterId=${term.id}`)).json();
  expect(library.library.entries).toHaveLength(1); // Preview never writes.
  await preview.getByLabel("保留现有材料", { exact: true }).check();
  await preview.getByRole("button", { name: "按选择追加" }).click();
  await expect(preview).not.toBeVisible();
  library = await (await request.get(`/api/feedback/script-library?semesterId=${term.id}`)).json();
  expect(library.library.entries.map((entry: { topic: string }) => entry.topic)).toEqual(["合成原主题", "合成追加主题"]);
  // A later upload can replace one lesson without removing the other batch.
  await materials.locator('input[type="file"]').setInputFiles(workbook([[1, "合成替换主题", "合成替换材料", "", ""]]));
  await preview.getByLabel("用新文件替换", { exact: true }).check();
  await preview.getByRole("button", { name: "按选择追加" }).click();
  await expect(preview).not.toBeVisible();
  library = await (await request.get(`/api/feedback/script-library?semesterId=${term.id}`)).json();
  expect(library.library.entries.map((entry: { topic: string }) => entry.topic)).toEqual(["合成替换主题", "合成追加主题"]);

  const sessionResponse = await request.post(`/api/semesters/${term.id}/session`, { data: { classId: klass.id, date: "2026-06-10", requestKey: "test-append-material-session" } });
  expect(sessionResponse.ok()).toBe(true);
  const session = await sessionResponse.json();
  await page.reload();
  const row = page.getByRole("row").filter({ hasText: session.code });
  await row.getByRole("button", { name: "本课材料", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "本课材料", exact: true });
  await dialog.getByLabel("本课材料选择", { exact: true }).selectOption("library:1");
  await dialog.getByRole("button", { name: "保存本课材料选择" }).click();
  await expect(dialog).not.toBeVisible();
  await row.getByRole("button", { name: "本课材料", exact: true }).click();
  await expect(dialog).toContainText("合成替换主题");
  await dialog.getByLabel("本课材料选择", { exact: true }).selectOption("none");
  await dialog.getByRole("button", { name: "保存本课材料选择" }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await row.getByRole("button", { name: "本课材料", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "本课材料", exact: true });
  await expect(dialog).toContainText("当前：明确不使用材料");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  const contextResponse = await request.get(`/api/report/feedback-context?semesterId=${term.id}&sessionCode=${session.code}`);
  expect(contextResponse.ok()).toBe(true);
  const context = await contextResponse.json();
  expect(context.sessionCommonMaterialSelection).toBe("explicit_none");
  expect(context.sessionCommonMaterial).toBeNull();
  const persisted = await (await request.get(`/api/feedback/script-library?semesterId=${term.id}`)).json();
  expect(persisted.library.entries).toHaveLength(2);

  await page.goto(`/feedback?semesterId=${term.id}&classId=${klass.id}&class=${encodeURIComponent(klass.name)}&sessionCode=${session.code}`);
  await page.getByText("在当前工作台管理学期公共材料", { exact: true }).click();
  await expect(page.locator(".semester-material-import").getByRole("button", { name: "选择文件并追加" })).toBeVisible();
});

test("a group plan keeps another class's saved material opt-out", async ({ page, request }) => {
  const materialUrl = `/api/sessions/${TEST_FIXTURE.sessions[1].id}/common-material`;
  let planId = "";
  expect((await request.put(materialUrl, { data: { lessonNumber: null } })).ok()).toBe(true);
  try {
    // Open the sibling that still inherits shared material: its default must not
    // silently override the first class's explicit per-session choice.
    await page.goto(`/feedback?semesterId=${TEST_FIXTURE.semester.id}&classId=${TEST_FIXTURE.classTwo.id}&class=${encodeURIComponent(TEST_FIXTURE.classTwo.name)}&sessionCode=${TEST_FIXTURE.groupSession.code}`);
    await expect(page.getByRole("combobox", { name: "本次课程材料", exact: true })).toHaveValue("current");
    await page.getByRole("button", { name: "处理同讲次多个班", exact: true }).click();
    const group = page.getByText("共同课多班计划", { exact: true }).locator("xpath=ancestor::section[1]");
    const optedOut = group.locator("article").filter({ hasText: TEST_FIXTURE.class.name });
    await expect(optedOut).toContainText("本课已设为不使用公共材料，多班计划也不套用。");
    await expect(optedOut.getByRole("link", { name: "可在“本课材料”恢复" })).toHaveAttribute("href", `/semesters/${TEST_FIXTURE.semester.id}`);
    await expect(group.locator("article").filter({ hasText: TEST_FIXTURE.classTwo.name })).not.toContainText("不使用公共材料");
    await optedOut.getByRole("button", { name: "设为当前班", exact: true }).click();
    await expect(optedOut).toContainText("不使用公共材料");
    await page.getByRole("button", { name: "没有新材料，核对各班当前记录", exact: true }).click();
    await page.getByRole("button", { name: "确认事实并建立计划", exact: true }).click();
    await expect(page).toHaveURL(/planId=/);
    planId = new URL(page.url()).searchParams.get("planId")!;
    const response = await request.get(`/api/report/feedback-plans/${planId}`);
    expect(response.ok()).toBe(true);
    const { plan } = await response.json();
    const items = plan.items as Array<{ classId: string; context: { lessonMaterial: { groupFeedbackRaw: string } } }>;
    const firstClass = items.filter((item) => item.classId === TEST_FIXTURE.class.id);
    const siblingClass = items.filter((item) => item.classId === TEST_FIXTURE.classTwo.id);
    expect(firstClass.length).toBeGreaterThan(0);
    expect(siblingClass.length).toBeGreaterThan(0);
    expect(firstClass.every((item) => item.context.lessonMaterial.groupFeedbackRaw === "")).toBe(true);
    expect(siblingClass.every((item) => item.context.lessonMaterial.groupFeedbackRaw.includes("氧化还原反应"))).toBe(true);
  } finally {
    expect((await request.put(materialUrl, { data: { selection: "inherit" } })).ok()).toBe(true);
    if (planId) expect((await request.delete(`/api/report/feedback-plans/${planId}`)).ok()).toBe(true);
  }
});
