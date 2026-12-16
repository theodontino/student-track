import { expect, it, vi } from "vitest";
import { traceOperation } from "@/services/b4-ui/operation-trace";
import { ApiError } from "@/lib/api-error-core";

const write = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({prisma:{systemLog:{create:write}}}));
function last() { return JSON.parse(write.mock.calls.at(-1)![0].data.detail); }

it("区分被撤销的批次条目，保留可读响应，批次引用可跨审批关联", async () => {
  const data = {batch:{id:"test-batch",status:"partially_invalidated"},results:[
    {status:"executed"},{status:"invalidated",detail:"private-example"}],idempotentReplay:true};
  const response = await traceOperation("approvals.execute",{batchId:data.batch.id},async()=>Response.json(data));
  expect(await response.json()).toEqual(data);
  expect(last()).toMatchObject({stage:"partially_invalidated",outcomes:{total:2,invalidated:1,replay:true}});
  expect(last().batchRef).toEqual(last().refs.batchId);
  expect(JSON.stringify(last())).not.toContain("private-example");
});

it("检查点只记录指纹与版本，冲突保留实际错误码，诊断失败不改变结果", async () => {
  const input={jobId:"test-checkpoint",snapshot:{sessionIds:["test-scope"]}};
  await traceOperation("save_checkpoint",input,async()=>({resource:{revision:2}}));
  expect(last().revision).toBe(2);
  expect(last().refs.sessionIds).toHaveLength(64);
  expect(JSON.stringify(last())).not.toContain("test-scope");
  const error=new ApiError("test",409);
  await expect(traceOperation("save_checkpoint",input,async()=>{throw error})).rejects.toBe(error);
  expect(last()).toMatchObject({stage:"failed",errorCode:409});
  write.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
  expect(await traceOperation("test",{},async()=>42)).toBe(42);
});
