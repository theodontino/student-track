import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test.describe.serial("v0.20.1 interaction polish", () => {
  test("dashboard exposes separate danger, apricot attention, and blue attendance glow surfaces", async ({ page }) => {
    await page.goto("/dashboard/students");
    await expect(page.locator('[data-glow-tone="danger"]')).toBeVisible();
    await expect(page.locator('.dashboard-student-attention[data-glow-tone="attention"]')).toBeVisible();
    await expect(page.locator('[data-glow-tone="attendance"]')).toBeVisible();
    const attention = page.locator('.dashboard-student-attention[data-glow-tone="attention"]');
    await attention.hover({ position: { x: 20, y: 5 } });
    await expect.poll(() => attention.evaluate((element) => (element as HTMLElement).style.getPropertyValue("--glow-border-strength"))).not.toBe("18%");
  });

  test("student workbench retains the selected dimension across student changes and history", async ({ page }) => {
    const [first, second] = TEST_FIXTURE.students;
    await page.goto(`/students?semesterId=${TEST_FIXTURE.semester.id}`);
    const firstRow = page.getByRole("link", { name: `打开${first.name}的学生档案` });
    const secondRow = page.getByRole("link", { name: `打开${second.name}的学生档案` });
    await firstRow.click();
    await page.getByTestId("student-six-dimensions").getByRole("button", { name: /学习能力/ }).click();
    await expect(page).toHaveURL(/dimension=ability/);
    await secondRow.click();
    await expect(page.getByRole("article", { name: `${second.name}的学生档案` })).toBeVisible();
    await expect(page.getByRole("article", { name: `${first.name}的学生档案` })).toHaveCount(0);
    await expect(page.getByTestId("student-six-dimensions").getByRole("button", { name: /学习能力/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("link", { name: "作答矩阵", exact: true })).toHaveAttribute("href", new RegExp(`studentId=${second.id}`));
    await page.goBack();
    await expect(page.getByRole("article", { name: `${first.name}的学生档案` })).toBeVisible();
    await expect(page.getByTestId("student-six-dimensions").getByRole("button", { name: /学习能力/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("student roster status can be filtered, deactivated, and restored without hiding history", async ({ page }) => {
    await page.goto(`/students?semesterId=${TEST_FIXTURE.semester.id}`);
    const student = TEST_FIXTURE.students[0];
    const studentRow = page.getByRole("link", { name: `打开${student.name}的学生档案` });
    await studentRow.click();
    const detail = page.getByRole("article", { name: `${student.name}的学生档案` });
    await detail.getByLabel("更多学生操作").click();
    await detail.getByRole("button", { name: "设为非活跃" }).click();
    await expect(detail.getByText("非活跃", { exact: true })).toBeVisible();

    await page.getByLabel("学生花名册状态").selectOption("inactive");
    await expect(studentRow).toBeVisible();
    await detail.getByLabel("更多学生操作").click();
    await detail.getByRole("button", { name: "恢复在读" }).click();
    await expect(studentRow).toHaveCount(0);
    await expect(detail.getByText("在读", { exact: true })).toBeVisible();

    await page.getByLabel("学生花名册状态").selectOption("all");
    await expect(studentRow).toBeVisible();
  });

  test("roster picker analyzes immediately and rejects replacements without keeping the old file", async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 820 });
    await page.goto(`/students?semesterId=${TEST_FIXTURE.semester.id}`);
    await page.getByRole("button", { name: "导入花名册" }).click();
    const dialog = page.getByRole("dialog", { name: "导入花名册" });
    const input = dialog.locator("#student-import-file");
    const longName = "合成数据-用于验证窄屏下超长花名册文件名仍可完整换行显示-2026秋季.csv";
    await input.setInputFiles({
      name: longName,
      mimeType: "text/csv",
      buffer: Buffer.from("姓名,班级,学号,性别\n合成导入学生,E2E-SYNTHETIC,TEST-E2E-IMPORT,未知\n"),
    });
    await expect(dialog.getByText(longName, { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText("选择本学期要导入的班级")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "预览导入" })).toBeEnabled();

    await input.setInputFiles({ name: "invalid.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic") });
    await expect(dialog.getByText("仅支持 .xlsx 或 .csv 花名册文件。")).toBeVisible();
    await expect(dialog.getByText(longName, { exact: true })).toHaveCount(0);
    await expect(dialog.getByText("选择本学期要导入的班级")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "预览导入" })).toBeDisabled();

    await dialog.locator(".student-import-file-picker").evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["姓名,班级,学号\n甲,A,TEST-A"], "first.csv", { type: "text/csv" }));
      transfer.items.add(new File(["姓名,班级,学号\n乙,B,TEST-B"], "second.csv", { type: "text/csv" }));
      element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect(dialog.getByText(/一次只能选择一个花名册文件/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "预览导入" })).toBeDisabled();
  });

  test("student transfer is available from the profile and refreshes the roster grouping", async ({ page }) => {
    const created = await page.request.post(`/api/semesters/${TEST_FIXTURE.semester.id}/classes`, {
      data: { code: "E2E-TRANSFER-TARGET", name: "E2E转入班" },
    });
    expect(created.ok()).toBeTruthy();
    const targetClass = await created.json() as { id: string; name: string };
    const studentId = TEST_FIXTURE.students[0].id;
    let classListRequests = 0;
    let releaseFirstClassListRequest = () => {};
    const firstClassListRequestRelease = new Promise<void>((resolve) => {
      releaseFirstClassListRequest = resolve;
    });
    try {
      await page.route(`**/api/semesters/${TEST_FIXTURE.semester.id}/classes`, async (route) => {
        classListRequests += 1;
        if (classListRequests > 1) {
          await route.continue();
          return;
        }
        await firstClassListRequestRelease;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "班级列表暂时不可用", code: "internal_error", retryable: true, diagnosticId: "e2e-class-list" }),
        });
      });
      await page.goto(`/students?semesterId=${TEST_FIXTURE.semester.id}`);
      await page.getByRole("link", { name: `打开${TEST_FIXTURE.students[0].name}的学生档案` }).click();
      const detail = page.getByRole("article", { name: `${TEST_FIXTURE.students[0].name}的学生档案` });
      await detail.getByLabel("更多学生操作").click();
      await detail.getByRole("button", { name: "转班" }).click();
      const dialog = page.getByRole("dialog", { name: `转班：${TEST_FIXTURE.students[0].name}` });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("正在加载当前学期的班级列表")).toBeVisible();
      releaseFirstClassListRequest();
      await expect(dialog.getByText("班级列表加载失败：班级列表暂时不可用")).toBeVisible();
      await expect(dialog.getByText("诊断编号：e2e-class-list")).toBeVisible();
      await dialog.getByRole("button", { name: "重试" }).click();
      await expect(dialog.getByLabel("目标班级")).toBeEnabled();
      await dialog.getByRole("button", { name: "取消" }).click();
      await expect(dialog).toHaveCount(0);

      await detail.getByRole("button", { name: "转班" }).click();
      const reopened = page.getByRole("dialog", { name: `转班：${TEST_FIXTURE.students[0].name}` });
      await reopened.getByLabel("目标班级").selectOption(targetClass.id);
      await page.route(`**/api/students/${studentId}/enrollment`, (route) => route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({ error: "学生班级归属已变化，请刷新后重试" }),
      }));
      const studentListPattern = /\/api\/students\?.*/;
      await page.route(studentListPattern, (route) => route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "名单暂时不可用", code: "internal_error", retryable: true, diagnosticId: "e2e-student-list" }),
      }));
      await reopened.getByRole("button", { name: "确认转班" }).click();
      await expect(reopened.getByText(/名单刷新失败，弹窗已保留/)).toBeVisible();
      await expect(reopened.getByLabel("目标班级")).toHaveValue("");
      await expect(reopened.getByRole("button", { name: "确认转班" })).toBeDisabled();
      await page.unroute(studentListPattern);

      await reopened.getByLabel("目标班级").selectOption(targetClass.id);
      await reopened.getByRole("button", { name: "确认转班" }).click();
      await expect(reopened.getByText(/学生班级归属已变化.*名单已刷新/)).toBeVisible();
      await expect(reopened.getByLabel("目标班级")).toHaveValue("");
      await expect(reopened.getByRole("button", { name: "确认转班" })).toBeDisabled();
      await page.unroute(`**/api/students/${studentId}/enrollment`);

      await reopened.getByLabel("目标班级").selectOption(targetClass.id);
      await reopened.getByRole("button", { name: "确认转班" }).click();
      await expect(reopened).toHaveCount(0);
      await expect(page.getByRole("button", { name: new RegExp(targetClass.name) })).toBeVisible();
    } finally {
      releaseFirstClassListRequest();
      await page.unroute(/\/api\/students\?.*/);
      await page.unroute(`**/api/semesters/${TEST_FIXTURE.semester.id}/classes`);
      await page.unroute(`**/api/students/${studentId}/enrollment`);
      const restored = await page.request.patch(`/api/students/${studentId}/enrollment`, {
        data: { semesterId: TEST_FIXTURE.semester.id, classId: TEST_FIXTURE.class.id },
      });
      expect(restored.ok()).toBeTruthy();
      const deleted = await page.request.delete(`/api/classes/${targetClass.id}`);
      expect(deleted.ok()).toBeTruthy();
    }
  });

  test("feedback is the single entry workbench and links to the dedicated WeCom workspace", async ({ context, page }) => {
    await page.goto("/entry?step=input");
    await expect(page).toHaveURL(/\/feedback\/tools\?tool=manual-facts/);
    await expect(page.getByRole("heading", { name: "高级工具" })).toBeVisible();
    await page.goto("/feedback/advanced?step=prepare");
    await expect(page).toHaveURL(/\/feedback\/tools\?tool=active-plans/);
    await expect(page.getByRole("heading", { name: "高级工具" })).toBeVisible();

    const reviewPage = await context.newPage();
    await reviewPage.goto("/review");
    await expect(reviewPage).toHaveURL(/\/review$/);
    await expect(reviewPage.getByRole("heading", { name: "复核中心" })).toBeVisible();
    await reviewPage.close();
  });

  test("local tool checks use compact expandable cards", async ({ page }) => {
    await page.route("**/api/system/local-tools", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        checkedAt: "2026-07-16T00:00:00.000Z",
        tools: [{ id: "apple-speech", name: "音频转写 / Apple Speech", status: "available", summary: "静态检查通过", checks: [{ id: "entry", label: "项目转写入口", status: "available", detail: "入口可执行", path: "/tmp/apple-speech/diarize.sh" }] }],
      }),
    }));
    await page.goto("/system/integrations");
    await expect(page.getByRole("heading", { name: "本地工具状态" })).toBeVisible();
    await expect(page.getByText("/tmp/apple-speech/diarize.sh")).toHaveCount(0);
    await page.getByRole("button", { name: "查看 1 项检查详情" }).click();
    await expect(page.getByText("/tmp/apple-speech/diarize.sh")).toBeVisible();
    await expect(page.locator("#wecom-access")).toBeVisible();
    await expect(page.getByRole("heading", { name: "企微家校工作区" })).toBeVisible();
    await expect(page.getByText("WeComCatch 手动同步")).toHaveCount(0);
  });

  test("AI generation history exposes controlled long-term generation and undo", async ({ page }) => {
    const actions: Array<Record<string, unknown>> = [];
    await page.route("**/api/teaching-memory*", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: {
          memories: [],
          history: [],
          drafts: [],
          classes: [{ id: TEST_FIXTURE.class.id, code: TEST_FIXTURE.class.code, name: TEST_FIXTURE.class.name }],
          undoableRuns: [{
            id: "test-compaction-run",
            classId: TEST_FIXTURE.class.id,
            className: TEST_FIXTURE.class.name,
            affectedCount: 2,
            completedAt: "2026-07-29T08:00:00.000Z",
            undoUntil: "2099-08-05T08:00:00.000Z",
          }],
        } });
        return;
      }
      actions.push(route.request().postDataJSON() as Record<string, unknown>);
      const action = actions.at(-1)?.action;
      await route.fulfill({ json: action === "long-term-drafts"
        ? { drafts: 0, skipped: true, reason: "no_reliable_semester_summary", runId: null, skippedScopes: 1 }
        : { success: true } });
    });

    await page.goto("/system/maintenance");
    await expect(page.getByRole("heading", { name: "长期背景草案" })).toBeVisible();
    await expect(page.getByText("确认后的内容仅在教师工作区展示，不进入家长反馈 prompt、预览或导出。")).toBeVisible();
    await expect(page.getByRole("button", { name: "撤销压缩" })).toBeVisible();
    await page.getByRole("button", { name: "生成到期长期背景草案" }).click();
    await expect(page.getByText("到期记录没有可用的受控学期摘要，已安全跳过且未调用模型。")).toBeVisible();
    expect(actions[0]).toEqual({ action: "long-term-drafts", classId: TEST_FIXTURE.class.id });

    await page.getByRole("button", { name: "撤销压缩" }).click();
    const dialog = page.getByRole("dialog", { name: "撤销学期快照压缩" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "撤销并恢复" }).click();
    await expect(page.getByText("学期快照压缩已撤销，窗口内的完整生成记录已恢复。")).toBeVisible();
    expect(actions[1]).toEqual({ action: "undo", runId: "test-compaction-run" });
  });

  test("third-party notice gates the handoff workspace and navigation entry", async ({ page }) => {
    await page.goto("/wecom");
    await expect(page.getByText("该工作区尚未在本机启用")).toBeVisible();
    await page.locator(".command-rail").getByRole("button",{name:"客户",exact:true}).click();
    await expect(page.getByRole("link", { name: "企微家校", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByText("WeComCatch 手动同步")).toHaveCount(0);

    await page.getByRole("button", { name: "阅读第三方工具使用须知" }).click();
    const dialog = page.getByRole("dialog", { name: "第三方工具使用须知" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Student Track 只保存 handoff 台账、用于教师复核的草案、经确认的沟通摘要和最小诊断元数据；聊天原文仍由外部工具管理。")).toBeVisible();
    await expect(dialog.getByText("自动提取结果可能出错。系统先校验证据并唯一匹配学生，再生成待复核草案；教师选择实际课次并确认后，才会写入正式沟通。")).toBeVisible();
    const accept = dialog.getByRole("button", { name: "确认并启用入口" });
    await expect(accept).toBeDisabled();
    await dialog.getByRole("checkbox").check();
    await accept.click();

    await expect(page).toHaveURL(/\/wecom$/);
    await page.locator(".command-rail").getByRole("button",{name:"客户",exact:true}).click();
    await expect(page.getByRole("link", { name: "企微家校", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tab", { name: "接收与诊断" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "教师复核与入库" })).toBeVisible();
    await page.reload();
    await page.locator(".command-rail").getByRole("button",{name:"客户",exact:true}).click();
    await expect(page.getByRole("link", { name: "企微家校", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  });
});
