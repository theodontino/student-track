CREATE TABLE "ExamAttribution" (
  "id" TEXT NOT NULL PRIMARY KEY, "appearanceId" TEXT NOT NULL, "revision" INTEGER NOT NULL,
  "versionId" TEXT NOT NULL, "paperKey" TEXT NOT NULL, "school" TEXT NOT NULL, "district" TEXT NOT NULL,
  "year" INTEGER NOT NULL, "kind" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExamAttribution_appearanceId_fkey" FOREIGN KEY ("appearanceId") REFERENCES "QuestionSourceAppearance" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ExamAttribution_appearanceId_revision_key" ON "ExamAttribution"("appearanceId","revision");
CREATE INDEX "ExamAttribution_district_year_kind_school_idx" ON "ExamAttribution"("district","year","kind","school");
CREATE TABLE "QuestionConcept" (
  "id" TEXT NOT NULL PRIMARY KEY, "dimension" TEXT NOT NULL, "tag" TEXT NOT NULL,
  "definition" TEXT NOT NULL, "aliasesJson" TEXT NOT NULL, "revision" INTEGER NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "QuestionConcept_dimension_tag_revision_key" ON "QuestionConcept"("dimension","tag","revision");
