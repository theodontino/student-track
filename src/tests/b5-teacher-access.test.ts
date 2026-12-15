import { scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { requireB5Actor } from "@/lib/b5-teacher-access";

describe("B5 teacher API authority", () => {
  it("fails closed without teacher proof, ignores self-declared roles, and authenticates a separate Agent", async () => {
    const secret = "example-teacher-only-secret";
    const salt = Buffer.alloc(16, 7);
    const config = {
      verifier: `scrypt-v1$${salt.toString("hex")}$${scryptSync(secret, salt, 32).toString("hex")}`,
      enabled: "1", token: "example-agent-token-".repeat(3),
    };
    const headers = (values: Record<string,string>) => new Headers(values);
    await expect(requireB5Actor(headers({}), false, config)).rejects.toThrow("教师本人");
    await expect(requireB5Actor(headers({"x-st-caller-kind":"teacher","x-st-actor-id":"teacher"}), false, config)).rejects.toThrow("教师本人");
    await expect(requireB5Actor(headers({"x-st-teacher-confirmation":"example-wrong-secret"}),false,config)).rejects.toThrow("凭据无效");
    expect(await requireB5Actor(headers({"x-st-teacher-confirmation":secret,"x-st-actor-id":"forged"}),false,config)).toEqual({role:"teacher",actorId:"local_teacher"});
    const agent = headers({authorization:`Bearer ${config.token}`,"x-st-agent-data-disclosure":"acknowledged"});
    await expect(requireB5Actor(agent,false,config)).rejects.toThrow("仅可信教师");
    expect(await requireB5Actor(agent,true,config)).toEqual({role:"agent",actorId:"local_agent"});
    await expect(requireB5Actor(agent,true,{...config,enabled:"0"})).rejects.toThrow("未启用");
    await expect(requireB5Actor(headers({authorization:`Bearer ${config.token}`}),true,config)).rejects.toThrow("风险说明");
    await expect(requireB5Actor(headers({"x-st-teacher-confirmation":secret}),false,{...config,verifier:""})).rejects.toThrow("尚未配置");
  });
});
