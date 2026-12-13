-- CreateTable
CREATE TABLE "RecordingTranscript" (
    "recordingId" TEXT NOT NULL PRIMARY KEY,
    "transcript" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecordingTranscript_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "SessionRecording" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TeachingCommitment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceKey" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "dueDate" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeachingCommitment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CommitmentMilestone" (
    "commitmentId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("commitmentId", "stage"),
    CONSTRAINT "CommitmentMilestone_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "TeachingCommitment" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentCheckpoint" (
    "jobId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "snapshot" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("jobId", "revision")
);

-- CreateTable
CREATE TABLE "StepCardAssignment" (
    "sessionId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "studentId" TEXT,
    "cardId" TEXT NOT NULL,
    "atomicNumber" INTEGER NOT NULL,
    "assignedAt" TEXT NOT NULL,
    "replacedAt" TEXT,
    "returnedAt" TEXT,
    "issuedAt" TEXT,
    "sourceRevision" INTEGER NOT NULL,

    PRIMARY KEY ("sessionId", "assignmentId"),
    CONSTRAINT "StepCardAssignment_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RewardEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "ruleSnapshot" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "reversalOf" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RewardEntry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

ALTER TABLE "StepElementEncounter" ADD COLUMN "assignmentId" TEXT;
ALTER TABLE "StepElementEncounter" ADD COLUMN "sourceRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "StepElementEncounter" ADD COLUMN "segmentIndex" INTEGER;
ALTER TABLE "StepElementEncounter" ADD COLUMN "segmentOffsetMs" INTEGER;
ALTER TABLE "StepElementEncounter" ADD COLUMN "deletedAt" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "TeachingCommitment_sourceKey_key" ON "TeachingCommitment"("sourceKey");

-- CreateIndex
CREATE INDEX "TeachingCommitment_studentId_dueDate_idx" ON "TeachingCommitment"("studentId", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "AgentCheckpoint_jobId_requestKey_key" ON "AgentCheckpoint"("jobId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "RewardEntry_reversalOf_key" ON "RewardEntry"("reversalOf");

-- CreateIndex
CREATE UNIQUE INDEX "RewardEntry_studentId_period_sourceKey_key" ON "RewardEntry"("studentId", "period", "sourceKey");
