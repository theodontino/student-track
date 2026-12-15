-- No historical backfill. Existing unverified promises remain outside formal Credit.
ALTER TABLE "TeachingCommitment" ADD COLUMN "deliverableKind" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "recipientKind" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "promisedAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "promiseConfirmedAt" DATETIME;
ALTER TABLE "TeachingCommitment" ADD COLUMN "promiseConfirmedBy" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "promiseEvidenceRef" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "deliveryEvidenceRef" TEXT;
ALTER TABLE "TeachingCommitment" ADD COLUMN "cancelledBy" TEXT;

-- The original promise facts are immutable once teacher-confirmed.
CREATE TRIGGER teaching_commitment_confirmed_facts_immutable
BEFORE UPDATE ON "TeachingCommitment"
WHEN OLD.promiseConfirmedAt IS NOT NULL AND (
  NEW.studentId IS NOT OLD.studentId OR NEW.sourceKey IS NOT OLD.sourceKey OR
  NEW.action IS NOT OLD.action OR NEW.dueDate IS NOT OLD.dueDate OR
  NEW.faceValue IS NOT OLD.faceValue OR NEW.ruleVersion IS NOT OLD.ruleVersion OR
  NEW.deliverableKind IS NOT OLD.deliverableKind OR NEW.recipientKind IS NOT OLD.recipientKind OR
  NEW.promisedAt IS NOT OLD.promisedAt OR NEW.promiseConfirmedAt IS NOT OLD.promiseConfirmedAt OR
  NEW.promiseConfirmedBy IS NOT OLD.promiseConfirmedBy OR NEW.promiseEvidenceRef IS NOT OLD.promiseEvidenceRef
)
BEGIN SELECT RAISE(ABORT, 'immutable confirmed commitment facts'); END;
