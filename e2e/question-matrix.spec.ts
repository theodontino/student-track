import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { expect, test } from "@playwright/test";
import { assertSafeTestDatabaseUrl } from "../scripts/test-environment";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";
import { createClient } from "@libsql/client";

test("逐题矩阵按状态筛选、生成引用并打开原答", async ({ page }, info) => {
  assertSafeTestDatabaseUrl();
  const db = createClient({ url: process.env.DATABASE_URL! });
  const id = "test-matrix-" + info.project.name;
  const versionId = id + "-version";
  try {
    await db.batch([
      { sql: "INSERT INTO Question (id,currentVersionId,updatedAt) VALUES (?,?,CURRENT_TIMESTAMP)", args: [id, versionId] },
      { sql: "INSERT INTO QuestionVersion (id,questionId,versionNumber,changeKind,stemText,createdBy) VALUES (?,?,1,'initial_capture','合成题：褪色的原因','teacher')", args: [versionId, id] },
      { sql: "INSERT INTO QuestionVersion (id,questionId,versionNumber,changeKind,stemText,createdBy) VALUES (?,?,2,'ocr_correction','修订后的题干','teacher')", args: [id+"-v2", id] },
      { sql: "UPDATE Question SET currentVersionId=? WHERE id=?", args: [id+"-v2", id] },
      { sql: `INSERT INTO StudentQuestionResponse
          (id,idempotencyKey,questionId,questionVersionId,studentId,classId,sessionId,occurredAt,submissionStatus,assistLevel,outcome,classification,initialAnswerText,updatedAt)
          VALUES (?,?,?,?,?,?,?,'2026-07-01','submitted','prompted','correct','prompted_correct','合成原答：漂白',CURRENT_TIMESTAMP)`,
        args: [id, id, id, versionId, TEST_FIXTURE.students[0].id, TEST_FIXTURE.class.id, TEST_FIXTURE.sessions[0].id] },
    ], "write");
    const scope = new URLSearchParams({
      semesterId: TEST_FIXTURE.semester.id,
      classId: TEST_FIXTURE.class.id,
      sessionId: TEST_FIXTURE.sessions[0].id,
      studentId: TEST_FIXTURE.students[0].id,
      questionId: id,
    });
    await page.goto(`/questions?${scope}`);
    await expect(page.getByLabel("按课次筛选")).toHaveValue(TEST_FIXTURE.sessions[0].id);
    await expect(page.getByLabel("按学生筛选")).toHaveValue(TEST_FIXTURE.students[0].id);
    await page.getByLabel("按作答状态筛选").selectOption("prompted_correct");
    const studentLink = page.getByRole("link", { name: TEST_FIXTURE.students[0].name, exact: true });
    await expect(studentLink).toHaveAttribute("href", /returnTo=.*classification%3Dprompted_correct/);
    await page.getByRole("link", { name: "浏览选题", exact: true }).click();
    await page.getByRole("link", { name: "作答矩阵", exact: true }).click();
    await expect(page.getByLabel("按作答状态筛选")).toHaveValue("prompted_correct");
    const cell = page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[0].name }).getByRole("button");
    await expect(cell).toHaveCount(1);
    await page.getByRole("button", { name: "生成选区引用" }).click();
    await expect(page.getByText(/^sel_/)).toBeVisible();
    await cell.click();
    await expect(page.getByText("题目证据与作答详情")).toBeVisible();
    await expect(page.getByText("合成题：褪色的原因", { exact: true })).toBeVisible();
    await expect(page.getByText("合成原答：漂白").last()).toBeVisible();
  } finally {
    await db.execute({ sql: "DELETE FROM StudentQuestionResponse WHERE id=?", args: [id] });
    await db.execute({ sql: "DELETE FROM Question WHERE id=?", args: [id] });
    db.close();
  }
});

test("离线导入后，无学生作答也能检索题目、答案和配图", async ({ page }, info) => {
  const target = assertSafeTestDatabaseUrl();
  const root = fs.mkdtempSync(path.join(path.dirname(target), "synthetic-import-"));
  const media = path.join(path.dirname(target), "student-media");
  fs.mkdirSync(media, { recursive: true });
  const name = "合成检索样本" + info.project.name;
  const paper = await sharp({ create: { width: 30, height: 40, channels: 3, background: "#FFFFFF" } }).png().toBuffer();
  const figure = await sharp({ create: { width: 22, height: 21, channels: 3, background: "#004455" } }).png().toBuffer();
  fs.writeFileSync(path.join(root, "paper.png"), paper);
  fs.writeFileSync(path.join(root, "figure.png"), figure);
  const sha = createHash("sha256").update(paper).digest("hex");
  const source = path.join(root, "source.db");
  const db = createClient({ url: "file:" + source });
  try {
    await db.batch([
      "CREATE TABLE documents(sha256 TEXT PRIMARY KEY,name TEXT,rel_path TEXT,has_answer TEXT)",
      "CREATE TABLE questions(id TEXT PRIMARY KEY,doc_sha256 TEXT,q_seq INTEGER,q_num TEXT,stem TEXT,raw_text TEXT,options_json TEXT,answer TEXT,analysis TEXT,knowledge_tags TEXT,has_image INTEGER,images_json TEXT,has_formula INTEGER,split_status TEXT)",
      { sql: "INSERT INTO documents VALUES (?,?,'paper.png','解析版')", args: [sha, name] },
      { sql: `INSERT INTO questions VALUES(?,?,?, '7',?,'合成题 ![](figure.png)','[]','合成答案','合成解析','[]',1,'["figure.png"]',0,'done')`,
        args: [name,sha,info.project.name === "webkit" ? 1 : 2, name + " ![](figure.png)"] },
    ], "write");
  } finally { db.close(); }
  const output = execFileSync(process.execPath, ["--import", "tsx", "scripts/import-from-chem-qb.ts",
    "--db", source, "--archive", root, "--target-db", target, "--media-root", media, "--apply"], { encoding: "utf8" });
  expect(JSON.parse(output).inserted).toBe(1);
  await page.goto("/questions");
    await page.getByLabel("学期范围", {exact:true}).selectOption(TEST_FIXTURE.semester.id);
  await page.getByLabel("搜索题库").fill(name);
  const choices = page.getByLabel("按题目筛选");
  await expect(choices.locator("option").first()).toContainText("共 1 条");
  await choices.selectOption({ index: 1 });
  await page.getByRole("button", { name: "查看题目", exact: true }).click();
  await expect(page.getByText(name + " （见配图）", { exact: true })).toBeVisible();
  await expect(page.getByText(/合成答案/).last()).toBeVisible();
  await expect(page.getByText(/页码未知/).last()).toBeVisible();
  await expect(page.getByAltText(/题目原图或配图/)).toHaveJSProperty("naturalWidth", 22);
});

test("逐题矩阵按学生筛选、生成受控 sel_ 引用并解析范围与口径", async ({ page, request }, info) => {
  assertSafeTestDatabaseUrl();
  const db = createClient({ url: process.env.DATABASE_URL! });
  const id = "test-matrix-sel-" + info.project.name;
  const versionId = id + "-v1";
  let createdSelectionId = "";
  try {
    await db.batch([
      { sql: "INSERT INTO Question (id,currentVersionId,updatedAt) VALUES (?,?,CURRENT_TIMESTAMP)", args: [id, versionId] },
      { sql: "INSERT INTO QuestionVersion (id,questionId,versionNumber,changeKind,stemText,createdBy) VALUES (?,?,1,'initial_capture','合成选区测试题：离子方程式书写','teacher')", args: [versionId, id] },
      {
        sql: `INSERT INTO StudentQuestionResponse
          (id,idempotencyKey,questionId,questionVersionId,studentId,classId,sessionId,occurredAt,submissionStatus,assistLevel,outcome,classification,initialAnswerText,updatedAt)
          VALUES (?,?,?,?,?,?,?,'2026-07-01','submitted','prompted','correct','prompted_correct','合成首答：未配平',CURRENT_TIMESTAMP)`,
        args: [id + "-r1", id + "-r1", id, versionId, TEST_FIXTURE.students[0].id, TEST_FIXTURE.class.id, TEST_FIXTURE.sessions[0].id],
      },
      {
        sql: `INSERT INTO StudentQuestionResponse
          (id,idempotencyKey,questionId,questionVersionId,studentId,classId,sessionId,occurredAt,submissionStatus,assistLevel,outcome,classification,initialAnswerText,updatedAt)
          VALUES (?,?,?,?,?,?,?,'2026-07-01','submitted','independent','correct','independent_correct','合成首答：完全正确',CURRENT_TIMESTAMP)`,
        args: [id + "-r2", id + "-r2", id, versionId, TEST_FIXTURE.students[1].id, TEST_FIXTURE.class.id, TEST_FIXTURE.sessions[0].id],
      },
    ], "write");

    await page.goto("/questions");
    await page.getByLabel("学期范围", {exact:true}).selectOption(TEST_FIXTURE.semester.id);
    await page.getByLabel("按题目筛选").selectOption(id);
    await expect(page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[0].name })).toHaveCount(1);
    await expect(page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[1].name })).toHaveCount(1);

    await page.getByRole("button", { name: "选择学生和题目" }).click();
    await page.getByRole("checkbox", { name: `选择学生 ${TEST_FIXTURE.students[0].name}` }).check();
    await page.getByRole("checkbox", { name: /选择 题目/ }).check();
    await expect(page.getByText("取用 1 名学生 · 1 道题")).toBeVisible();
    await page.getByLabel("按学生筛选").selectOption(TEST_FIXTURE.students[0].id);
    await expect(page.getByRole("checkbox", { name: `选择学生 ${TEST_FIXTURE.students[0].name}` })).not.toBeChecked();
    await expect(page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[0].name })).toHaveCount(1);
    await expect(page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[1].name })).toHaveCount(0);

    await page.getByLabel("引用统计口径").selectOption("assigned");
    await page.getByRole("button", { name: "生成选区引用" }).click();

    const codeLocator = page.locator("code", { hasText: /^sel_[A-Za-z0-9]+$/ });
    await expect(codeLocator).toBeVisible();
    createdSelectionId = (await codeLocator.textContent())!.trim();
    await expect(page.getByText("1 人 × 1 题")).toBeVisible();

    const resolveRes = await request.get(`/api/questions/selections/${createdSelectionId}`);
    expect(resolveRes.ok()).toBe(true);
    const resolved = await resolveRes.json();
    expect(resolved.selectionId).toBe(createdSelectionId);
    expect(resolved.reportKind).toBe("question_response_matrix");
    expect(resolved.denominatorMode).toBe("assigned");
    expect(resolved.selectedStudentIds).toEqual([TEST_FIXTURE.students[0].id]);
    expect(resolved.selectedQuestionIds).toEqual([id]);
    expect(resolved.filters.studentIds).toEqual([TEST_FIXTURE.students[0].id]);
    expect(resolved.originalSnapshot.rows).toHaveLength(1);
    expect(resolved.originalSnapshot.rows[0].studentId).toBe(TEST_FIXTURE.students[0].id);
    expect(resolved.currentSnapshot.summary.classificationCounts.prompted_correct).toBe(1);
    expect(resolved.currentSnapshot.summary.classificationCounts.independent_correct).toBe(0);
    expect(resolved.dataChangedSinceSnapshot).toBe(false);

    const rejectedRes = await request.get(`/api/questions/selections/${createdSelectionId}?authorizedStudentIds=${TEST_FIXTURE.students[1].id}`);
    expect(rejectedRes.status()).toBe(400);
  } finally {
    if (createdSelectionId) {
      await db.execute({ sql: "DELETE FROM ReportSelectionSnapshot WHERE id=?", args: [createdSelectionId] });
    }
    await db.execute({ sql: "DELETE FROM StudentQuestionResponse WHERE questionId=?", args: [id] });
    await db.execute({ sql: "DELETE FROM Question WHERE id=?", args: [id] });
    db.close();
  }
});
