import { createHash } from "node:crypto";

export function groupLessonLinkFingerprint(sessionId: string, link: {
  groupLessonId: string;
  syncStatus: string;
  differenceSummary: string | null;
  comparable: boolean;
  updatedAt: Date;
} | null) {
  const fields = link
    ? [sessionId, link.groupLessonId, link.syncStatus, link.differenceSummary, link.comparable, link.updatedAt.toISOString()]
    : [sessionId, null];
  return createHash("sha256").update(JSON.stringify(["group-lesson-link", ...fields])).digest("hex");
}
