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
    await page.goto("/questions");
    await page.getByLabel("按题目筛选").selectOption(id);
    await page.getByLabel("按作答状态筛选").selectOption("prompted_correct");
    const cell = page.locator("tbody tr").filter({ hasText: TEST_FIXTURE.students[0].name }).getByRole("button");
    await expect(cell).toHaveCount(1);
    await page.getByRole("button", { name: "生成引用 (sel_)" }).click();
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
