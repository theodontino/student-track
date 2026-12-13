-- AlterTable
ALTER TABLE "StudentQuestionResponse" ADD COLUMN "requestHash" TEXT;

-- CreateTable
CREATE TABLE "RewardSettlement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "classId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "ruleSnapshot" TEXT NOT NULL,
    "previewHash" TEXT NOT NULL,
    "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "RewardEntry" ADD COLUMN "settlementId" TEXT REFERENCES "RewardSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RewardEntry" ADD COLUMN "sourceEventId" TEXT;
CREATE UNIQUE INDEX "RewardEntry_sourceEventId_key" ON "RewardEntry"("sourceEventId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardSettlement_previewHash_key" ON "RewardSettlement"("previewHash");

-- CreateIndex
CREATE UNIQUE INDEX "RewardSettlement_classId_period_key" ON "RewardSettlement"("classId", "period");
