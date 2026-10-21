-- Preserve existing values, including historical default scores. No inference from A.
ALTER TABLE "Class" ADD COLUMN "nextLessonNumber" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Semester" ADD COLUMN "nextSchoolLessonNumber" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ClassSession" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'REGULAR';
ALTER TABLE "ClassSession" ADD COLUMN "lessonNumber" INTEGER;
ALTER TABLE "ClassSession" ADD COLUMN "displayLabel" TEXT;
ALTER TABLE "ClassSession" ADD COLUMN "disabledMetrics" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "ClassSession" ADD COLUMN "metricDescriptors" TEXT NOT NULL DEFAULT '{}';
UPDATE "ClassSession" SET "lessonNumber" = "semesterNumber";
UPDATE "Class" SET "nextLessonNumber" = COALESCE((SELECT MAX("lessonNumber") FROM "ClassSession" WHERE "classId" = "Class"."id"), 0) + 1;
UPDATE "Semester" SET "nextSchoolLessonNumber" = COALESCE((SELECT MAX("lessonNumber") FROM "ClassSession" WHERE "semesterId" = "Semester"."id" AND "classId" IS NULL), 0) + 1;
CREATE UNIQUE INDEX "ClassSession_semesterId_classId_lessonNumber_key" ON "ClassSession"("semesterId", "classId", "lessonNumber");
-- SQLite nullable composite uniqueness needs a separate whole-school scope.
CREATE UNIQUE INDEX "ClassSession_school_lessonNumber_key" ON "ClassSession"("semesterId", "lessonNumber") WHERE "classId" IS NULL;
CREATE INDEX "ClassSession_semesterId_type_date_idx" ON "ClassSession"("semesterId", "type", "date");

CREATE TABLE "ClassSessionConfigHistory" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "sessionId" TEXT NOT NULL,
 "beforeSnapshot" TEXT NOT NULL,
 "afterSnapshot" TEXT NOT NULL,
 "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "ClassSessionConfigHistory_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "ClassSessionConfigHistory_sessionId_createdAt_idx" ON "ClassSessionConfigHistory"("sessionId", "createdAt");

PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_SessionMetric" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "scoreA" REAL,
    "scoreB" INTEGER,
    "scoreC" INTEGER,
    "scoreD" INTEGER,
    "rawScore" REAL,
    "maxScore" REAL,
    "assessmentStatus" TEXT,
    "conversionRuleVersion" TEXT,
    "operator" TEXT NOT NULL,
    "sessionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SessionMetric_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SessionMetric_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_SessionMetric" ("createdAt", "date", "id", "operator", "scoreA", "scoreB", "scoreC", "scoreD", "sessionId", "studentId") SELECT "createdAt", "date", "id", "operator", "scoreA", "scoreB", "scoreC", "scoreD", "sessionId", "studentId" FROM "SessionMetric";
DROP TABLE "SessionMetric";
ALTER TABLE "new_SessionMetric" RENAME TO "SessionMetric";
CREATE UNIQUE INDEX "SessionMetric_studentId_sessionId_key" ON "SessionMetric"("studentId", "sessionId");
CREATE TABLE "new_SessionMetricHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "metricId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "scoreA" REAL,
    "scoreB" INTEGER,
    "scoreC" INTEGER,
    "scoreD" INTEGER,
    "rawScore" REAL,
    "maxScore" REAL,
    "assessmentStatus" TEXT,
    "conversionRuleVersion" TEXT,
    "sessionConfigSnapshot" TEXT,
    "operator" TEXT NOT NULL,
    "sessionId" TEXT,
    "archivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changeType" TEXT NOT NULL
);
INSERT INTO "new_SessionMetricHistory" ("archivedAt", "changeType", "date", "id", "metricId", "operator", "scoreA", "scoreB", "scoreC", "scoreD", "sessionId", "studentId") SELECT "archivedAt", "changeType", "date", "id", "metricId", "operator", "scoreA", "scoreB", "scoreC", "scoreD", "sessionId", "studentId" FROM "SessionMetricHistory";
DROP TABLE "SessionMetricHistory";
ALTER TABLE "new_SessionMetricHistory" RENAME TO "SessionMetricHistory";
CREATE INDEX "SessionMetricHistory_studentId_idx" ON "SessionMetricHistory"("studentId");
CREATE INDEX "SessionMetricHistory_metricId_idx" ON "SessionMetricHistory"("metricId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

