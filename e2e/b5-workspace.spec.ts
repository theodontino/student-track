import { expect, test, type Page } from "@playwright/test";
import { TEST_FIXTURE, TEST_TEACHER_CONFIRMATION } from "../scripts/test-fixture-data";

const url = `/b4-workspace?semesterId=${TEST_FIXTURE.semester.id}&classId=${TEST_FIXTURE.class.id}&studentId=${TEST_FIXTURE.students[0].id}`;
async function confirm(page:Page) {
  const dialog=page.getByRole("dialog",{name:"教师确认"});
  await dialog.getByLabel("教师确认凭据（仅本次操作）").fill(TEST_TEACHER_CONFIRMATION);
  await dialog.getByRole("button",{name:"确认提交"}).click();
  await expect(dialog).toHaveCount(0);
}

test("B5 服务端实时收藏与 Outliner 偏好可跨页面刷新",async({page})=>{
  test.setTimeout(90_000);
  await page.goto(url);
  await expect(page.getByRole("button",{name:"收藏实时看板"})).toBeEnabled();
  await page.getByRole("button",{name:"收藏实时看板"}).click();
  const favorite=page.getByRole("tab",{name:"收藏 1",exact:true});
  await expect(favorite).toBeVisible();
  await expect(page.getByRole("heading",{name:"E2E测试班 实时指标"})).toBeVisible();
  const group=page.locator('[data-outliner-group="agent_tasks"]');
  await group.getByRole("button").first().click();
  await expect(group.getByRole("button").first()).toHaveAttribute("aria-expanded","false");
  await page.reload();
  await expect(favorite).toBeVisible();
  await favorite.click();
  await expect(page.getByRole("heading",{name:"E2E测试班 实时指标"})).toBeVisible();
  await expect(group.getByRole("button").first()).toHaveAttribute("aria-expanded","false");
  await page.getByRole("button",{name:"移出本页 E2E测试班 实时指标"}).click();
  await expect(favorite).toHaveCount(0);
});

test("B5 无凭据拒绝写入，教师通过界面冻结、批准并结算真实 Credit",async({page,request})=>{
  test.setTimeout(90_000);
  const unauthorized=await request.post("/api/b4/ledgers",{data:{action:"create_commitment",payload:{}}});
  expect(unauthorized.status()).toBe(403);
  await page.goto(url);
  const commitments=page.locator("#b5-commitments");
  await expect(commitments).toBeVisible();
  await commitments.getByText("登记已作出的承诺").click();
  const title="E2E 已确认专项承诺";
  await commitments.getByLabel("承诺事项").fill(title);
  await commitments.getByLabel("接收方").selectOption("parent");
  await commitments.getByLabel("交付物与面值").selectOption("targeted_practice");
  await commitments.getByLabel("承诺证据编号").fill("example-e2e-promise");
  await commitments.getByLabel("承诺时间").fill("2026-10-01T08:00");
  await commitments.getByLabel("截止时间").fill("2026-10-10T20:00");
  await commitments.getByRole("button",{name:"确认承诺"}).click();
  await confirm(page);
  const entry=commitments.locator("details").filter({has:page.locator("summary").filter({hasText:title})});
  await expect(entry).toBeVisible();
  await entry.locator("summary").click();
  await entry.getByLabel("实际交付时间").fill("2026-10-12T08:00");
  await entry.getByLabel("交付证据编号").fill("example-e2e-delivery");
  await entry.getByLabel("仅冻结为审批批次，暂不结算").check();
  await entry.getByRole("button",{name:"提交履约记录"}).click();
  await confirm(page);
  const approval=page.locator("#b5-approvals details").filter({has:page.locator("summary").filter({hasText:title})});
  await expect(approval).toBeVisible();
  await approval.locator("summary").click();
  await expect(approval).toContainText("example-e2e-delivery");
  await approval.getByRole("button",{name:"教师批准"}).click();
  await confirm(page);
  await expect(approval.locator("summary")).toContainText("已批准");
  if(!(await approval.evaluate(el=>(el as HTMLDetailsElement).open))) await approval.locator("summary").click();
  await approval.getByRole("button",{name:"执行已批准批次"}).click();
  await confirm(page);
  await expect(approval.locator("summary")).toContainText("已执行");
  const ledger=await request.get(`/api/b4/ledgers?semesterId=${TEST_FIXTURE.semester.id}&studentId=${TEST_FIXTURE.students[0].id}`);
  expect(ledger.ok()).toBe(true);
  const data=await ledger.json();
  expect(data.credit.current).toBeGreaterThan(0);
  expect(data.credit.current).toBeLessThanOrEqual(5);
  expect(data.credit.overdueDebt).toBe(0);
  expect(data.credit.onTimeRate).toBe(0);
});
