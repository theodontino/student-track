import { createHash } from "node:crypto";
import { sessionConfigSnapshot, type SessionSemantics } from "@/lib/session-semantics";

export function sessionConfigFingerprint(session: SessionSemantics) {
  return createHash("sha256").update(JSON.stringify(sessionConfigSnapshot(session))).digest("hex");
}
