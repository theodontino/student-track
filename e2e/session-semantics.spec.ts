import { expect, test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("session config preserves scores and nullable quick-score keeps zero distinct", async ({ page }) => {
  const semesterId = TEST_FIXTURE.semester.id;
  const classId = TEST_FIXTURE.independentClass.id;
  const created = await page.request.post(`/api/semesters/${semesterId}/session`, { data: {
    classId, date: "2026-06-28", requestKey: "test-session-semantics-regular", config: { displayLabel: "合成语义验证课", disabledMetrics: ["B"] },
  } });
  expect(created.ok()).toBe(true);
  const session = await created.json();
  const query = new URLSearchParams({ semesterId, classId, class: TEST_FIXTURE.independentClass.name, sessionCode: session.code });
  await page.goto(`/quick-score?${query}`);
  await expect(page.getByLabel("课次", { exact: true })).toHaveValue(session.code);
  const card = page.locator(".quick-score-card").filter({ hasText: TEST_FIXTURE.independentStudent.name });
  await expect(card).toContainText("N/A");
  await expect(card).toContainText("未录入");
  await card.locator(".quick-score-card__dimension").first().getByRole("button", { name: "0", exact: true }).click();
  const saved = page.waitForResponse((response) => response.url().includes("/api/quick-score") && response.request().method() === "POST");
  await page.getByRole("button", { name: "全部提交" }).click();
  expect((await saved).ok()).toBe(true);
  const scoreData = await (await page.request.get(`/api/quick-score?${query}`)).json();
  expect(scoreData.scores[0]).toMatchObject({ scoreA: 0, scoreB: null, scoreC: null });

  await page.goto(`/semesters/${semesterId}`);
  const row = page.getByRole("row").filter({ hasText: session.code });
  await row.getByRole("button", { name: "显示与指标" }).click();
  await page.getByLabel("课次显示名称").fill("合成更名课");
  await page.getByLabel("A 本次含义").fill("阶段测");
  await page.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(row).toContainText("合成更名课");
  const after = await (await page.request.get(`/api/sessions?semesterId=${semesterId}&classId=${classId}`)).json();
  expect(after.find((item: { id: string }) => item.id === session.id)).toMatchObject({ lessonNumber: session.lessonNumber, displayLabel: "合成更名课" });

  const checkpoint = await page.request.post(`/api/semesters/${semesterId}/session`, { data: { classId, date: "2026-06-29", requestKey: "test-session-semantics-checkpoint", config: { type: "CHECKPOINT", displayLabel: "合成考试节点" } } });
  expect(checkpoint.ok()).toBe(true);
  const node = await checkpoint.json();
  expect(node.lessonNumber).toBeNull();
  const normalSessions = await (await page.request.get(`/api/sessions?semesterId=${semesterId}&classId=${classId}&purpose=classroom`)).json();
  expect(normalSessions.some((item: { id: string }) => item.id === node.id)).toBe(false);
  const checkpointScore = await page.request.post("/api/quick-score", { data: {
    sessionCode: node.code, scores: [{ studentId: TEST_FIXTURE.independentStudent.id, scoreA: 5 }],
  } });
  expect(checkpointScore.ok()).toBe(true);
  await page.goto(`/students/${TEST_FIXTURE.independentStudent.id}?semesterId=${semesterId}`);
  await page.getByRole("button", { name: "学习与作答", exact: true }).click();
  await expect(page.getByText("检查点 · A", { exact: true })).toBeVisible();
  // The Agent workflow also records an August checkpoint, outside June's 30-day window.
  await page.getByLabel("趋势时间范围").selectOption("0");
  const checkpointDot = page.locator(".student-checkpoint-dot").first();
  await page.locator(".student-chart-card").filter({ has: page.getByRole("heading", { name: "本学期课次趋势", exact: true }) }).scrollIntoViewIfNeeded();
  await checkpointDot.hover();
  await expect(page.getByText(/合成考试节点.*检查点证据/)).toBeVisible();
});
