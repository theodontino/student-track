-- AlterTable: TeachingCommitment (single source of truth for B1-04 & B5 credit commitments)
ALTER TABLE "TeachingCommitment" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "TeachingCommitment" ADD COLUMN "faceValue" INTEGER;
ALTER TABLE "TeachingCommitment" ADD COLUMN "ruleVersion" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "effectiveDueAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "renegotiationHistoryJson" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "TeachingCommitment" ADD COLUMN "deliveredAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "confirmedAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "confirmedBy" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "cancelledAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "cancelReason" TEXT;

CREATE INDEX "TeachingCommitment_studentId_status_idx" ON "TeachingCommitment"("studentId", "status");

-- CreateTable: ScoringRuleActivation
CREATE TABLE "ScoringRuleActivation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scopeKey" TEXT NOT NULL,
    "rulesId" TEXT NOT NULL,
    "activatedBy" TEXT NOT NULL,
    "activatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    CONSTRAINT "ScoringRuleActivation_rulesId_fkey" FOREIGN KEY ("rulesId") REFERENCES "ScoringRuleVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ScoringRuleActivation_scopeKey_key" ON "ScoringRuleActivation"("scopeKey");

-- CreateTable: ApprovalBatch
CREATE TABLE "ApprovalBatch" (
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
    CHECK (batchType IN ('assessment_publish','credit_settlement','element_reset','wcg_prefill','external_send')),
    CHECK (status IN ('frozen','approved','rejected','executed','partially_invalidated')),
    CHECK (length(batchHash) = 64 AND batchHash NOT GLOB '*[^a-f0-9]*'),
    CHECK (json_valid(frozenItemsJson) AND json_type(frozenItemsJson) = 'array'),
    CHECK (itemCount >= 1)
);
CREATE UNIQUE INDEX "ApprovalBatch_executionKey_key" ON "ApprovalBatch"("executionKey");
CREATE INDEX "ApprovalBatch_batchType_status_frozenAt_idx" ON "ApprovalBatch"("batchType", "status", "frozenAt");

-- CreateTable: CreditLedgerEntry (append-only immutable ledger; corrections via reversalOfId)
CREATE TABLE "CreditLedgerEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "commitmentId" TEXT,
    "entryKind" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "faceValue" INTEGER,
    "ruleVersion" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "reversalOfId" TEXT,
    "occurredAt" DATETIME NOT NULL,
    "confirmedBy" TEXT NOT NULL,
    "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "approvalBatchId" TEXT,
    CONSTRAINT "CreditLedgerEntry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CreditLedgerEntry_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "TeachingCommitment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CreditLedgerEntry_approvalBatchId_fkey" FOREIGN KEY ("approvalBatchId") REFERENCES "ApprovalBatch" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CreditLedgerEntry_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "CreditLedgerEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK (entryKind IN ('delivery_settlement','manual_adjustment','reversal')),
    CHECK (delta <> 0)
);
CREATE UNIQUE INDEX "CreditLedgerEntry_idempotencyKey_key" ON "CreditLedgerEntry"("idempotencyKey");
CREATE UNIQUE INDEX "CreditLedgerEntry_reversalOfId_key" ON "CreditLedgerEntry"("reversalOfId");
CREATE INDEX "CreditLedgerEntry_studentId_occurredAt_idx" ON "CreditLedgerEntry"("studentId", "occurredAt");
CREATE INDEX "CreditLedgerEntry_commitmentId_idx" ON "CreditLedgerEntry"("commitmentId");

-- CreateTable: ElementResetExecution (append-only immutable reset ledger)
CREATE TABLE "ElementResetExecution" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "quarterKey" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "cutoffAt" DATETIME NOT NULL,
    "completedAt" DATETIME NOT NULL,
    "configHash" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "authorizedBy" TEXT NOT NULL,
    "authorizedAt" DATETIME NOT NULL,
    "approvalBatchId" TEXT,
    CONSTRAINT "ElementResetExecution_approvalBatchId_fkey" FOREIGN KEY ("approvalBatchId") REFERENCES "ApprovalBatch" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK (mode IN ('manual_confirm','preauthorized_auto')),
    CHECK (length(configHash) = 64 AND configHash NOT GLOB '*[^a-f0-9]*'),
    CHECK (length(previewHash) = 64 AND previewHash NOT GLOB '*[^a-f0-9]*')
);
CREATE UNIQUE INDEX "ElementResetExecution_idempotencyKey_key" ON "ElementResetExecution"("idempotencyKey");
CREATE UNIQUE INDEX "ElementResetExecution_quarterKey_nodeId_scopeKey_key" ON "ElementResetExecution"("quarterKey", "nodeId", "scopeKey");

-- CreateTable: ElementResetStudentEntry (append-only immutable per-student reset entry)
CREATE TABLE "ElementResetStudentEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "executionId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "entryKind" TEXT NOT NULL,
    "balanceBefore" INTEGER NOT NULL,
    "clearedAmount" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reversalOfId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ElementResetStudentEntry_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "ElementResetExecution" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ElementResetStudentEntry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ElementResetStudentEntry_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "ElementResetStudentEntry" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CHECK (entryKind IN ('reset_clear','zero_balance_complete','late_entry_reversal'))
);
CREATE UNIQUE INDEX "ElementResetStudentEntry_reversalOfId_key" ON "ElementResetStudentEntry"("reversalOfId");
CREATE UNIQUE INDEX "ElementResetStudentEntry_idempotencyKey_key" ON "ElementResetStudentEntry"("idempotencyKey");
CREATE INDEX "ElementResetStudentEntry_studentId_createdAt_idx" ON "ElementResetStudentEntry"("studentId", "createdAt");
CREATE INDEX "ElementResetStudentEntry_executionId_studentId_idx" ON "ElementResetStudentEntry"("executionId", "studentId");

-- CreateTable: WorkspaceDashboardTile
CREATE TABLE "WorkspaceDashboardTile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerKey" TEXT NOT NULL DEFAULT 'local_teacher',
    "tabIndex" INTEGER NOT NULL DEFAULT 0,
    "slotIndex" INTEGER NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 1,
    "height" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "queryId" TEXT NOT NULL,
    "scopeParamsJson" TEXT NOT NULL,
    "savedViewId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WorkspaceDashboardTile_savedViewId_fkey" FOREIGN KEY ("savedViewId") REFERENCES "SavedReportView" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CHECK (tabIndex >= 0),
    CHECK (slotIndex BETWEEN 0 AND 3),
    CHECK (width IN (1, 2) AND height IN (1, 2))
);
CREATE INDEX "WorkspaceDashboardTile_ownerKey_tabIndex_slotIndex_idx" ON "WorkspaceDashboardTile"("ownerKey", "tabIndex", "slotIndex");

-- CreateTable: WorkspaceOutlinerPreference
CREATE TABLE "WorkspaceOutlinerPreference" (
    "ownerKey" TEXT NOT NULL PRIMARY KEY,
    "prefsJson" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- Ledger immutability & frozen batch guards
CREATE TRIGGER credit_ledger_immutable_update BEFORE UPDATE ON CreditLedgerEntry
BEGIN
  SELECT RAISE(ABORT, 'immutable credit ledger');
END;

CREATE TRIGGER credit_ledger_immutable_delete BEFORE DELETE ON CreditLedgerEntry
BEGIN
  SELECT RAISE(ABORT, 'immutable credit ledger');
END;

CREATE TRIGGER element_reset_exec_immutable_update BEFORE UPDATE ON ElementResetExecution
BEGIN
  SELECT RAISE(ABORT, 'immutable element reset ledger');
END;

CREATE TRIGGER element_reset_exec_immutable_delete BEFORE DELETE ON ElementResetExecution
BEGIN
  SELECT RAISE(ABORT, 'immutable element reset ledger');
END;

CREATE TRIGGER element_reset_entry_immutable_update BEFORE UPDATE ON ElementResetStudentEntry
BEGIN
  SELECT RAISE(ABORT, 'immutable element reset ledger');
END;

CREATE TRIGGER element_reset_entry_immutable_delete BEFORE DELETE ON ElementResetStudentEntry
BEGIN
  SELECT RAISE(ABORT, 'immutable element reset ledger');
END;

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
