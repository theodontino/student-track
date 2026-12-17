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
  await page.getByRole("button", { name: "题库维护" }).click();
  await page.getByRole("button", { name: "录入题目" }).click();
  await page.getByLabel("题干").fill(title + "手工题");
  await page.getByLabel("答案").fill("A");
  await page.getByRole("button", { name: "保存题目" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存到正式题库" })).toBeVisible();
  await page.getByRole("button", { name: "浏览选题" }).click();
  const manual = page.locator("article").filter({ hasText: title + "手工题" });
  await expect(manual.getByText(title + "手工题", { exact: true })).toBeVisible();
  await manual.getByText("答案、解析与教学信息").click();
  await manual.getByRole("button", { name: "修订题目" }).click();
  await page.getByLabel("答案").fill("B");
  await page.getByRole("button", { name: "保存题目" }).click();
  await expect(manual.getByText(title + "手工题", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "题库维护" }).click();
  await page.getByRole("button", { name: /待修复/ }).click();
  await page
    .locator("article")
    .filter({ hasText: title })
    .getByRole("button", { name: "修复题目", exact: true })
    .click();
  await page.getByLabel("题干").fill(title + "已修复");
  await page.getByLabel("答案").fill("C");
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.locator("article").getByText(title + "已修复", { exact: true })).toBeVisible();
  await page
    .locator("article")
    .filter({ hasText: title })
    .getByRole("button", { name: "修复题目", exact: true })
    .click();
  await page.getByRole("button", { name: /确认已核对/ }).click();
  await expect(page.getByText("已保存到正式题库")).toBeVisible();
  await page.getByRole("button", { name: "浏览选题" }).click();
  await expect(page.locator("article").getByText(title + "已修复", { exact: true })).toBeVisible();
});

test("RC 独立题篮与固定试卷跨刷新并导出",async({page,request})=>{
  test.setTimeout(90000);
  const {TEST_TEACHER_CONFIRMATION}=await import("../scripts/test-fixture-data");
  const stem="合成固定资产题：铁与盐酸反应";
  const create=await request.post("/api/questions/library",{data:{action:"new",stem,answer:"合成答案",analysis:"合成解析",options:[]}});
  expect(create.ok()).toBe(true);
  const {id}=await create.json();
  const annotation=await request.post("/api/questions/"+id+"/annotations",{data:{action:"add",dimension:"prerequisite_check",tag:"checked_none",source:"teacher"}});
  expect(annotation.ok()).toBe(true);
  for(const [dimension,tag] of [["knowledge_point","合成知识 > 离子反应"],["capability","合成能力推导"]]){
    const response=await request.post("/api/questions/"+id+"/annotations",{data:{action:"add",dimension,tag,source:"teacher"}});
    expect(response.ok()).toBe(true);
  }
  await page.goto("/questions/library");
  await page.getByRole("searchbox", { name: "搜索题库" }).fill(stem);
  const article=page.locator("article").filter({hasText:stem});
  await expect(article.getByText("范围可用",{exact:true})).toBeVisible();
  await page.getByRole("button", { name: /^离子反应\s+\d+$/ }).click();
  await page.getByLabel("能力标签", { exact: true }).selectOption("合成能力推导");
  await page.getByRole("checkbox", { name: "仅当前范围可用" }).check();
  await article.getByRole("button", { name: "加入题篮" }).click();
  const panel=page.locator("#independent-paper-basket");
  await panel.getByText("选题条件与先备范围",{exact:true}).click();
  await panel.getByRole("button",{name:"采用当前检索与教学条件"}).click();
  await expect(panel.getByLabel("知识点覆盖")).toHaveValue("合成知识 > 离子反应");
  await expect(panel.getByLabel("能力标签覆盖")).toHaveValue("合成能力推导");
  await panel.getByLabel("题篮名称").fill("E2E 合成独立篮");
  await panel.getByRole("button", { name: "保存题篮修订", exact: true }).click();
  await panel.getByLabel("教师确认凭据").fill(TEST_TEACHER_CONFIRMATION);
  await panel.locator("form").getByRole("button", { name: "保存题篮修订", exact: true }).click();
  await expect(panel.getByText("题篮修订已保存",{exact:false})).toBeVisible();
  await panel.getByLabel("正式试卷名称").fill("E2E 合成固定卷");
  await panel.getByRole("checkbox", { name: "已核对题序、固定版本与选题条件" }).check();
  await panel.getByRole("button", { name: "冻结为正式试卷" }).click();
  await panel.getByLabel("教师确认凭据").fill(TEST_TEACHER_CONFIRMATION);
  await panel.getByRole("button", { name: "冻结正式试卷", exact: true }).click();
  await expect(panel.getByText("正式试卷已冻结",{exact:false})).toBeVisible();
  await page.reload();
  await expect(panel.getByText("E2E 合成固定卷", { exact: true })).toBeVisible();
  await expect(panel.getByText("r1 · 1 题", { exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "搜索题库" })).toHaveValue(stem);
  await panel.getByRole("button", { name: "学生版 Word", exact: true }).click();
  await panel.getByLabel("教师确认凭据").fill(TEST_TEACHER_CONFIRMATION);
  const [download]=await Promise.all([
    page.waitForEvent("download",{timeout:20000}),
    page.waitForResponse(r=>r.url().endsWith("/api/questions/paper-assets")&&r.request().method()==="POST").then(async r=>{
      expect(r.ok(),r.ok()?"Word response":await r.text()).toBe(true);
    }),
    panel.getByRole("button", { name: "导出学生版 Word", exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toContain("学生版.docx");
  expect(await download.failure()).toBeNull();
});
