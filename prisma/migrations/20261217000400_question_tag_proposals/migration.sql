CREATE TABLE "QuestionTagProposal" (
 "id" TEXT NOT NULL PRIMARY KEY, "batch" TEXT NOT NULL,
 "questionId" TEXT NOT NULL, "versionId" TEXT NOT NULL,
 "dimension" TEXT NOT NULL, "tag" TEXT NOT NULL, "part" TEXT,
 "evidence" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'pending',
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "reviewedAt" DATETIME, "acceptedTag" TEXT, "annotationId" TEXT
);
CREATE INDEX "QuestionTagProposal_status_createdAt_idx" ON "QuestionTagProposal"("status","createdAt");
CREATE INDEX "QuestionTagProposal_batch_idx" ON "QuestionTagProposal"("batch");
