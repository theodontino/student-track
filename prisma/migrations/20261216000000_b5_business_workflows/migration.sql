-- CreateTable
CREATE TABLE "RenewalCycle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "semesterId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startsOn" TEXT NOT NULL,
    "endsOn" TEXT NOT NULL,
    "targetCount" INTEGER NOT NULL,
    "scopeJson" TEXT NOT NULL,
    "rosterFingerprint" TEXT NOT NULL,
    "confirmedBy" TEXT NOT NULL,
    "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "RenewalRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cycleId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "included" BOOLEAN NOT NULL,
    "intent" TEXT NOT NULL,
    "paymentStatus" TEXT NOT NULL,
    "intentRef" TEXT,
    "paymentRef" TEXT,
    "changeReason" TEXT NOT NULL,
    "confirmedBy" TEXT NOT NULL,
    "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RenewalRecord_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "RenewalCycle" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RenewalRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TeachingWorkRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workKey" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "semesterId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "dueAt" DATETIME,
    "actualStart" DATETIME,
    "actualEnd" DATETIME,
    "executionRef" TEXT,
    "reviewRef" TEXT,
    "outcome" TEXT,
    "changeReason" TEXT NOT NULL,
    "actorKind" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "recordedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeachingWorkRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "RenewalCycle_requestKey_key" ON "RenewalCycle"("requestKey");

-- CreateIndex
CREATE INDEX "RenewalCycle_semesterId_confirmedAt_idx" ON "RenewalCycle"("semesterId", "confirmedAt");

-- CreateIndex
CREATE INDEX "RenewalRecord_cycleId_revision_idx" ON "RenewalRecord"("cycleId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "RenewalRecord_cycleId_studentId_revision_key" ON "RenewalRecord"("cycleId", "studentId", "revision");

-- CreateIndex
CREATE INDEX "TeachingWorkRecord_semesterId_studentId_recordedAt_idx" ON "TeachingWorkRecord"("semesterId", "studentId", "recordedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TeachingWorkRecord_workKey_revision_key" ON "TeachingWorkRecord"("workKey", "revision");


-- No historical backfill. Each change is a new revision.
CREATE TRIGGER renewal_cycle_immutable BEFORE UPDATE ON RenewalCycle
BEGIN SELECT RAISE(ABORT,'immutable renewal cycle'); END;
CREATE TRIGGER renewal_record_immutable BEFORE UPDATE ON RenewalRecord
BEGIN SELECT RAISE(ABORT,'immutable renewal revision'); END;
CREATE TRIGGER renewal_record_chain BEFORE INSERT ON RenewalRecord
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM RenewalRecord WHERE cycleId=NEW.cycleId AND studentId=NEW.studentId),1)
 OR NEW.intent NOT IN ('unknown','considering','intends_to_renew','does_not_intend')
 OR NEW.paymentStatus NOT IN ('unknown','not_paid','confirmed_paid','refunded')
 OR (NEW.intent!='unknown' AND (NEW.intentRef IS NULL OR length(trim(NEW.intentRef))=0))
 OR (NEW.paymentStatus!='unknown' AND (NEW.paymentRef IS NULL OR length(trim(NEW.paymentRef))=0))
 OR (NEW.included=0 AND NEW.paymentStatus='confirmed_paid')
 OR EXISTS (SELECT 1 FROM RenewalRecord WHERE cycleId=NEW.cycleId AND studentId=NEW.studentId AND classId!=NEW.classId)
BEGIN SELECT RAISE(ABORT,'invalid renewal revision'); END;
CREATE TRIGGER teaching_work_immutable BEFORE UPDATE ON TeachingWorkRecord
BEGIN SELECT RAISE(ABORT,'immutable teaching work revision'); END;
CREATE TRIGGER teaching_work_chain BEFORE INSERT ON TeachingWorkRecord
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM TeachingWorkRecord WHERE workKey=NEW.workKey),1)
 OR NEW.kind NOT IN ('independent_teaching','intervention')
 OR NEW.status NOT IN ('candidate','planned','in_progress','awaiting_review','closed','cancelled')
 OR (NEW.actorKind!='teacher' AND NOT (NEW.actorKind='agent' AND NEW.status='candidate' AND NEW.revision=1))
 OR EXISTS (SELECT 1 FROM TeachingWorkRecord WHERE workKey=NEW.workKey AND
     (semesterId!=NEW.semesterId OR studentId!=NEW.studentId OR kind!=NEW.kind))
BEGIN SELECT RAISE(ABORT,'invalid teaching work revision'); END;

CREATE TABLE "RenewalTargetRevision" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "cycleId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "targetCount" INTEGER NOT NULL CHECK ("targetCount">=0),
  "reason" TEXT NOT NULL,
  "confirmedBy" TEXT NOT NULL,
  "confirmedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("cycleId") REFERENCES "RenewalCycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "RenewalTargetRevision_cycleId_revision_key" ON "RenewalTargetRevision"("cycleId","revision");
CREATE TRIGGER renewal_target_immutable BEFORE UPDATE ON RenewalTargetRevision
BEGIN SELECT RAISE(ABORT,'immutable renewal target revision'); END;
CREATE TRIGGER renewal_target_chain BEFORE INSERT ON RenewalTargetRevision
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM RenewalTargetRevision WHERE cycleId=NEW.cycleId),1)
BEGIN SELECT RAISE(ABORT,'invalid renewal target revision'); END;
