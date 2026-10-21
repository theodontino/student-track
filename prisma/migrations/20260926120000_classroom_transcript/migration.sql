ALTER TABLE "ClassSession" ADD COLUMN "transcriptFactsSnapshot" TEXT;
ALTER TABLE "Event" ADD COLUMN "transcriptDraftId" TEXT;
ALTER TABLE "Event" ADD COLUMN "transcriptCandidateId" TEXT;
CREATE UNIQUE INDEX "Event_transcriptDraftId_transcriptCandidateId_key" ON "Event"("transcriptDraftId", "transcriptCandidateId");
