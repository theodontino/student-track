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
  await page.getByRole("searchbox").fill(stem);
  const catalog=page.locator("#paper-catalog");
  await expect(catalog.getByText("当前范围可用",{exact:true})).toBeVisible();
  await catalog.getByRole("checkbox",{name:/合成知识 > 离子反应/}).check();
  await catalog.getByRole("checkbox",{name:/合成能力推导/}).check();
  await catalog.getByRole("checkbox",{name:"仅显示当前范围可用题"}).check();
  const article=page.locator("article").filter({hasText:stem});
  await article.getByRole("checkbox",{name:"选题"}).check();
  const panel=page.locator("#independent-paper-basket");
  await panel.getByText("保存选题条件与先备范围",{exact:true}).click();
  await panel.getByRole("button",{name:"采用当前检索与教学条件"}).click();
  await expect(panel.getByLabel("知识点覆盖（逗号分隔）")).toHaveValue("合成知识 > 离子反应");
  await expect(panel.getByLabel("能力标签覆盖（逗号分隔）")).toHaveValue("合成能力推导");
  await panel.getByLabel("题篮名称").fill("E2E 合成独立篮");
  await panel.getByLabel("教师确认凭据（仅本次操作）").fill(TEST_TEACHER_CONFIRMATION);
  await panel.getByRole("button",{name:"保存题篮修订"}).click();
  await expect(panel.getByText("题篮修订已保存",{exact:false})).toBeVisible();
  await panel.getByLabel("正式试卷名称").fill("E2E 合成固定卷");
  await panel.getByRole("checkbox",{name:"我已核对上述题序、固定版本和选题条件，批准此正式试卷。"}).check();
  await panel.getByLabel("教师确认凭据（仅本次操作）").fill(TEST_TEACHER_CONFIRMATION);
  await panel.getByRole("button",{name:"冻结为正式试卷"}).click();
  await expect(panel.getByText("正式试卷已冻结",{exact:false})).toBeVisible();
  await page.reload();
  await panel.getByLabel("已保存正式试卷").selectOption({label:"E2E 合成固定卷 · r1"});
  await panel.getByRole("button",{name:"打开正式试卷",exact:true}).click();
  await expect(panel.getByText("E2E 合成固定卷 · r1 · 1题 · 已冻结",{exact:true})).toBeVisible();
  await panel.getByLabel("教师确认凭据（仅本次操作）").fill(TEST_TEACHER_CONFIRMATION);
  const [download]=await Promise.all([
    page.waitForEvent("download",{timeout:20000}),
    page.waitForResponse(r=>r.url().endsWith("/api/questions/paper-assets")&&r.request().method()==="POST").then(async r=>{
      expect(r.ok(),r.ok()?"Word response":await r.text()).toBe(true);
    }),
    panel.getByRole("button",{name:"学生版 Word",exact:true}).click(),
  ]);
  expect(download.suggestedFilename()).toContain("学生版.docx");
  expect(await download.failure()).toBeNull();
});
