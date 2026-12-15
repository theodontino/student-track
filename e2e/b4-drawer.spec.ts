import { expect, test } from "@playwright/test";
import { createClient } from "@libsql/client";
import sharp from "sharp";
import { assertSafeTestDatabaseUrl } from "../scripts/test-environment";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("题目抽屉显示各部分表格并在切换版本后重试配图", async ({ page }, info) => {
  assertSafeTestDatabaseUrl();
  const db = createClient({ url: process.env.DATABASE_URL! });
  const id = `test-drawer-${info.project.name}`;
  const oldVersion = `${id}-v1`;
  const newVersion = `${id}-v2`;
  const responseId = `${id}-response`;
  const table = (label: string) => `${label}\n项目 | 数值\n--- | ---\n甲 | 2\n\n表后说明`;
  try {
    await db.batch([
      { sql: "INSERT INTO Question (id,currentVersionId,updatedAt) VALUES (?,?,CURRENT_TIMESTAMP)", args: [id, newVersion] },
      { sql: `INSERT INTO QuestionVersion (id,questionId,versionNumber,changeKind,stemText,createdBy)
          VALUES (?,?,1,'initial_capture',?,'teacher')`, args: [oldVersion, id, "合成旧题面"] },
      { sql: `INSERT INTO QuestionVersion (id,questionId,versionNumber,changeKind,stemText,sharedStemText,analysisText,createdBy)
          VALUES (?,?,2,'ocr_correction',?,?,?,'teacher')`, args: [newVersion, id, table("合成题干"), table("合成共用题干"), table("合成解析")] },
      { sql: `INSERT INTO StudentQuestionResponse
          (id,idempotencyKey,questionId,questionVersionId,studentId,occurredAt,submissionStatus,assistLevel,outcome,classification,updatedAt)
          VALUES (?,?,?,?,?,'2099-01-01','submitted','independent','correct','independent_correct',CURRENT_TIMESTAMP)`,
        args: [responseId, responseId, id, oldVersion, TEST_FIXTURE.students[0].id] },
    ], "write");

    // Supply synthetic asset IDs to the real drawer without creating media files.
    await page.route(`**/api/questions/${id}`, async (route) => {
      const response = await route.fetch();
      const detail = await response.json();
      detail.currentVersion.originalImageAssetId = "broken-drawer-image";
      detail.versions = detail.versions.map((version: { id: string }) => ({
        ...version,
        originalImageAssetId: version.id === oldVersion ? "working-drawer-image" : "broken-drawer-image",
      }));
      await route.fulfill({ response, json: detail });
    });
    const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: "#446688" } }).png().toBuffer();
    await page.route("**/api/question-assets/*/content", (route) => route.request().url().includes("broken-drawer-image")
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: "image/png", body: png }));

    await page.goto("/questions");
    await page.getByLabel("按题目筛选").selectOption(id);
    await page.getByRole("button", { name: "查看题目", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "题目证据与作答详情" });
    await expect(drawer.getByRole("table")).toHaveCount(3);
    for (const rendered of await drawer.getByRole("table").all()) {
      await expect(rendered.getByRole("columnheader", { name: "项目" })).toBeVisible();
      await expect(rendered.getByRole("cell", { name: "甲" })).toBeVisible();
    }
    expect(await drawer.locator("p table, p p").count()).toBe(0);
    await expect(drawer.getByText(/缺图，配图暂时无法显示/)).toBeVisible();
    await drawer.getByLabel("选择学生作答").selectOption(responseId);
    await expect(drawer.getByAltText(/题目原图或配图/)).toHaveJSProperty("naturalWidth", 16);
    await drawer.getByLabel("选择学生作答").selectOption("");
    await expect(drawer.getByText(/缺图，配图暂时无法显示/)).toBeVisible();
    await drawer.getByLabel("选择学生作答").selectOption(responseId);
    await expect(drawer.getByAltText(/题目原图或配图/)).toHaveJSProperty("naturalWidth", 16);
  } finally {
    await db.execute({ sql: "DELETE FROM StudentQuestionResponse WHERE id=?", args: [responseId] });
    await db.execute({ sql: "DELETE FROM Question WHERE id=?", args: [id] });
    db.close();
  }
});
