-- AlterTable
ALTER TABLE "Event" ADD COLUMN "recordingId" TEXT;
ALTER TABLE "Event" ADD COLUMN "audioOffsetMs" INTEGER;

-- AlterTable
ALTER TABLE "StepBridgeTransfer" ADD COLUMN "channel" TEXT NOT NULL DEFAULT 'ios_nearby';
ALTER TABLE "StepBridgeTransfer" ADD COLUMN "bundleSha256" TEXT;

-- CreateTable
CREATE TABLE "StepElementEncounter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "studentId" TEXT,
    "studentNumber" TEXT,
    "studentName" TEXT,
    "stepSessionId" TEXT,
    "transferId" TEXT,
    "encounterId" TEXT NOT NULL,
    "elementNumber" INTEGER NOT NULL,
    "elementSymbol" TEXT NOT NULL,
    "elementName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "cardUid" TEXT,
    "occurredAt" TEXT NOT NULL,
    "recordingId" TEXT,
    "audioOffsetMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StepElementEncounter_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StepElementEncounter_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StepElementEncounter_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "SessionRecording" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "StepElementEncounter_sessionId_encounterId_key" ON "StepElementEncounter"("sessionId", "encounterId");

-- CreateIndex
CREATE INDEX "StepElementEncounter_sessionId_occurredAt_idx" ON "StepElementEncounter"("sessionId", "occurredAt");

-- CreateIndex
CREATE INDEX "StepElementEncounter_studentId_createdAt_idx" ON "StepElementEncounter"("studentId", "createdAt");
