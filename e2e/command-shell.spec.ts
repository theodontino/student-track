import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("宽屏六区、跨页简表与窄屏导航", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 870 });
  await page.goto("/?semesterId=" + TEST_FIXTURE.semester.id);
  await expect(page.getByRole("heading", { name: "收藏报表" })).toBeVisible();
  await expect(page.locator("[data-outliner-group]")).toHaveCount(5);
  await expect(page.getByText("本地服务正常")).toBeVisible();
  await expect(page.locator(".command-resources button").first()).not.toContainText("—");
  await expect(page.getByRole("heading", { name: "班级独立作答趋势" })).toBeVisible();
  await page.locator(".command-resources button").first().click();
  await expect(page.getByRole("dialog", { name: "教学资源" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "专注", exact: true }).click();
  await expect(page.locator(".command-side")).not.toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "教学概览" }).click();
  await expect(page.locator("main svg[role=img]")).toBeVisible();
  const bounds = await page
    .locator(".command-shell > :is(header,nav,main,.command-side,footer)")
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().toJSON()));
  expect(bounds).toHaveLength(5);
  expect(bounds.every((b) => b.left >= 0 && b.right <= 1440 && b.bottom <= 870)).toBeTruthy();
  await page.screenshot({ path: test.info().outputPath("desktop.png") });
  await page.getByRole("button", { name: "学生", exact: true }).click();
  await page.getByRole("link", { name: "学生仪表", exact: true }).click();
  await expect(page.getByRole("heading", { name: "学生仪表" })).toBeVisible();
  await expect(page.locator("[data-region=outliner]")).toBeVisible();
  await page.getByRole("button", { name: "收起右侧简表" }).click();
  await expect(page.locator("[data-region=outliner]")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开导航" }).click();
  await page.getByRole("link", { name: "收藏报表", exact: true }).click();
  await expect(page.getByRole("heading", { name: "收藏报表" })).toBeVisible();
  await page.getByRole("button", { name: "简表", exact: true }).click();
  await expect(page.locator("[data-region=outliner]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("固定网格呈现趋势、目标与能力覆盖，切换图例不改变数据", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 870 });
  await page.route("**/api/b4/dashboard?*", (route) =>
    route.fulfill({
      json: {
        series: [
          [12, 20, 18, 26, 29, 33, 38, 36],
          [6, 10, 14, 13, 18, 21, 27, 29],
        ].map((scores, line) =>
          scores.map((correct, i) => ({
            id: "test-session-" + line + "-" + i,
            classId: "test-class-" + line,
            name: line ? "合成二班" : "合成一班",
            code: "L" + i,
            date: "2026-09-0" + (i + 1),
            correct,
            submitted: 40,
          })),
        ),
        renewal: [
          { id: "test-cycle", name: "寒假", classId: TEST_FIXTURE.class.id, target: 23, paid: 16, eligible: 27 },
        ],
        tags: ["陌生信息提取", "氧化还原推导", "原因解释", "化学用语表达", "定量计算"].map((tag, i) => ({
          tag,
          count: [86, 75, 68, 58, 42][i],
        })),
        questionCount: 100,
        verified: 72,
        newQuestions: 8,
        marks: 14,
        pending: 3,
        completed: 9,
        feedback: 2,
        annotated: 90,
        teacherAnnotated: 35,
      },
    }),
  );
  await page.goto("/?semesterId=" + TEST_FIXTURE.semester.id);
  await expect(page.getByText("59.3%")).toBeVisible();
  await expect(page.getByText("距离目标还差 7 人")).toBeVisible();
  await expect(page.locator("main polyline")).toHaveCount(2);
  await expect(page.getByText("本地服务正常")).toBeVisible();
  await expect(page.locator(".command-resources button").first()).not.toContainText("—");
  await page.screenshot({ path: test.info().outputPath("board.png") });
  await expect(page.locator("main a[href*=sessionId]").first()).toHaveAttribute(
    "href",
    /classId=test-class-0&sessionId=test-session-0-0/,
  );
  await expect(page.getByRole("link", { name: /陌生信息提取/ })).toHaveAttribute("href", /capability=/);
  await page.getByRole("button", { name: "合成二班" }).click();
  await expect(page.locator("main polyline")).toHaveCount(1);
  await expect(page.getByText("59.3%")).toBeVisible();
});

test("从学期课次链接进入矩阵，重置后解除课次限制", async ({ page }) => {
  const params = new URLSearchParams({
    semesterId: TEST_FIXTURE.semester.id,
    classId: TEST_FIXTURE.class.id,
    sessionId: TEST_FIXTURE.sessions[0].id,
  });
  const request = page.waitForRequest(
    (r) =>
      r.url().includes("/api/questions/matrix?") &&
      new URL(r.url()).searchParams.get("sessionIds") === TEST_FIXTURE.sessions[0].id,
  );
  await page.goto("/questions?" + params);
  await request;
  await expect(page.getByLabel("按课次筛选")).toHaveValue(TEST_FIXTURE.sessions[0].id);
  await page.getByLabel("按班级筛选").selectOption(TEST_FIXTURE.classTwo.id);
  await expect(page.getByLabel("按课次筛选")).toHaveValue("");
});

test("同页切换学生、客户和备课分区时保留班级和学生", async ({ page }) => {
  const params = new URLSearchParams({
    semesterId: TEST_FIXTURE.semester.id,
    classId: TEST_FIXTURE.class.id,
    studentId: TEST_FIXTURE.students[0].id,
    panel: "students",
  });
  await page.goto("/b4-workspace?" + params + "#b5-pop");
  await expect(page.getByTestId("student-six-dimensions")).toBeVisible();
  await expect(page.locator("#b5-renewal")).not.toBeVisible();
  await page.locator(".command-rail").getByRole("button", { name: "客户", exact: true }).click();
  await page.locator(".command-flyout").getByText("续班经营").click();
  await expect(page.locator("#b5-renewal")).toBeVisible();
  await expect(page.getByTestId("student-six-dimensions")).toBeHidden();
  await page.locator(".command-bottom").getByText("智能备课").click();
  await expect(page.locator("#lesson-prep")).toBeVisible();
  await expect(page).toHaveURL(new RegExp("studentId="+TEST_FIXTURE.students[0].id));
  await expect(page.getByLabel("选择班级", { exact: true })).toHaveValue(TEST_FIXTURE.class.id);
});

test("合并后的业务入口保留工作台分区和目标内容", async ({ page }) => {
  await page.goto("/b4-workspace?semesterId=" + TEST_FIXTURE.semester.id + "&panel=students#rc-profile");
  await page.locator(".command-rail").getByRole("button", { name: "学生", exact: true }).click();
  await page.locator(".command-flyout").getByRole("link", { name: "学生档案", exact: true }).click();
  await expect(page).toHaveURL(/\/students(?:[/?]|$)/);
  for (const [group, link, target] of [
    ["班级", "教学政策", "rc-policy"],
    ["客户", "客户关系", "rc-relationship"],
    ["首页", "审批中心", "b5-approvals"],
  ]) {
    await page.locator(".command-rail").getByRole("button", { name: group, exact: true }).click();
    await page.locator(".command-flyout").getByRole("link", { name: link, exact: true }).click();
    await expect(page.locator("#" + target)).toBeVisible();
    if(target==="rc-relationship")await expect(page.locator("#rc-feedback")).toBeVisible();
    if(target==="b5-approvals"){await page.getByRole("link",{name:"运行与授权",exact:true}).click();await expect(page.locator("#rc-operations")).toBeVisible();}
    if (target === "rc-relationship") await expect(page.locator("#" + target)).toHaveAttribute("open", "");
  }
});

test("首页直接收藏班级概览，刷新后仍在原页，支持移除", async ({ page }) => {
  await page.goto("/?semesterId=" + TEST_FIXTURE.semester.id);
  const manage = page.getByRole("button", { name: "管理收藏" });
  await manage.click();
  const dialog = page.getByRole("dialog", { name: "管理收藏" });
  const newPage = dialog.getByLabel("收藏页").locator("option").filter({ hasText: "新建收藏页" });
  await dialog.getByLabel("收藏页").selectOption((await newPage.getAttribute("value"))!);
  await dialog.getByLabel("收藏班级").selectOption(TEST_FIXTURE.class.id);
  await dialog.getByLabel("报表尺寸").selectOption("2×1");
  await dialog.getByRole("button", { name: "添加" }).click();
  const tile = page.locator('article[data-layout-size="2x1"]');
  await expect(tile).toContainText(TEST_FIXTURE.class.name);
  await page.reload();
  await expect(tile).toContainText(TEST_FIXTURE.class.name);
  await manage.click();
  await dialog.getByRole("button", { name: /^移除/ }).click();
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(page.getByRole("heading", { name: "班级独立作答趋势" })).toBeVisible();
});
