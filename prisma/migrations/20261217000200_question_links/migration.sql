CREATE TABLE "QuestionResearchLink" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL, "leftKey" TEXT NOT NULL, "rightKey" TEXT NOT NULL,
  "revision" INTEGER NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true, "note" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "QuestionResearchLink_kind_leftKey_rightKey_revision_key" ON "QuestionResearchLink"("kind","leftKey","rightKey","revision");
CREATE INDEX "QuestionResearchLink_leftKey_idx" ON "QuestionResearchLink"("leftKey");
CREATE INDEX "QuestionResearchLink_rightKey_idx" ON "QuestionResearchLink"("rightKey");
