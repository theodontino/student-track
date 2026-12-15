-- CreateTable
CREATE TABLE "ScoringRuleVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "version" TEXT NOT NULL,
    "algorithmVersion" TEXT NOT NULL,
    "configJson" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (length(trim(version)) > 0 AND length(trim(algorithmVersion)) > 0),
    CHECK (json_valid(configJson) AND json_type(configJson) = 'object'),
    CHECK (length(contentHash) = 64 AND contentHash NOT GLOB '*[^a-f0-9]*')
);

-- CreateTable
CREATE TABLE "EventAssessment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "episodeKey" TEXT NOT NULL,
    "eventId" TEXT,
    "responseId" TEXT,
    "sourceHash" TEXT NOT NULL,
    "sourceVersion" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "rulesId" TEXT NOT NULL,
    "rubricVersion" TEXT NOT NULL,
    "signedGrade" INTEGER,
    "baseWeight" REAL NOT NULL DEFAULT 1,
    "proposedMultiplier" REAL,
    "effectiveMultiplier" REAL,
    "assessorKind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "supersedesId" TEXT,
    "previousRevision" INTEGER,
    "createdAt" BIGINT NOT NULL,
    "effectiveAt" BIGINT,
    "revokedAt" BIGINT,
    "rejectedAt" BIGINT,
    "approvalRef" TEXT,
    "closureRef" TEXT,
    "invalidated" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "EventAssessment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "EventAssessment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "EventAssessment_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "StudentQuestionResponse" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "EventAssessment_rulesId_fkey" FOREIGN KEY ("rulesId") REFERENCES "ScoringRuleVersion" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "EventAssessment_supersedesId_studentId_episodeKey_dimension_rulesId_previousRevision_fkey" FOREIGN KEY ("supersedesId", "studentId", "episodeKey", "dimension", "rulesId", "previousRevision") REFERENCES "EventAssessment" ("id", "studentId", "episodeKey", "dimension", "rulesId", "revision") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED,
    CHECK ((eventId IS NOT NULL AND responseId IS NULL AND episodeKey = 'event:' || eventId)
        OR (eventId IS NULL AND responseId IS NOT NULL AND episodeKey = 'question_response:' || responseId)),
    CHECK (length(sourceHash) = 64 AND sourceHash NOT GLOB '*[^a-f0-9]*'),
    CHECK (length(trim(sourceVersion)) > 0 AND length(trim(rubricVersion)) > 0),
    CHECK (dimension IN ('initiative','compliance','internal','ability','relationship','external')),
    CHECK (assessorKind IN ('simulation','agent') AND invalidated IN (0,1)),
    CHECK (typeof(revision) = 'integer' AND revision BETWEEN 1 AND 2147483647),
    CHECK ((revision = 1 AND supersedesId IS NULL AND previousRevision IS NULL)
        OR (revision > 1 AND supersedesId IS NOT NULL AND previousRevision IS NOT NULL AND previousRevision = revision - 1)),
    CHECK (signedGrade IS NULL OR (typeof(signedGrade) = 'integer' AND signedGrade BETWEEN -5 AND 5)),
    CHECK (baseWeight BETWEEN 0 AND 1.7976931348623157e308),
    CHECK (proposedMultiplier IS NULL OR proposedMultiplier BETWEEN 0 AND 1.7976931348623157e308),
    CHECK (effectiveMultiplier IS NULL OR (effectiveAt IS NOT NULL AND effectiveMultiplier BETWEEN 0 AND 1.7976931348623157e308)),
    CHECK (typeof(createdAt) = 'integer' AND createdAt >= 0),
    CHECK (effectiveAt IS NULL OR (typeof(effectiveAt) = 'integer' AND effectiveAt >= createdAt)),
    CHECK (rejectedAt IS NULL OR (typeof(rejectedAt) = 'integer' AND rejectedAt >= createdAt)),
    CHECK (revokedAt IS NULL OR (typeof(revokedAt) = 'integer' AND effectiveAt IS NOT NULL AND revokedAt > effectiveAt)),
    CHECK ((effectiveAt IS NULL AND approvalRef IS NULL) OR
           (effectiveAt IS NOT NULL AND approvalRef IS NOT NULL AND length(trim(approvalRef)) > 0)),
    CHECK ((status IN ('pending','effective') AND closureRef IS NULL) OR
           (status IN ('revoked','rejected') AND closureRef IS NOT NULL AND length(trim(closureRef)) > 0)),
    CHECK ((status = 'pending' AND effectiveAt IS NULL AND rejectedAt IS NULL AND revokedAt IS NULL)
        OR (status = 'effective' AND effectiveAt IS NOT NULL AND rejectedAt IS NULL AND revokedAt IS NULL)
        OR (status = 'revoked' AND effectiveAt IS NOT NULL AND rejectedAt IS NULL AND revokedAt IS NOT NULL)
        OR (status = 'rejected' AND effectiveAt IS NULL AND rejectedAt IS NOT NULL AND revokedAt IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "ScoringRuleVersion_version_key" ON "ScoringRuleVersion"("version");

-- CreateIndex
CREATE INDEX "assessment_projection" ON "EventAssessment"("studentId", "dimension", "rulesId", "effectiveAt");

-- CreateIndex
CREATE INDEX "EventAssessment_eventId_idx" ON "EventAssessment"("eventId");

-- CreateIndex
CREATE INDEX "EventAssessment_responseId_idx" ON "EventAssessment"("responseId");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_revision" ON "EventAssessment"("studentId", "episodeKey", "dimension", "rulesId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_chain" ON "EventAssessment"("id", "studentId", "episodeKey", "dimension", "rulesId", "revision");

CREATE UNIQUE INDEX assessment_effective ON EventAssessment(studentId, episodeKey, dimension, rulesId)
WHERE status = 'effective';

CREATE TRIGGER assessment_rules_immutable BEFORE UPDATE ON ScoringRuleVersion
BEGIN
  SELECT RAISE(ABORT, 'immutable scoring rules');
END;

CREATE TRIGGER assessment_rules_retained BEFORE DELETE ON ScoringRuleVersion
BEGIN
  SELECT RAISE(ABORT, 'immutable scoring rules');
END;

CREATE TRIGGER assessment_rules_no_replace BEFORE INSERT ON ScoringRuleVersion
WHEN EXISTS (SELECT 1 FROM ScoringRuleVersion WHERE id = NEW.id OR version = NEW.version)
BEGIN
  SELECT RAISE(ABORT, 'duplicate scoring rules');
END;

CREATE TRIGGER assessment_candidate BEFORE INSERT ON EventAssessment
BEGIN
  SELECT RAISE(ABORT, 'expected a new candidate') WHERE NEW.status <> 'pending' OR NEW.invalidated <> 0
    OR EXISTS (SELECT 1 FROM EventAssessment WHERE id = NEW.id OR
      (studentId = NEW.studentId AND episodeKey = NEW.episodeKey AND dimension = NEW.dimension
       AND rulesId = NEW.rulesId AND revision = NEW.revision));
  SELECT RAISE(ABORT, 'source subject mismatch') WHERE
    (NEW.eventId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM Event WHERE id = NEW.eventId AND studentId = NEW.studentId))
    OR (NEW.responseId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM StudentQuestionResponse WHERE id = NEW.responseId AND studentId = NEW.studentId));
  SELECT RAISE(ABORT, 'invalid predecessor') WHERE NEW.revision > 1 AND NOT EXISTS (
    SELECT 1 FROM EventAssessment WHERE id = NEW.supersedesId AND studentId = NEW.studentId
      AND episodeKey = NEW.episodeKey AND dimension = NEW.dimension AND rulesId = NEW.rulesId
      AND revision = NEW.previousRevision AND createdAt <= NEW.createdAt);
END;

CREATE TRIGGER assessment_content_immutable BEFORE UPDATE OF
  id, studentId, episodeKey, eventId, responseId, sourceHash, sourceVersion, dimension, revision,
  rulesId, rubricVersion, signedGrade, baseWeight, proposedMultiplier, assessorKind, supersedesId,
  previousRevision, createdAt ON EventAssessment
BEGIN
  SELECT RAISE(ABORT, 'immutable candidate');
END;

CREATE TRIGGER assessment_transition BEFORE UPDATE ON EventAssessment
BEGIN
  SELECT RAISE(ABORT, 'invalid assessment transition') WHERE NOT (
    (OLD.invalidated = 0 AND NEW.invalidated = 1 AND NEW.status = OLD.status
      AND NEW.approvalRef IS OLD.approvalRef AND NEW.closureRef IS OLD.closureRef
      AND NEW.effectiveAt IS OLD.effectiveAt AND NEW.effectiveMultiplier IS OLD.effectiveMultiplier
      AND NEW.rejectedAt IS OLD.rejectedAt AND NEW.revokedAt IS OLD.revokedAt)
    OR (OLD.invalidated = NEW.invalidated AND OLD.status = 'pending'
      AND (NEW.status = 'rejected' OR (NEW.status = 'effective' AND NEW.invalidated = 0)))
    OR (OLD.invalidated = NEW.invalidated AND OLD.status = 'effective' AND NEW.status = 'revoked'
      AND NEW.effectiveAt IS OLD.effectiveAt AND NEW.approvalRef IS OLD.approvalRef
      AND NEW.effectiveMultiplier IS OLD.effectiveMultiplier));
  SELECT RAISE(ABORT, 'overlapping or obsolete assessment') WHERE OLD.status = 'pending' AND NEW.status = 'effective'
    AND EXISTS (SELECT 1 FROM EventAssessment WHERE studentId = NEW.studentId AND episodeKey = NEW.episodeKey
      AND dimension = NEW.dimension AND rulesId = NEW.rulesId
      AND (revision > NEW.revision OR revokedAt > NEW.effectiveAt));
END;

-- Invalidate even if a later edit restores the original text. Physical deletion uses the source FKs.
CREATE TRIGGER assessment_event_drift AFTER UPDATE ON Event
BEGIN
  UPDATE EventAssessment SET invalidated = 1 WHERE eventId = OLD.id AND invalidated = 0;
END;

CREATE TRIGGER assessment_response_drift AFTER UPDATE ON StudentQuestionResponse
BEGIN
  UPDATE EventAssessment SET invalidated = 1 WHERE responseId = OLD.id AND invalidated = 0;
END;

-- A recycled scope is not an approval to reuse an older assessment when restored.
CREATE TRIGGER assessment_session_drift AFTER UPDATE OF classId, semesterId, date ON ClassSession
WHEN OLD.classId IS NOT NEW.classId OR OLD.semesterId <> NEW.semesterId OR OLD.date <> NEW.date
BEGIN
  UPDATE EventAssessment SET invalidated = 1 WHERE invalidated = 0 AND (
    eventId IN (SELECT id FROM Event WHERE sessionId = OLD.id)
    OR responseId IN (SELECT id FROM StudentQuestionResponse WHERE sessionId = OLD.id));
END;

CREATE TRIGGER assessment_class_recycled AFTER UPDATE OF deletedAt, semesterId ON Class
WHEN NEW.deletedAt IS NOT NULL OR NEW.semesterId <> OLD.semesterId
BEGIN
  UPDATE EventAssessment SET invalidated = 1 WHERE invalidated = 0 AND (
    eventId IN (SELECT e.id FROM Event e JOIN ClassSession s ON s.id = e.sessionId WHERE s.classId = OLD.id)
    OR responseId IN (SELECT id FROM StudentQuestionResponse WHERE classId = OLD.id));
END;

CREATE TRIGGER assessment_semester_recycled AFTER UPDATE OF deletedAt ON Semester
WHEN NEW.deletedAt IS NOT NULL
BEGIN
  UPDATE EventAssessment SET invalidated = 1 WHERE invalidated = 0 AND (
    eventId IN (SELECT e.id FROM Event e JOIN ClassSession s ON s.id = e.sessionId WHERE s.semesterId = OLD.id)
    OR responseId IN (SELECT r.id FROM StudentQuestionResponse r JOIN Class c ON c.id = r.classId WHERE c.semesterId = OLD.id));
END;
