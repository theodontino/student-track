import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test.describe.serial("v0.17.1 student semester summaries", () => {
  test("list and detail share the selected semester and separate current dimensions from semester facts", async ({ page }) => {
    const historicalResponse = await page.request.post("/api/semesters", {
      data: { name: "E2E空白往期", startDate: "2025-01-01", endDate: "2025-06-30" },
    });
    expect(historicalResponse.ok()).toBe(true);
    const historicalSemester = await historicalResponse.json() as { id: string };

    await page.goto(`/students?semesterId=${TEST_FIXTURE.semester.id}`);
    await expect(page.getByRole("heading", { name: "学生档案" })).toBeVisible();
    await expect(page.getByLabel("查看学期")).toHaveValue(TEST_FIXTURE.semester.id);
    await page.getByLabel("学生排序方式").selectOption("initiative-desc");
    const rosterScore = page.getByTestId(`student-profile-${TEST_FIXTURE.students[1].id}`);
    await expect(rosterScore).toContainText("未知");
    const studentRow = page.getByRole("link", { name: `打开${TEST_FIXTURE.students[0].name}的学生档案` });
    await studentRow.click();
    await expect(page).toHaveURL(new RegExp(`/students/${TEST_FIXTURE.students[0].id}\\?semesterId=${TEST_FIXTURE.semester.id}`));
    const dimensions = page.getByTestId("student-six-dimensions");
    await expect(dimensions).toContainText("评分规则未启用");
    for (const label of ["主动性", "学习能力", "依从性", "外部表现", "内部表现", "客户关系"]) {
      await expect(dimensions.getByRole("button", { name: new RegExp(label) })).toBeVisible();
    }
    await expect(dimensions.getByText("未知", { exact: true })).toHaveCount(6);
    await expect(page.getByText("本学期综合分")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "作答矩阵", exact: true })).toHaveAttribute("href", new RegExp("studentId=" + TEST_FIXTURE.students[0].id));
    await expect(page.getByText("氧化还原反应测验完成稳定", { exact: true })).toBeVisible();

    await page.getByLabel("查看学期").selectOption(historicalSemester.id);
    await expect(page).toHaveURL(new RegExp(`semesterId=${historicalSemester.id}`));
    await expect(page.getByText("本学期没有该学生的在册记录。")).toBeVisible();
    await expect(page.getByRole("link", { name: "作答矩阵", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "学习与作答" }).click();
    await expect(page.getByText("本学期暂无课次评价", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "记录与干预" }).click();
    await expect(page.getByText("暂无事件", { exact: true })).toBeVisible();
    await expect(page.getByText("还没有添加学生", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("查看学期")).toHaveValue(historicalSemester.id);
    await page.goBack();
    await expect(page.getByLabel("查看学期")).toHaveValue(TEST_FIXTURE.semester.id);
  });
});
