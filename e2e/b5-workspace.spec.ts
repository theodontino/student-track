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
  const original = await group.getByRole("button").first().getAttribute("aria-expanded");
  await group.getByRole("button").first().click();
  await expect(group.getByRole("button").first()).toHaveAttribute("aria-expanded",original === "true" ? "false" : "true");
  await page.reload();
  await expect(favorite).toBeVisible();
  await favorite.click();
  await expect(page.getByRole("heading",{name:"E2E测试班 实时指标"})).toBeVisible();
  await expect(group.getByRole("button").first()).toHaveAttribute("aria-expanded",original === "true" ? "false" : "true");
  await page.getByRole("button",{name:"移出本页 E2E测试班 实时指标"}).click();
  await expect(favorite).toHaveCount(0);
});

test("B5 无凭据拒绝写入，教师通过界面冻结、批准并结算真实 Credit",async({page,request})=>{
  test.setTimeout(90_000);
  const unauthorized=await request.post("/api/b4/ledgers",{data:{action:"create_commitment",payload:{}}});
  expect(unauthorized.status()).toBe(403);
  await page.goto(url+"#b5-commitments");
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
  await expect(page.getByText("操作完成",{exact:true})).toBeVisible();
  await page.goto("/approvals");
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

test("B5 学校考试事实独立录入并投影到外部属性", async ({page,request})=>{
  test.setTimeout(90_000);
  await page.goto(url.replace("/b4-workspace","/system/rules")+"&view=evidence");
  const school=page.getByTestId("b5-school-evidence");
  await expect(school).toBeVisible();
  await school.getByText("登记校内身份",{exact:true}).click();
  await school.getByLabel("学校名称").fill("合成学校");
  await school.getByLabel("学校地区").fill("合成地区");
  await school.getByLabel("校内年级").fill("高二");
  await school.getByLabel("行政班",{exact:true}).fill("合成行政班");
  await school.getByLabel("有效开始").fill("2026-09-01");
  await school.getByLabel("有效结束（含当日）").fill("2027-01-31");
  await school.getByLabel("校内身份依据").fill("example-e2e-school-roster");
  await school.getByRole("button",{name:"确认校内身份",exact:true}).click();
  await confirm(page);
  await expect(school).toContainText("合成地区 · 合成学校 · 高二 · 合成行政班");
  await school.getByText("登记学校考试",{exact:true}).click();
  await school.getByLabel("来源考试唯一编号").fill("example-e2e-chemistry-exam");
  await school.getByLabel("考试日期").fill("2026-12-01");
  await school.getByLabel("考试类型").fill("月考");
  await school.getByLabel("原始名次").fill("10");
  await school.getByLabel("实际参考人数").fill("100");
  await school.getByLabel("卷面分",{exact:true}).fill("80");
  await school.getByLabel("卷面满分").fill("100");
  await school.getByLabel("可比群体标识（同口径才复用）").fill("example-e2e-grade");
  await school.getByLabel("原始排名/并列口径").fill("原榜同分并列");
  await school.getByLabel("成绩来源或复核依据").fill("example-e2e-rank-list");
  await school.getByRole("button",{name:"确认考试事实",exact:true}).click();
  await confirm(page);
  await expect(school.locator("summary").filter({hasText:"2026-12-01 · 化学 · 月考"})).toBeVisible();
  await page.getByRole("link",{name:"规则实验室",exact:true}).first().click();
  // Rule activation must be an explicit teacher confirmation; never infer a rule from the new facts.
  const internal = process.env.STUDENT_TRACK_INTERNAL_CALIBRATION === "1";
  if (internal) {
    await page.getByText("注册候选规则（可编辑 JSON）",{exact:true}).click();
    await page.getByRole("button",{name:"注册候选规则",exact:true}).click();
    await confirm(page);
    const ruleSelect=page.getByLabel("已注册规则");
    await expect(ruleSelect.locator("option").filter({hasText:"teacher-calibration-candidate-1"})).toHaveCount(1);
    await ruleSelect.selectOption({label:"teacher-calibration-candidate-1"});
    await page.getByRole("button",{name:"教师确认激活此版本"}).click();
    await confirm(page);
    await expect(page.getByText("当前全局规则：teacher-calibration-candidate-1。",{exact:false})).toBeVisible();
  } else {
    await expect(page.getByText("注册候选规则（可编辑 JSON）",{exact:true})).toHaveCount(0);
  }
  const res=await request.get(`/api/b4/assessments?semesterId=${TEST_FIXTURE.semester.id}&studentId=${TEST_FIXTURE.students[0].id}`);
  expect(res.ok()).toBe(true);
  const data=await res.json();
  const external=data.effective.dimensions.find((d:{key:string})=>d.key==="external");
  if (internal) {
    expect(external.status).toBe("published");
    expect(external.score).toBeCloseTo(0.1+(99-0.1)*90/99,8);
  } else {
    expect(data.effective.ruleVersion).toBeNull();
    expect(external).toMatchObject({status:"unknown",score:null});
  }
  expect(data.evidence.exams[0]).toMatchObject({rank:10,participantCount:100,rawScore:80});
});

test("B5 续班与独立教学真实业务入口",async({page,request})=>{
  test.setTimeout(90000);
  await page.goto(url+"#b5-renewal");
  const renewal=page.locator("#b5-renewal");
  await expect(renewal).toBeVisible();
  await renewal.getByRole("button",{name:"核对当前班级续班名单"}).click();
  await renewal.getByLabel("周期名称").fill("E2E 合成续班周期");
  await renewal.getByLabel("开始",{exact:true}).fill("2026-12-01");
  await renewal.getByLabel("结束",{exact:true}).fill("2027-01-15");
  await renewal.getByRole("button",{name:"确认冻结周期"}).click();
  await confirm(page);
  await expect(renewal.getByText("E2E 合成续班周期",{exact:false}).first()).toBeVisible();
  await page.goto(url+"#b5-student-work");
  const work=page.locator("#b5-student-work");
  await work.getByText("登记独立辅导 / 确认新干预计划",{exact:true}).click();
  await work.getByLabel("业务类型").selectOption("independent_teaching");
  await work.getByLabel("标题",{exact:true}).fill("E2E 合成独立辅导");
  await work.getByLabel("实际教学内容").fill("合成化学辅导");
  await work.getByLabel("实际开始",{exact:true}).fill("2026-11-01T09:00");
  await work.getByLabel("实际结束",{exact:true}).fill("2026-11-01T10:00");
  await work.getByLabel("落实证据",{exact:true}).fill("example-e2e-independent-notes");
  await work.getByLabel("确认依据").fill("example-e2e-confirmed");
  await work.getByRole("button",{name:"确认登记",exact:true}).click();
  await confirm(page);
  await expect(work.locator("summary").filter({hasText:"E2E 合成独立辅导"})).toBeVisible();
  const response=await request.get("/api/b4/business?"+new URLSearchParams({
    semesterId:TEST_FIXTURE.semester.id,classId:TEST_FIXTURE.class.id,studentId:TEST_FIXTURE.students[0].id,
  }));
  expect(response.ok()).toBe(true);
  const data=await response.json();
  expect(data.renewal[0].totals.paid).toBe(0);
  expect(data.renewal[0].totals.eligible).toBe(data.overview.rosterCount);
  expect(data.work.current.some((r:{title:string;kind:string;status:string})=>r.title==="E2E 合成独立辅导"&&r.kind==="independent_teaching"&&r.status==="closed")).toBe(true);
});

test("RC B 教师评价配置与只读规则回测",async({page,request})=>{
  test.setTimeout(90_000);
  const {productionCalibrationCandidate}=await import("../src/config/evaluation");
  const headers={"x-st-teacher-confirmation":TEST_TEACHER_CONFIRMATION};
  if(process.env.STUDENT_TRACK_INTERNAL_CALIBRATION !== "1"){
    await page.goto(url.replace("/b4-workspace","/system/rules"));
    await expect(page.getByTestId("rc-b-evaluation")).toBeVisible();
    await expect(page.getByText("规则历史与只读回测")).toHaveCount(0);
    await expect(page.getByLabel("候选规则 JSON")).toHaveCount(0);
    const result=await request.post("/api/b4/assessments",{headers,data:{action:"register_rules",rules:productionCalibrationCandidate}});
    expect(result.status()).toBe(403);
    return;
  }
  const register=async(version:string)=>{
    const res=await request.post("/api/b4/assessments",{headers,data:{action:"register_rules",rules:{...productionCalibrationCandidate,version}}});
    expect(res.status()).toBe(201);
    return (await res.json()).rule.id as string;
  };
  const baseline=await register("e2e-rc-b-baseline");
  const experiment=await register("e2e-rc-b-experiment");
  await page.goto(url.replace("/b4-workspace","/system/rules"));
  const panel=page.getByTestId("rc-b-evaluation");
  await expect(panel).toBeVisible();
  await panel.getByRole("button",{name:"读取可评价事实"}).click();
  await expect(panel).toContainText("自动评价尚未开启");
  const ruleSelect=page.getByLabel("已注册规则");
  await ruleSelect.selectOption(baseline);
  await page.getByRole("button",{name:"教师确认激活此版本"}).click();
  await confirm(page);
  await expect(page.getByText("当前全局规则：e2e-rc-b-baseline。",{exact:false})).toBeVisible();
  await panel.getByRole("button",{name:"读取激活历史"}).click();
  await expect(panel.locator("summary").filter({hasText:"e2e-rc-b-baseline"})).toBeVisible();
  await panel.getByLabel("基线规则（取其已确认评价）").selectOption(baseline);
  await panel.getByLabel("实验规则（同一批事实重放）").selectOption(experiment);
  await panel.getByRole("button",{name:"冻结并运行只读对照"}).click();
  await expect(panel).toContainText(/输入摘要 [0-9a-f]{64}/);
  await expect(panel.getByRole("columnheader",{name:"实验覆盖/均值"})).toBeVisible();
  await expect(panel.getByRole("button",{name:"导出本机冻结输入与对照结果（含内部学生标识）"})).toBeVisible();
});

test("报表和账本失败时仍可查看班级并分别重试", async ({ page }) => {
  const report = "**/api/b4/reports/query";
  const ledger = "**/api/b4/ledgers?*";
  for (const path of [report, ledger]) {
    await page.route(path, route => route.fulfill({ status: 503, json: { error: "暂时不可用" } }));
  }
  await page.goto(url + "&panel=classes#b5-class-overview");
  await expect(page.locator("#b5-class-overview")).toBeVisible();
  const reportsRetry = page.getByRole("button", { name: "重新读取报表" });
  const ledgerRetry = page.getByRole("button", { name: "重新读取业务数据" });
  await page.goto(url+"#b5-credit");
  await expect(ledgerRetry).toBeVisible();
  await page.unroute(ledger);
  await ledgerRetry.click();
  await expect(ledgerRetry).toHaveCount(0);
  await page.goto(url);
  await expect(reportsRetry).toBeVisible();
  await page.unroute(report);
  await reportsRetry.click();
  await expect(page.getByText("实时核心教学指标总览")).toBeVisible();
  await expect(reportsRetry).toHaveCount(0);
});
