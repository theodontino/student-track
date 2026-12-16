import { expect,test } from "@playwright/test";
import { TEST_FIXTURE } from "../scripts/test-fixture-data";

test("外部助教交接、局部失败、待核回执与历史版本", async({request,page})=>{
  const headers={Authorization:"Bearer test-agent-token-0123456789abcdef0123456789","X-ST-Agent-Data-Disclosure":"acknowledged"};
  const jobId="test-task-surface";
  const snapshot={
    goal:"合成课后复盘",studentIds:[],planIds:[],sessionIds:[TEST_FIXTURE.sessions[0].id],
    panels:["observations","products"],questions:["是否需要补充观察？"],next:["等待教师核对"],
    results:[{ref:"test-item",version:"1",status:"failed"},{ref:"test-delivery",version:"1",status:"verify_receipt"}],
  };
  const save=async(n:number)=>{
    const res=await request.post("/api/agent/v1",{headers,data:{operation:"save_checkpoint",jobId,
      requestKey:"test-task-"+n,expectedRevision:n,snapshot:n?{...snapshot,questions:[],results:[]}:snapshot}});
    expect(res.ok()).toBe(true);
  };
  await save(0);
  await page.goto("/tasks?jobId="+jobId);
  await expect(page.getByText("是否需要补充观察？")).toBeVisible();
  await expect(page.getByText(/ST 已记录.*录音 0.*STEP 传入 0/)).toBeVisible();
  await expect(page.getByText("外部结果尚未核实",{exact:false})).toBeVisible();
  await page.getByLabel("筛选产物").selectOption("failed");
  await expect(page.getByText("test-item · 1")).toBeVisible();
  await expect(page.getByText("test-delivery · 1")).toHaveCount(0);
  await expect(page.getByRole("link",{name:/作答记录/}).first()).toHaveAttribute("href",new RegExp(TEST_FIXTURE.sessions[0].id));
  await save(1);
  await page.getByRole("button",{name:"刷新",exact:true}).click();
  await page.getByRole("link",{name:"上一版"}).click();
  await expect(page.getByText("是否需要补充观察？")).toBeVisible();
  await expect(page.getByText(/ST 已记录.*录音 0.*STEP 传入 0/)).toBeVisible();
  await expect(page.getByRole("button",{name:"复制继续任务"})).toHaveCount(0);
});
