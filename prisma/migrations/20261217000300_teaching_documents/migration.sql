CREATE TABLE "TeachingDocument" (
 "id" TEXT NOT NULL PRIMARY KEY, "sha256" TEXT NOT NULL, "kind" TEXT NOT NULL, "title" TEXT NOT NULL,
 "originalAssetId" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "TeachingDocument_sha256_kind_key" ON "TeachingDocument"("sha256","kind");
CREATE TABLE "TeachingSection" (
 "id" TEXT NOT NULL PRIMARY KEY, "documentId" TEXT NOT NULL,"ordinal" INTEGER NOT NULL,
 "locator" TEXT NOT NULL,"originalText" TEXT NOT NULL,
 FOREIGN KEY ("documentId") REFERENCES "TeachingDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TeachingSection_documentId_ordinal_key" ON "TeachingSection"("documentId","ordinal");
CREATE TABLE "TeachingSectionRevision" (
 "id" TEXT NOT NULL PRIMARY KEY,"sectionId" TEXT NOT NULL,"revision" INTEGER NOT NULL,
 "title" TEXT NOT NULL,"body" TEXT NOT NULL,"depth" INTEGER NOT NULL,"status" TEXT NOT NULL,
 "tagsJson" TEXT NOT NULL,"questionsJson" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY ("sectionId") REFERENCES "TeachingSection"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TeachingSectionRevision_sectionId_revision_key" ON "TeachingSectionRevision"("sectionId","revision");
