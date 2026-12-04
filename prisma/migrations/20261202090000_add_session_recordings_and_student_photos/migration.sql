-- CreateTable
CREATE TABLE "SessionRecording" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL DEFAULT 'step',
    "sourceSessionId" TEXT,
    "transferId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'receiving',
    "totalSegments" INTEGER NOT NULL,
    "receivedSegments" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" INTEGER NOT NULL DEFAULT 0,
    "manifestSha256" TEXT,
    "diarizeTaskIds" TEXT NOT NULL DEFAULT '[]',
    "transcriptDraftId" TEXT,
    "processingErrorCode" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME,
    CONSTRAINT "SessionRecording_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SessionRecording_transcriptDraftId_fkey" FOREIGN KEY ("transcriptDraftId") REFERENCES "DraftRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SessionRecordingSegment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recordingId" TEXT NOT NULL,
    "segmentIndex" INTEGER NOT NULL,
    "startedOffsetMs" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "relativeLocator" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SessionRecordingSegment_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "SessionRecording" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StudentPhoto" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" TEXT NOT NULL,
    "relativeLocator" TEXT NOT NULL,
    "avatarSha256" TEXT NOT NULL,
    "avatarRelativeLocator" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "reviewedAt" DATETIME,
    "deletedAt" DATETIME,
    CONSTRAINT "StudentPhoto_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SessionRecording_transcriptDraftId_key" ON "SessionRecording"("transcriptDraftId");
CREATE UNIQUE INDEX "SessionRecording_sourceType_transferId_revision_key" ON "SessionRecording"("sourceType", "transferId", "revision");
CREATE INDEX "SessionRecording_sessionId_createdAt_idx" ON "SessionRecording"("sessionId", "createdAt");
CREATE INDEX "SessionRecording_status_updatedAt_idx" ON "SessionRecording"("status", "updatedAt");
CREATE UNIQUE INDEX "SessionRecordingSegment_recordingId_segmentIndex_key" ON "SessionRecordingSegment"("recordingId", "segmentIndex");
CREATE INDEX "SessionRecordingSegment_recordingId_sha256_idx" ON "SessionRecordingSegment"("recordingId", "sha256");
CREATE UNIQUE INDEX "StudentPhoto_studentId_sha256_key" ON "StudentPhoto"("studentId", "sha256");
CREATE INDEX "StudentPhoto_studentId_status_createdAt_idx" ON "StudentPhoto"("studentId", "status", "createdAt");
CREATE INDEX "StudentPhoto_sha256_idx" ON "StudentPhoto"("sha256");
