import { timingSafeEqual } from "node:crypto";

export function agentAccessState(authorization: string | null, configuration: { enabled?: string; token?: string } = {
  enabled: process.env.STUDENT_TRACK_AGENT_ENABLED,
  token: process.env.STUDENT_TRACK_AGENT_TOKEN,
}) {
  if (configuration.enabled !== "1" || !configuration.token || configuration.token.length < 32) return "disabled" as const;
  const supplied = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBytes = Buffer.from(configuration.token);
  const suppliedBytes = Buffer.from(supplied);
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes)
    ? "allowed" as const
    : "unauthorized" as const;
}
