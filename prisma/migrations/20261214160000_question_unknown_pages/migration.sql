PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
CREATE TABLE "new_SourceMaterial" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sha256" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "fileAssetId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "pageCount" INTEGER,
    "usageScope" TEXT NOT NULL DEFAULT 'private_teaching',
    "originNote" TEXT,
    "pagesJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SourceMaterial_fileAssetId_fkey" FOREIGN KEY ("fileAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_SourceMaterial" ("id", "sha256", "title", "sourceKind", "fileAssetId", "mimeType", "pageCount", "usageScope", "originNote", "pagesJson", "createdAt") SELECT "id", "sha256", "title", "sourceKind", "fileAssetId", "mimeType", "pageCount", "usageScope", "originNote", "pagesJson", "createdAt" FROM "SourceMaterial";
DROP TABLE "SourceMaterial";
ALTER TABLE "new_SourceMaterial" RENAME TO "SourceMaterial";
CREATE UNIQUE INDEX "SourceMaterial_sha256_key" ON "SourceMaterial"("sha256");
CREATE INDEX "SourceMaterial_sourceKind_createdAt_idx" ON "SourceMaterial"("sourceKind", "createdAt");
CREATE INDEX "SourceMaterial_fileAssetId_idx" ON "SourceMaterial"("fileAssetId");
CREATE TABLE "new_QuestionSourceAppearance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "materialId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "locatorFingerprint" TEXT NOT NULL,
    "questionNo" TEXT NOT NULL,
    "sectionTitle" TEXT,
    "pageStart" INTEGER,
    "pageEnd" INTEGER,
    "hasCrossPage" BOOLEAN NOT NULL DEFAULT false,
    "hasSharedStem" BOOLEAN NOT NULL DEFAULT false,
    "regionsJson" TEXT NOT NULL DEFAULT '[]',
    "maxScore" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuestionSourceAppearance_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "SourceMaterial" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionSourceAppearance_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_QuestionSourceAppearance" ("id", "materialId", "questionId", "locatorFingerprint", "questionNo", "sectionTitle", "pageStart", "pageEnd", "hasCrossPage", "hasSharedStem", "regionsJson", "maxScore", "createdAt") SELECT "id", "materialId", "questionId", "locatorFingerprint", "questionNo", "sectionTitle", "pageStart", "pageEnd", "hasCrossPage", "hasSharedStem", "regionsJson", "maxScore", "createdAt" FROM "QuestionSourceAppearance";
DROP TABLE "QuestionSourceAppearance";
ALTER TABLE "new_QuestionSourceAppearance" RENAME TO "QuestionSourceAppearance";
CREATE INDEX "QuestionSourceAppearance_questionId_idx" ON "QuestionSourceAppearance"("questionId");
CREATE INDEX "QuestionSourceAppearance_materialId_questionNo_idx" ON "QuestionSourceAppearance"("materialId", "questionNo");
CREATE UNIQUE INDEX "QuestionSourceAppearance_materialId_locatorFingerprint_key" ON "QuestionSourceAppearance"("materialId", "locatorFingerprint");
COMMIT;
PRAGMA foreign_keys=ON;
