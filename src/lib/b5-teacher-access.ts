import { scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { agentAccessState } from "@/lib/agent-access";
import { ServiceError } from "@/services/service-error";

const derive = promisify(scrypt);
export const TEACHER_CONFIRMATION_HEADER = "x-st-teacher-confirmation";

/**
 * API principal boundary, not OS process isolation. The teacher keeps the
 * secret outside the Agent environment; only a salted verifier is configured.
 * Local processes with arbitrary filesystem/DB access remain in the OS trust boundary.
 */
export async function requireB5Actor(headers: Headers, allowAgent = false,
  config = { verifier: process.env.STUDENT_TRACK_TEACHER_CONFIRMATION_VERIFIER,
    enabled: process.env.STUDENT_TRACK_AGENT_ENABLED, token: process.env.STUDENT_TRACK_AGENT_TOKEN }) {
  const authorization = headers.get("authorization");
  if (authorization || headers.get("x-st-caller-kind")?.trim() === "agent") {
    if (!allowAgent) throw new ServiceError("仅可信教师本人可确认此操作", 403);
    if (agentAccessState(authorization, config) !== "allowed")
      throw new ServiceError("Agent 入口未启用或凭据无效", 403);
    if (headers.get("x-st-agent-data-disclosure") !== "acknowledged")
      throw new ServiceError("Agent 尚未声明已完成数据外发风险说明", 400);
    return { role: "agent" as const, actorId: "local_agent" };
  }
  const parts = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(config.verifier ?? "");
  if (!parts) throw new ServiceError("正式教师写入口尚未配置确认凭据", 403);
  const secret = headers.get(TEACHER_CONFIRMATION_HEADER);
  if (!secret || secret.length < 12 || secret.length > 512)
    throw new ServiceError("需要教师本人输入确认凭据", 403);
  const digest = await derive(secret, Buffer.from(parts[1]!, "hex"), 32) as Buffer;
  if (!timingSafeEqual(digest, Buffer.from(parts[2]!, "hex")))
    throw new ServiceError("教师确认凭据无效", 403);
  return { role: "teacher" as const, actorId: "local_teacher" };
}
