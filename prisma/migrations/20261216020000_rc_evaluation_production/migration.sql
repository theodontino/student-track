ALTER TABLE "EventAssessment" ADD COLUMN "productionJson" TEXT;
ALTER TABLE "EventAssessment" ADD COLUMN "effectiveReason" TEXT;
CREATE TRIGGER assessment_production_immutable BEFORE UPDATE OF productionJson ON EventAssessment
BEGIN SELECT RAISE(ABORT,'immutable production provenance'); END;
CREATE TRIGGER assessment_effective_reason_immutable BEFORE UPDATE OF effectiveReason ON EventAssessment
WHEN OLD.status!='pending' OR NEW.status!='effective'
BEGIN SELECT RAISE(ABORT,'immutable effective reason'); END;
CREATE TABLE "ScoringRuleActivationHistory" (
  "id" TEXT NOT NULL PRIMARY KEY,"scopeKey" TEXT NOT NULL,"rulesId" TEXT NOT NULL,
  "activatedBy" TEXT NOT NULL,"activatedAt" DATETIME NOT NULL,"note" TEXT,
  FOREIGN KEY ("rulesId") REFERENCES "ScoringRuleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "ScoringRuleActivationHistory_scopeKey_activatedAt_idx" ON "ScoringRuleActivationHistory"("scopeKey","activatedAt");
-- Existing activation is a real known point, not a fabricated earlier timeline.
INSERT INTO ScoringRuleActivationHistory SELECT 'legacy:'||id,scopeKey,rulesId,activatedBy,activatedAt,note FROM ScoringRuleActivation;
CREATE TRIGGER activation_history_insert AFTER INSERT ON ScoringRuleActivation BEGIN
 INSERT INTO ScoringRuleActivationHistory VALUES(lower(hex(randomblob(16))),NEW.scopeKey,NEW.rulesId,NEW.activatedBy,NEW.activatedAt,NEW.note);
END;
CREATE TRIGGER activation_history_update AFTER UPDATE ON ScoringRuleActivation BEGIN
 INSERT INTO ScoringRuleActivationHistory VALUES(lower(hex(randomblob(16))),NEW.scopeKey,NEW.rulesId,NEW.activatedBy,NEW.activatedAt,NEW.note);
END;
CREATE TRIGGER activation_history_immutable BEFORE UPDATE ON ScoringRuleActivationHistory
BEGIN SELECT RAISE(ABORT,'immutable activation history'); END;
CREATE TABLE "EvaluationEpisodeLink" (
  "id" TEXT NOT NULL PRIMARY KEY,"studentId" TEXT NOT NULL,"groupKey" TEXT NOT NULL,"revision" INTEGER NOT NULL,
  "status" TEXT NOT NULL CHECK(status IN ('confirmed','distinct','revoked')),"canonicalKey" TEXT NOT NULL,"membersJson" TEXT NOT NULL CHECK(json_valid(membersJson)),"invalidated" BOOLEAN NOT NULL DEFAULT false,
  "evidenceRef" TEXT NOT NULL,"confirmedBy" TEXT NOT NULL,"confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EvaluationEpisodeLink_studentId_groupKey_revision_key" ON "EvaluationEpisodeLink"("studentId","groupKey","revision");
CREATE INDEX "EvaluationEpisodeLink_studentId_confirmedAt_idx" ON "EvaluationEpisodeLink"("studentId","confirmedAt");
CREATE TRIGGER episode_link_immutable BEFORE UPDATE OF id,studentId,groupKey,revision,status,canonicalKey,membersJson,evidenceRef,confirmedBy,confirmedAt ON EvaluationEpisodeLink
BEGIN SELECT RAISE(ABORT,'immutable episode identity revision'); END;
CREATE TABLE "CommunicationAssessment" (
  "id" TEXT NOT NULL PRIMARY KEY,"studentId" TEXT NOT NULL,"communicationId" TEXT NOT NULL,"rulesId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,"status" TEXT NOT NULL CHECK(status IN ('confirmed','revoked')),"grade" INTEGER CHECK(grade BETWEEN -5 AND 5),"invalidated" BOOLEAN NOT NULL DEFAULT false,
  "sourceHash" TEXT NOT NULL,"evidenceRef" TEXT NOT NULL,"confirmedBy" TEXT NOT NULL,"confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("communicationId") REFERENCES "Communication"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("rulesId") REFERENCES "ScoringRuleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CommunicationAssessment_communicationId_rulesId_revision_key" ON "CommunicationAssessment"("communicationId","rulesId","revision");
CREATE INDEX "CommunicationAssessment_studentId_rulesId_confirmedAt_idx" ON "CommunicationAssessment"("studentId","rulesId","confirmedAt");
CREATE TRIGGER communication_assessment_immutable BEFORE UPDATE OF id,studentId,communicationId,rulesId,revision,status,grade,sourceHash,evidenceRef,confirmedBy,confirmedAt ON CommunicationAssessment
BEGIN SELECT RAISE(ABORT,'immutable communication assessment'); END;

CREATE TRIGGER episode_link_invalidation_guard BEFORE UPDATE OF invalidated ON EvaluationEpisodeLink
WHEN OLD.invalidated!=0 OR NEW.invalidated!=1
BEGIN SELECT RAISE(ABORT,'episode invalidation is irreversible'); END;
CREATE TRIGGER communication_assessment_invalidation_guard BEFORE UPDATE OF invalidated ON CommunicationAssessment
WHEN OLD.invalidated!=0 OR NEW.invalidated!=1
BEGIN SELECT RAISE(ABORT,'communication invalidation is irreversible'); END;
CREATE TRIGGER communication_assessment_subject BEFORE INSERT ON CommunicationAssessment
WHEN NOT EXISTS(SELECT 1 FROM Communication WHERE id=NEW.communicationId AND studentId=NEW.studentId)
 OR NEW.revision!=COALESCE((SELECT MAX(revision)+1 FROM CommunicationAssessment WHERE communicationId=NEW.communicationId AND rulesId=NEW.rulesId),1)
BEGIN SELECT RAISE(ABORT,'invalid communication assessment subject or revision'); END;
CREATE TRIGGER episode_link_revision_chain BEFORE INSERT ON EvaluationEpisodeLink
WHEN NEW.revision!=COALESCE((SELECT MAX(revision)+1 FROM EvaluationEpisodeLink WHERE studentId=NEW.studentId AND groupKey=NEW.groupKey),1)
BEGIN SELECT RAISE(ABORT,'invalid episode link revision'); END;

CREATE TRIGGER episode_link_event_update AFTER UPDATE ON Event
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='event:'||OLD.id);
END;

CREATE TRIGGER episode_link_event_delete AFTER DELETE ON Event
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='event:'||OLD.id);
END;

CREATE TRIGGER episode_link_question_response_update AFTER UPDATE ON StudentQuestionResponse
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='question_response:'||OLD.id);
END;

CREATE TRIGGER episode_link_question_response_delete AFTER DELETE ON StudentQuestionResponse
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='question_response:'||OLD.id);
END;

CREATE TRIGGER episode_link_communication_update AFTER UPDATE ON Communication
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='communication:'||OLD.id);
 UPDATE CommunicationAssessment SET invalidated=1 WHERE communicationId=OLD.id AND invalidated=0;
END;

CREATE TRIGGER episode_link_communication_delete AFTER DELETE ON Communication
BEGIN
 UPDATE EvaluationEpisodeLink SET invalidated=1 WHERE studentId=OLD.studentId AND invalidated=0 AND EXISTS(
 SELECT 1 FROM json_each(membersJson) j WHERE json_extract(j.value,'$.key')='communication:'||OLD.id);
END;

CREATE TABLE "OpportunityWindowInvalidation" (
 "windowId" TEXT NOT NULL PRIMARY KEY,"invalidatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"reason" TEXT NOT NULL,
 FOREIGN KEY ("windowId") REFERENCES "EvaluationOpportunityWindow"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TRIGGER observation_event_update AFTER UPDATE ON Event
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='event:'||OLD.id
 );
END;

CREATE TRIGGER observation_event_delete AFTER DELETE ON Event
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='event:'||OLD.id
 );
END;

CREATE TRIGGER observation_question_response_update AFTER UPDATE ON StudentQuestionResponse
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='question_response:'||OLD.id
 );
END;

CREATE TRIGGER observation_question_response_delete AFTER DELETE ON StudentQuestionResponse
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='question_response:'||OLD.id
 );
END;

CREATE TRIGGER observation_communication_update AFTER UPDATE ON Communication
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='communication:'||OLD.id
 );
END;

CREATE TRIGGER observation_communication_delete AFTER DELETE ON Communication
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'source_changed' FROM EvaluationOpportunityWindow w
 WHERE w.studentId=OLD.studentId AND w.status='confirmed' AND EXISTS(
   SELECT 1 FROM json_each(w.manifestJson) entry,json_each(json_extract(entry.value,'$.episodeKeys')) k
   WHERE k.value='communication:'||OLD.id
 );
END;

CREATE TRIGGER observation_session_scope_change AFTER UPDATE OF classId,semesterId,date ON ClassSession
WHEN OLD.classId IS NOT NEW.classId OR OLD.semesterId<>NEW.semesterId OR OLD.date<>NEW.date
BEGIN
 INSERT OR IGNORE INTO OpportunityWindowInvalidation(windowId,reason)
 SELECT w.id,'session_scope_changed' FROM EvaluationOpportunityWindow w WHERE w.status='confirmed' AND EXISTS(
  SELECT 1 FROM json_each(w.manifestJson) entry WHERE json_extract(entry.value,'$.sessionId')=OLD.id);
END;
