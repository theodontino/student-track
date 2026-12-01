import { createHash } from "node:crypto";

export function draftFingerprint(draft: {
  rawText: string; parsedResult: string; reviewResult: string | null;
  status: string; kind: string; sessionCode: string | null;
}) {
  return createHash("sha256").update(JSON.stringify([
    draft.rawText, draft.parsedResult, draft.reviewResult,
    draft.status, draft.kind, draft.sessionCode,
  ])).digest("hex");
}
