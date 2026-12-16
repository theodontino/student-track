import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("Beta 4 只读工作台渲染真实指标、本地筛选排序、POP 六维未知与窄屏兼容", async ({ page, request }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const emptyClassResponse = await request.post(`/api/semesters/${TEST_FIXTURE.semester.id}/classes`, { data: { code: "B4-EMPTY-" + test.info().project.name, name: "合成空班" } });
  expect(emptyClassResponse.ok()).toBe(true);
  const emptyClass = await emptyClassResponse.json();

  await page.goto(
    `/b4-workspace?semesterId=${TEST_FIXTURE.semester.id}&classId=${TEST_FIXTURE.class.id}&studentId=${TEST_FIXTURE.students[0].id}`,
  );

  await expect(page.getByRole("heading", { name: "班级与课堂" })).toBeVisible();
  await expect(page.locator('[data-region="top-resource-alert-bar"]')).toBeVisible();
  await expect(page.locator('[data-region="outliner"]')).toBeVisible();
  await expect(page.locator('[data-region="bottom-quick-bar"]')).toBeVisible();
  await expect(page.locator('[data-grid-fixed="2x2"]')).toBeVisible();
  await expect(page.getByText("实时核心教学指标总览")).toBeVisible();
  await expect(page.getByRole("cell", { name: "在读人数" })).toBeVisible();

  await page.getByRole("button", { name: "指标", exact: true }).click();
  const searchInput = page.getByLabel("筛选指标口径与缺失规则");
  await searchInput.fill("课堂观察");
  await expect(page.getByRole("cell", { name: "课堂观察覆盖率" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "在读人数" })).toHaveCount(0);
  await searchInput.fill("");

  await page.goto("/teaching?view=prep&semesterId="+TEST_FIXTURE.semester.id+"&classId="+TEST_FIXTURE.class.id);
  await page.getByRole("button", { name: "预览备课方案（只读）" }).click();
  await expect(page.locator('[data-testid="b4-lesson-prep-result"]')).toBeVisible();
  await expect(page.locator('[data-testid="b4-lesson-prep-result"]')).toContainText("巡堂 20 分钟");

  await page.getByRole("button", { name: "收起右侧简表" }).click();
  await expect(page.locator('[data-region="outliner"]')).toHaveCount(0);
  await page.getByRole("button", { name: "展开右侧简表" }).click();
  await expect(page.locator('[data-region="outliner"]')).toBeVisible();

  await page.goto("/classes?view=research&semesterId="+TEST_FIXTURE.semester.id+"&classId="+TEST_FIXTURE.class.id+"&studentId="+TEST_FIXTURE.students[0].id);
  await page.getByRole("tab", { name: "学生 POP" }).click();
  await expect(page.getByText(`${TEST_FIXTURE.students[0].name} · POP 概览`)).toBeVisible();
  await expect(page.locator('[data-testid="pop-six-dimensions"]')).toBeVisible();
  await expect(page.locator('[data-resource-kind="element_points"]')).toBeVisible();
  await expect(page.locator('[data-resource-kind="credit"]')).toContainText("未知");

  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  expect(overflow).toBe(false);
  await page.getByLabel("选择班级").selectOption(emptyClass.id);
  await expect(page.getByText("当前班级暂无可选学生。")).toBeVisible();
  await expect(page.locator('[data-testid="pop-six-dimensions"]')).toHaveCount(0);
  await expect(page.getByText("实时核心教学指标总览")).toBeVisible();
  await page.getByLabel("选择班级").selectOption(TEST_FIXTURE.class.id);
  await page.getByRole("tab", { name:"学生 POP" }).click();
  await expect(page.locator('[data-testid="pop-six-dimensions"]')).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
