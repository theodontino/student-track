import { expect, test } from "@playwright/test";
import { COURSE_CYCLE_FIXTURE } from "../scripts/course-cycle-test-fixture-data";

const fixture = COURSE_CYCLE_FIXTURE;
const lesson = fixture.lessons[4];
const session = lesson.sessions[0];

test.describe("STEP nearby direct bridge", () => {
  test.skip(
    process.env.E2E_FIXTURE_PROFILE !== "course-cycle",
    "使用固定合成课程周期验证真实课次发送",
  );

  test("Full system center exposes the explicit local bridge boundary", async ({ page }) => {
    await page.goto("/system/integrations");

    await expect(page.getByRole("heading", { name: "STEP 直连" })).toBeVisible();
    await expect(page.getByText(/macOS Full 与 iPhone STEP/)).toBeVisible();
    await expect(page.getByText("直连宿主没有运行。", { exact: false })).toBeVisible();
    await expect(page.getByText(/不会经过云端，也不会后台同步/)).toBeVisible();
    await expect(page.getByText(/Android 通过 STEP V1\/V2 文件导入/)).toBeVisible();
    await expect(page.getByText(/课次录音进入 ST 建档和处理/)).toBeVisible();
    await expect(page.getByText(/学生照片可在 STEP 与 ST 间增量交换/)).toBeVisible();
  });

  test("queues one real class session with its shared session number", async ({ page, request }) => {
    const previewResponse = await request.get(
      `/api/step-bridge/sessions/${session.id}/preset`,
    );
    expect(previewResponse.ok()).toBeTruthy();
    expect(await previewResponse.json()).toMatchObject({
      semester: { id: fixture.semester.id },
      session: {
        id: session.id,
        code: session.code,
        number: session.semesterNumber,
      },
      class: {
        id: fixture.classes[0].id,
        code: fixture.classes[0].code,
      },
    });

    await page.goto(`/semesters/${fixture.semester.id}`);
    const sessionSection = page.locator("section.ui-section", {
      has: page.getByRole("heading", { name: "课次列表" }),
    });
    const row = sessionSection.locator("tr", { hasText: session.code });
    await expect(row).toContainText(fixture.classes[0].name);
    await expect(row).toContainText(`授课 #${session.semesterNumber}`);
    await row.getByRole("button", { name: "发送到 STEP" }).click();

    const dialog = page.getByRole("dialog", { name: "发送课次到 STEP" });
    await expect(dialog).toContainText(
      `${fixture.classes[0].name} · 稳定授课编号 #${session.semesterNumber}`,
    );
    await expect(dialog).toContainText("手动发送回 Student Track 后仍需教师复核确认");

    const queuedResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/api/step-bridge/sessions/${session.id}/preset`)
        && response.request().method() === "POST",
    );
    await dialog.getByRole("button", { name: "确认发送到 STEP" }).click();
    expect((await queuedResponse).status()).toBe(201);
    await expect(dialog).toContainText("已进入发送队列");
  });
});
