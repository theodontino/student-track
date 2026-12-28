import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";

const raw = "今天讲解关系式法。\n张三回答了物质的量的关系，老师请他补充单位。\n课后完成练习一。";

test("transcript TXT to reviewed lesson facts, retained source and revision", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const key = `TEST-TRANSCRIPT-${testInfo.project.name}`;
  const semesterResponse = await request.post("/api/semesters", { data: { name: key, startDate: "2026-01-01", endDate: "2026-12-31" } });
  expect(semesterResponse.ok()).toBe(true);
  const semester = await semesterResponse.json();
  const classResponse = await request.post(`/api/semesters/${semester.id}/classes`, { data: { code: key, name: "合成逐字稿班" } });
  expect(classResponse.ok()).toBe(true);
  const klass = await classResponse.json();
  expect((await request.post("/api/students", { data: { semesterId: semester.id, classId: klass.id, name: "张三", studentId: key, gender: "未知" } })).ok()).toBe(true);
  const sessionResponse = await request.post(`/api/semesters/${semester.id}/session`, { data: { classId: klass.id, date: "2026-06-10", requestKey: `${key}-session` } });
  expect(sessionResponse.ok()).toBe(true);
  const session = await sessionResponse.json();
  await page.goto(`/feedback?${new URLSearchParams({ semesterId: semester.id, classId: klass.id, class: klass.code, sessionCode: session.code, view: "intake" })}`);
  const panel = page.getByTestId("transcript-analysis-panel");
  await panel.getByRole("button", { name: "课堂逐字稿（当前班）", exact: true }).click();
  await panel.getByLabel("选择单个 .txt 文件", { exact: true }).setInputFiles({ name: "合成课堂.txt", mimeType: "text/plain", buffer: Buffer.from(raw) });
  await expect(panel.getByRole("textbox", { name: "粘贴课堂逐字稿", exact: true })).toHaveValue(raw);
  await panel.getByRole("button", { name: "分析逐字稿", exact: true }).click();
  const content = panel.getByRole("group", { name: "候选课堂事实 1", exact: true });
  await expect(content).toBeVisible();
  expect((await (await request.get(`/api/sessions/${session.id}/transcript`, { maxRetries: 1 })).json()).current).toBeNull();
  await content.getByRole("textbox", { name: "内容", exact: true }).fill("教师复核后的关系式法内容");
  await panel.getByRole("button", { name: "保存本稿修改", exact: true }).click();
  await panel.getByRole("button", { name: "确认采用并替换本课逐字稿结果", exact: true }).click();
  await expect.poll(async () => (await (await request.get(`/api/sessions/${session.id}/transcript`, { maxRetries: 1 })).json()).current?.lessonFacts[0]?.text).toBe("教师复核后的关系式法内容");
  const first = await (await request.get(`/api/sessions/${session.id}/transcript`, { maxRetries: 1 })).json();
  expect(first.draft.rawText).toBe(raw);
  expect(first.current.studentEvents).toHaveLength(1);
  await page.reload();
  await panel.getByRole("button", { name: "课堂逐字稿（当前班）", exact: true }).click();
  await expect(panel.getByLabel("逐字稿历史", { exact: true })).toBeVisible();
  await panel.getByText("查看这份草案原文", { exact: true }).click();
  await panel.getByRole("button", { name: "用此原文重新分析", exact: true }).click();
  await panel.getByRole("button", { name: "分析逐字稿", exact: true }).click();
  await expect(content).toBeVisible();
  await content.getByRole("textbox", { name: "内容", exact: true }).fill("第二版实际内容");
  await panel.getByRole("button", { name: "保存本稿修改", exact: true }).click();
  await panel.getByRole("button", { name: "确认采用并替换本课逐字稿结果", exact: true }).click();
  await expect.poll(async () => (await (await request.get(`/api/sessions/${session.id}/transcript`, { maxRetries: 1 })).json()).current?.lessonFacts[0]?.text).toBe("第二版实际内容");
  const history = await (await request.get(`/api/sessions/${session.id}/transcript?draftId=${first.draft.id}`)).json();
  expect(history.drafts).toHaveLength(2);
  expect(history.draft.rawText).toBe(raw);
  expect(history.draft.analysis.lessonFacts[0].text).toBe("教师复核后的关系式法内容");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test("non-lead class can select the shared library and recover a failed library load", async ({ page, request }, testInfo) => {
  const key = `TEST-SHARED-${testInfo.project.name}`;
  const semester = await (await request.post("/api/semesters", { data: { name: key, startDate: "2026-01-01", endDate: "2026-12-31" } })).json();
  const classes = [];
  for (const suffix of ["LEAD", "OTHER"]) {
    const response = await request.post(`/api/semesters/${semester.id}/classes`, { data: { code: `${key}-${suffix}`, name: `合成${suffix}班` } });
    expect(response.ok()).toBe(true);
    const klass = await response.json();
    classes.push(klass);
    expect((await request.post("/api/students", { data: { semesterId: semester.id, classId: klass.id, name: suffix === "LEAD" ? "合成学生甲" : "合成学生乙", studentId: `${key}-${suffix}`, gender: "未知" } })).ok()).toBe(true);
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["合成共享材料"],
    ["课次", "课程主题", "群反馈", "统一测评说明", "全对的私反馈", "有错误的私反馈", "备注"],
    [1, "合成关系式法", "合成群反馈", "合成测评说明", "合成全对模板", "合成有误模板", ""],
  ]), "公共材料");
  expect((await request.post("/api/feedback/script-library", { multipart: { semesterId: semester.id, file: { name: "shared.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(XLSX.write(workbook, { type: "array", bookType: "xlsx" })) } } })).ok()).toBe(true);
  expect((await request.post(`/api/semesters/${semester.id}/class-groups`, { data: { name: "合成平行班", classIds: classes.map((klass) => klass.id), leadClassId: classes[0].id } })).ok()).toBe(true);
  const leadResponse = await request.post(`/api/semesters/${semester.id}/session`, { data: { classId: classes[0].id, date: "2026-06-11", requestKey: `${key}-lead`, groupProgressIntent: { type: "recommended" } } });
  expect(leadResponse.ok()).toBe(true);
  const lead = await leadResponse.json();
  const targetResponse = await request.post(`/api/semesters/${semester.id}/session`, { data: { classId: classes[1].id, date: "2026-06-12", requestKey: `${key}-other`, groupProgressIntent: { type: "lesson", groupLessonId: lead.groupProgress.lesson.id } } });
  expect(targetResponse.ok()).toBe(true);
  const target = await targetResponse.json();
  let failLibrary = true;
  await page.route("**/api/feedback/script-library?*", async (route) => {
    if (route.request().method() === "GET" && failLibrary) await route.fulfill({ status: 503, json: { error: "合成读取失败" } });
    else await route.continue();
  });
  await page.goto(`/feedback?${new URLSearchParams({ semesterId: semester.id, classId: classes[1].id, class: classes[1].code, sessionCode: target.code, view: "intake" })}`);
  await expect(page.getByRole("button", { name: "重试读取学期公共材料" })).toBeVisible();
  await expect(page.getByText("当前学期公共材料库没有可选择的课程材料。", { exact: true })).toHaveCount(0);
  failLibrary = false;
  await page.getByRole("button", { name: "重试读取学期公共材料" }).click();
  const selector = page.getByRole("combobox", { name: "本次课程材料", exact: true });
  await expect(selector.locator('option[value="library:1"]')).toBeEnabled();
  await selector.selectOption("library:1");
  await expect(selector).toHaveValue("library:1");
  await expect(page.getByText(/会将所选学期材料保存为本讲新的共享修订/)).toBeVisible();
  await expect(selector.locator("option").filter({ hasText: "当前材料库中不可用" })).toHaveCount(0);
});
