-- SQLite requires rebuilding the table to widen the batch discriminator.
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
CREATE TABLE "TeachingDecision" (
 "id" TEXT NOT NULL PRIMARY KEY, "kind" TEXT NOT NULL, "scopeKey" TEXT NOT NULL,
 "revision" INTEGER NOT NULL, "factsJson" TEXT NOT NULL, "batchId" TEXT NOT NULL,
 "approvedBy" TEXT NOT NULL, "approvedAt" DATETIME NOT NULL, "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "TeachingDecision_kind_scopeKey_revision_key" ON "TeachingDecision"("kind","scopeKey","revision");
CREATE INDEX "TeachingDecision_batchId_idx" ON "TeachingDecision"("batchId");
CREATE TABLE "next_ApprovalBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "batchHash" TEXT NOT NULL,
    "frozenItemsJson" TEXT NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'frozen',
    "requiresHumanSend" BOOLEAN NOT NULL DEFAULT false,
    "noSendOnly" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "frozenBy" TEXT NOT NULL,
    "frozenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" DATETIME,
    "rejectedBy" TEXT,
    "rejectedAt" DATETIME,
    "rejectionReason" TEXT,
    "executionKey" TEXT,
    "executedBy" TEXT,
    "executedAt" DATETIME,
    "executionResultJson" TEXT,
    CHECK (batchType IN ('assessment_publish','credit_settlement','element_reset','wcg_prefill','external_send','scheduled_reset','feedback_approval','intervention','teaching_decision')),
    CHECK (status IN ('frozen','approved','rejected','executed','partially_invalidated')),
    CHECK (length(batchHash) = 64 AND batchHash NOT GLOB '*[^a-f0-9]*'),
    CHECK (json_valid(frozenItemsJson) AND json_type(frozenItemsJson) = 'array'),
    CHECK (itemCount >= 1)
);
INSERT INTO "next_ApprovalBatch" SELECT * FROM "ApprovalBatch";
DROP TABLE "ApprovalBatch";
ALTER TABLE "next_ApprovalBatch" RENAME TO "ApprovalBatch";
CREATE UNIQUE INDEX "ApprovalBatch_executionKey_key" ON "ApprovalBatch"("executionKey");
CREATE INDEX "ApprovalBatch_batchType_status_frozenAt_idx" ON "ApprovalBatch"("batchType", "status", "frozenAt");
CREATE TRIGGER approval_batch_frozen_content_immutable BEFORE UPDATE OF
  id, batchType, title, batchHash, frozenItemsJson, itemCount, requiresHumanSend, noSendOnly,
  createdBy, frozenBy, frozenAt ON ApprovalBatch
BEGIN
  SELECT RAISE(ABORT, 'immutable frozen approval batch');
END;

CREATE TRIGGER approval_batch_no_delete BEFORE DELETE ON ApprovalBatch
BEGIN
  SELECT RAISE(ABORT, 'immutable frozen approval batch');
END;
CREATE TEMP TABLE "_check_approval_fk" (n INTEGER CHECK(n=0));
INSERT INTO "_check_approval_fk" SELECT count(*) FROM pragma_foreign_key_check;
DROP TABLE "_check_approval_fk";
COMMIT;
PRAGMA foreign_keys=ON;
