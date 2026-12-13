-- CreateTable
CREATE TABLE "FeedbackTextRevision" (
    "itemId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "reviewMode" TEXT NOT NULL,
    "finalText" TEXT NOT NULL,
    "finalTextHash" TEXT,
    "status" TEXT NOT NULL,
    "savedAt" DATETIME NOT NULL,

    PRIMARY KEY ("itemId", "revision"),
    CONSTRAINT "FeedbackTextRevision_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "FeedbackPlanItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FeedbackRecordingReview" (
    "itemId" TEXT NOT NULL,
    "recordingId" TEXT NOT NULL,
    "itemRevision" INTEGER NOT NULL,
    "recordingUpdatedAt" DATETIME NOT NULL,
    "decision" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("itemId", "recordingId", "itemRevision", "recordingUpdatedAt"),
    CONSTRAINT "FeedbackRecordingReview_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "FeedbackPlanItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "FeedbackRecordingReview_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "SessionRecording" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);


ALTER TABLE "StepElementEncounter" ADD COLUMN "teacherRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "StepElementEncounter" ADD COLUMN "teacherEditHistory" TEXT NOT NULL DEFAULT '[]';
