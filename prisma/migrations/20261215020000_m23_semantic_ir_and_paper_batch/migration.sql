-- AlterTable
ALTER TABLE "QuestionAsset" ADD COLUMN "derivedFromAssetId" TEXT REFERENCES "QuestionAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "QuestionAsset" ADD COLUMN "derivationMetaJson" TEXT;

-- AlterTable
ALTER TABLE "QuestionAnnotation" ADD COLUMN "questionVersionId" TEXT REFERENCES "QuestionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "PaperIntakeBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "idempotencyKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceMaterialId" TEXT NOT NULL,
    "classId" TEXT,
    "sessionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "splitCheckpointJson" TEXT NOT NULL DEFAULT '{}',
    "createdBy" TEXT NOT NULL DEFAULT 'teacher',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PaperIntakeBatch_sourceMaterialId_fkey" FOREIGN KEY ("sourceMaterialId") REFERENCES "SourceMaterial" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaperIntakeBatch_classId_fkey" FOREIGN KEY ("classId") REFERENCES "Class" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PaperIntakeBatch_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StudentPaperReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "studentId" TEXT,
    "claimedName" TEXT,
    "status" TEXT NOT NULL,
    "fileAssetId" TEXT,
    "expectedPages" INTEGER,
    "receivedPagesJson" TEXT NOT NULL DEFAULT '[]',
    "missingPagesJson" TEXT NOT NULL DEFAULT '[]',
    "issueNote" TEXT,
    "archivedResponseCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StudentPaperReceipt_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PaperIntakeBatch" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudentPaperReceipt_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentPaperReceipt_fileAssetId_fkey" FOREIGN KEY ("fileAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "QuestionAsset_derivedFromAssetId_idx" ON "QuestionAsset"("derivedFromAssetId");

-- CreateIndex
CREATE INDEX "QuestionAnnotation_questionId_questionVersionId_isActive_idx" ON "QuestionAnnotation"("questionId", "questionVersionId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "PaperIntakeBatch_idempotencyKey_key" ON "PaperIntakeBatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PaperIntakeBatch_sourceMaterialId_idx" ON "PaperIntakeBatch"("sourceMaterialId");

-- CreateIndex
CREATE INDEX "PaperIntakeBatch_classId_sessionId_idx" ON "PaperIntakeBatch"("classId", "sessionId");

-- CreateIndex
CREATE INDEX "StudentPaperReceipt_batchId_status_idx" ON "StudentPaperReceipt"("batchId", "status");

-- CreateIndex
CREATE INDEX "StudentPaperReceipt_batchId_studentId_idx" ON "StudentPaperReceipt"("batchId", "studentId");
