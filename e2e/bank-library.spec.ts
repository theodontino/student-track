import { test, expect } from "@playwright/test";
import { createClient } from "@libsql/client";
import { assertSafeTestDatabaseUrl } from "../scripts/test-environment";

test("题库手动录入、版本修订与待修复隔离", async ({ page }, info) => {
  assertSafeTestDatabaseUrl();
  const title = "合成管理测试" + info.project.name;
  const db = createClient({ url: process.env.DATABASE_URL! });
  await db.batch(
    [
      {
        sql: "INSERT INTO QuestionAsset(id,assetKind,mimeType,sizeBytes,sha256,relativeLocator) VALUES (?,'source_material','application/pdf',1,?,'question-assets/test.pdf')",
        args: [title, title],
      },
      {
        sql: "INSERT INTO SourceMaterial(id,sha256,title,sourceKind,fileAssetId,mimeType) VALUES (?,?,?,'pdf',?,'application/pdf')",
        args: [title, title, title, title],
      },
      {
        sql: "INSERT INTO BankIntake(id,materialId,fingerprint,originalJson,imagesJson,issues) VALUES (?,?,?,?,'[]','[\"FORMULA_PLACEHOLDER\"]')",
        args: [
          title,
          title,
          title,
          JSON.stringify({
            stem: title + "[FORMULA]",
            q_num: "4",
            options_json: "[]",
          }),
        ],
      },
    ],
    "write",
  );
  db.close();
  await page.goto("/questions/library");
  await page.getByRole("button", { name: "录入题目" }).click();
  await page.getByLabel("题干").fill(title + "手工题");
  await page.getByLabel("答案").fill("A");
  await page.getByRole("button", { name: "保存题目" }).click();
  await expect(page.getByText(title + "手工题", { exact: true })).toBeVisible();
  await page
    .locator("article")
    .filter({ hasText: title + "手工题" })
    .getByText("修订")
    .click();
  await page.getByLabel("答案").fill("B");
  await page.getByRole("button", { name: "保存题目" }).click();
  await expect(page.getByText(title + "手工题", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /待修复/ }).click();
  await page
    .locator("article")
    .filter({ hasText: title })
    .getByText("修复", { exact: true })
    .click();
  await page.getByLabel("题干").fill(title + "已修复");
  await page.getByLabel("答案").fill("C");
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.getByText(title + "已修复", { exact: true })).toBeVisible();
  await page
    .locator("article")
    .filter({ hasText: title })
    .getByText("修复", { exact: true })
    .click();
  await page.getByRole("button", { name: /确认已核对/ }).click();
  await expect(page.getByText("已保存到正式题库")).toBeVisible();
  await page.getByRole("button", { name: /正式题库/ }).click();
  await expect(page.getByText(title + "已修复", { exact: true })).toBeVisible();
});
