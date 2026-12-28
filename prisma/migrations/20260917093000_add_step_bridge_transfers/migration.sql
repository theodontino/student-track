-- CreateTable
CREATE TABLE "StepBridgeTransfer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "direction" TEXT NOT NULL,
    "pairId" TEXT,
    "transferId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "stepSessionId" TEXT,
    "sessionId" TEXT NOT NULL,
    "presetSnapshot" TEXT,
    "draftId" TEXT,
    "status" TEXT NOT NULL,
    "resultCode" TEXT,
    "studentCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "committedAt" DATETIME,
    CONSTRAINT "StepBridgeTransfer_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StepBridgeTransfer_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "DraftRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "StepBridgeTransfer_draftId_key" ON "StepBridgeTransfer"("draftId");

-- CreateIndex
CREATE UNIQUE INDEX "StepBridgeTransfer_direction_transferId_revision_key" ON "StepBridgeTransfer"("direction", "transferId", "revision");

-- CreateIndex
CREATE INDEX "StepBridgeTransfer_direction_status_createdAt_idx" ON "StepBridgeTransfer"("direction", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StepBridgeTransfer_stepSessionId_revision_idx" ON "StepBridgeTransfer"("stepSessionId", "revision");

-- CreateIndex
CREATE INDEX "StepBridgeTransfer_sessionId_createdAt_idx" ON "StepBridgeTransfer"("sessionId", "createdAt");

-- AlterTable
ALTER TABLE "Event" ADD COLUMN "stepBridgeSessionId" TEXT;
ALTER TABLE "Event" ADD COLUMN "stepBridgeRevision" INTEGER;

-- CreateIndex
CREATE INDEX "Event_sessionId_stepBridgeSessionId_idx" ON "Event"("sessionId", "stepBridgeSessionId");
