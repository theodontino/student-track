CREATE TABLE "School" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "region" TEXT NOT NULL
);
CREATE UNIQUE INDEX "School_region_name_key" ON "School"("region","name");
CREATE TABLE "StudentSchoolIdentity" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "schoolId" TEXT NOT NULL,
  "grade" TEXT NOT NULL,
  "administrativeClass" TEXT NOT NULL,
  "effectiveFrom" TEXT NOT NULL,
  "effectiveThrough" TEXT NOT NULL,
  "evidenceRef" TEXT NOT NULL,
  "confirmedBy" TEXT NOT NULL,
  "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK ("effectiveFrom" <= "effectiveThrough")
);
CREATE INDEX "StudentSchoolIdentity_studentId_effectiveFrom_effectiveThrough_idx"
  ON "StudentSchoolIdentity"("studentId","effectiveFrom","effectiveThrough");
CREATE TRIGGER school_identity_no_overlap BEFORE INSERT ON StudentSchoolIdentity
WHEN EXISTS (SELECT 1 FROM StudentSchoolIdentity i WHERE i.studentId=NEW.studentId
  AND i.effectiveFrom<=NEW.effectiveThrough AND i.effectiveThrough>=NEW.effectiveFrom)
BEGIN SELECT RAISE(ABORT,'overlapping school identity'); END;
CREATE TRIGGER school_identity_immutable BEFORE UPDATE ON StudentSchoolIdentity
BEGIN SELECT RAISE(ABORT,'immutable school identity'); END;
CREATE TABLE "SchoolExamResult" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "identityId" TEXT NOT NULL,
  "examKey" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "examDate" TEXT NOT NULL,
  "examType" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "cohortScope" TEXT,
  "cohortKey" TEXT,
  "rankConvention" TEXT,
  "rank" INTEGER,
  "participantCount" INTEGER,
  "rawScore" REAL,
  "rawMaxScore" REAL,
  "assignedScore" REAL,
  "assignedMaxScore" REAL,
  "evidenceRef" TEXT NOT NULL,
  "confirmedBy" TEXT NOT NULL,
  "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("identityId") REFERENCES "StudentSchoolIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK (revision >= 1),
  CHECK (status IN ('confirmed','revoked')),
  CHECK ((rank IS NULL AND participantCount IS NULL AND cohortScope IS NULL AND cohortKey IS NULL AND rankConvention IS NULL)
    OR (rank IS NOT NULL AND participantCount IS NOT NULL AND rank BETWEEN 1 AND participantCount AND participantCount>1
      AND cohortScope IS NOT NULL AND cohortScope IN ('school_grade','administrative_class','documented_external_cohort')
      AND cohortKey IS NOT NULL AND rankConvention IS NOT NULL)),
  CHECK ((rawScore IS NULL AND rawMaxScore IS NULL) OR (rawScore IS NOT NULL AND rawMaxScore IS NOT NULL
    AND rawMaxScore>0 AND rawScore BETWEEN 0 AND rawMaxScore)),
  CHECK ((assignedScore IS NULL AND assignedMaxScore IS NULL) OR (assignedScore IS NOT NULL AND assignedMaxScore IS NOT NULL
    AND assignedMaxScore>0 AND assignedScore BETWEEN 0 AND assignedMaxScore))
);
CREATE UNIQUE INDEX "SchoolExamResult_studentId_examKey_revision_key"
  ON "SchoolExamResult"("studentId","examKey","revision");
CREATE INDEX "SchoolExamResult_studentId_confirmedAt_idx" ON "SchoolExamResult"("studentId","confirmedAt");
CREATE TRIGGER school_exam_subject_guard BEFORE INSERT ON SchoolExamResult
WHEN NOT EXISTS (SELECT 1 FROM StudentSchoolIdentity i WHERE i.id=NEW.identityId AND i.studentId=NEW.studentId
  AND NEW.examDate BETWEEN i.effectiveFrom AND i.effectiveThrough)
 OR NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM SchoolExamResult
    WHERE studentId=NEW.studentId AND examKey=NEW.examKey),1)
BEGIN SELECT RAISE(ABORT,'invalid school exam subject or revision'); END;
CREATE TRIGGER school_exam_immutable BEFORE UPDATE ON SchoolExamResult
BEGIN SELECT RAISE(ABORT,'immutable school exam revision'); END;
CREATE TABLE "EvaluationOpportunityWindow" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "studentId" TEXT NOT NULL,
  "dimension" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "semesterId" TEXT NOT NULL,
  "classId" TEXT NOT NULL,
  "from" TEXT NOT NULL,
  "through" TEXT NOT NULL,
  "manifestJson" TEXT NOT NULL,
  "scopeFingerprint" TEXT NOT NULL,
  "evidenceRef" TEXT NOT NULL,
  "confirmedBy" TEXT NOT NULL,
  "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CHECK (dimension IN ('ability','relationship')),
  CHECK (revision>=1 AND status IN ('confirmed','revoked') AND "from"<="through"),
  CHECK (json_valid(manifestJson) AND json_type(manifestJson)='array'),
  CHECK (length(scopeFingerprint)=64 AND scopeFingerprint NOT GLOB '*[^a-f0-9]*')
);
CREATE UNIQUE INDEX "EvaluationOpportunityWindow_studentId_dimension_revision_key"
  ON "EvaluationOpportunityWindow"("studentId","dimension","revision");
CREATE INDEX "EvaluationOpportunityWindow_studentId_dimension_confirmedAt_idx"
  ON "EvaluationOpportunityWindow"("studentId","dimension","confirmedAt");
CREATE TRIGGER opportunity_window_chain BEFORE INSERT ON EvaluationOpportunityWindow
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM EvaluationOpportunityWindow
  WHERE studentId=NEW.studentId AND dimension=NEW.dimension),1)
BEGIN SELECT RAISE(ABORT,'invalid opportunity window revision'); END;
CREATE TRIGGER opportunity_window_immutable BEFORE UPDATE ON EvaluationOpportunityWindow
BEGIN SELECT RAISE(ABORT,'immutable opportunity window revision'); END;
