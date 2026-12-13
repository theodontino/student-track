-- CreateTable
CREATE TABLE "QuestionAsset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assetKind" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" TEXT NOT NULL,
    "relativeLocator" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SourceMaterial" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sha256" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "fileAssetId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "pageCount" INTEGER NOT NULL,
    "usageScope" TEXT NOT NULL DEFAULT 'private_teaching',
    "originNote" TEXT,
    "pagesJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SourceMaterial_fileAssetId_fkey" FOREIGN KEY ("fileAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QuestionCaptureDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "materialId" TEXT NOT NULL,
    "questionNo" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "candidateJson" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QuestionCaptureDraft_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "SourceMaterial" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Question" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "subject" TEXT NOT NULL DEFAULT 'chemistry',
    "level" TEXT NOT NULL DEFAULT 'L0',
    "currentVersionId" TEXT,
    "parentQuestionId" TEXT,
    "analysisStatus" TEXT NOT NULL DEFAULT 'complete',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Question_parentQuestionId_fkey" FOREIGN KEY ("parentQuestionId") REFERENCES "Question" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QuestionSourceAppearance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "materialId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "locatorFingerprint" TEXT NOT NULL,
    "questionNo" TEXT NOT NULL,
    "sectionTitle" TEXT,
    "pageStart" INTEGER NOT NULL,
    "pageEnd" INTEGER NOT NULL,
    "hasCrossPage" BOOLEAN NOT NULL DEFAULT false,
    "hasSharedStem" BOOLEAN NOT NULL DEFAULT false,
    "regionsJson" TEXT NOT NULL DEFAULT '[]',
    "maxScore" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuestionSourceAppearance_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "SourceMaterial" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionSourceAppearance_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QuestionVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "questionId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "changeKind" TEXT NOT NULL,
    "sharedStemText" TEXT,
    "stemText" TEXT NOT NULL,
    "optionsJson" TEXT NOT NULL DEFAULT '[]',
    "answerText" TEXT,
    "analysisText" TEXT,
    "analysisStatus" TEXT NOT NULL DEFAULT 'complete',
    "originalImageAssetId" TEXT,
    "diagramAssetIdsJson" TEXT NOT NULL DEFAULT '[]',
    "createdBy" TEXT NOT NULL,
    "changeNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuestionVersion_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionVersion_originalImageAssetId_fkey" FOREIGN KEY ("originalImageAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QuestionAnnotation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "questionId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "description" TEXT,
    "evidence" TEXT,
    "targetPart" TEXT,
    "source" TEXT NOT NULL,
    "supersedesId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuestionAnnotation_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionAnnotation_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "QuestionAnnotation" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StudentQuestionResponse" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "idempotencyKey" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "questionVersionId" TEXT NOT NULL,
    "sourceAppearanceId" TEXT,
    "studentId" TEXT NOT NULL,
    "classId" TEXT,
    "sessionId" TEXT,
    "occurredAt" TEXT NOT NULL,
    "submissionStatus" TEXT NOT NULL,
    "assistLevel" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "initialAnswerText" TEXT,
    "initialImageAssetId" TEXT,
    "initialLocatorJson" TEXT,
    "promptsJson" TEXT NOT NULL DEFAULT '[]',
    "revisedAnswerText" TEXT,
    "revisedImageAssetId" TEXT,
    "score" REAL,
    "maxScore" REAL,
    "aiDiagnosisJson" TEXT,
    "teacherComment" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StudentQuestionResponse_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_questionVersionId_fkey" FOREIGN KEY ("questionVersionId") REFERENCES "QuestionVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_sourceAppearanceId_fkey" FOREIGN KEY ("sourceAppearanceId") REFERENCES "QuestionSourceAppearance" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_classId_fkey" FOREIGN KEY ("classId") REFERENCES "Class" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_initialImageAssetId_fkey" FOREIGN KEY ("initialImageAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentQuestionResponse_revisedImageAssetId_fkey" FOREIGN KEY ("revisedImageAssetId") REFERENCES "QuestionAsset" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LessonQuestionShortlistItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "targetSessionId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "pinnedVersionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'shortlisted',
    "selectionReason" TEXT,
    "selectionSourceRef" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LessonQuestionShortlistItem_targetSessionId_fkey" FOREIGN KEY ("targetSessionId") REFERENCES "ClassSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "LessonQuestionShortlistItem_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LessonQuestionShortlistItem_pinnedVersionId_fkey" FOREIGN KEY ("pinnedVersionId") REFERENCES "QuestionVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QuestionUsageRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "questionId" TEXT NOT NULL,
    "questionVersionId" TEXT,
    "sessionId" TEXT,
    "usageKind" TEXT NOT NULL,
    "occurredAt" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QuestionUsageRecord_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionUsageRecord_questionVersionId_fkey" FOREIGN KEY ("questionVersionId") REFERENCES "QuestionVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "QuestionUsageRecord_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReportSelectionSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reportKind" TEXT NOT NULL,
    "filtersJson" TEXT NOT NULL,
    "selectedIdsJson" TEXT NOT NULL,
    "denominatorMode" TEXT NOT NULL,
    "dataFingerprint" TEXT NOT NULL,
    "snapshotSummaryJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "QuestionAsset_sha256_key" ON "QuestionAsset"("sha256");

-- CreateIndex
CREATE INDEX "QuestionAsset_assetKind_createdAt_idx" ON "QuestionAsset"("assetKind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourceMaterial_sha256_key" ON "SourceMaterial"("sha256");

-- CreateIndex
CREATE INDEX "SourceMaterial_sourceKind_createdAt_idx" ON "SourceMaterial"("sourceKind", "createdAt");

-- CreateIndex
CREATE INDEX "SourceMaterial_fileAssetId_idx" ON "SourceMaterial"("fileAssetId");

-- CreateIndex
CREATE INDEX "QuestionCaptureDraft_materialId_status_idx" ON "QuestionCaptureDraft"("materialId", "status");

-- CreateIndex
CREATE INDEX "QuestionCaptureDraft_status_updatedAt_idx" ON "QuestionCaptureDraft"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "Question_subject_level_idx" ON "Question"("subject", "level");

-- CreateIndex
CREATE INDEX "Question_parentQuestionId_idx" ON "Question"("parentQuestionId");

-- CreateIndex
CREATE INDEX "Question_currentVersionId_idx" ON "Question"("currentVersionId");

-- CreateIndex
CREATE INDEX "QuestionSourceAppearance_questionId_idx" ON "QuestionSourceAppearance"("questionId");

-- CreateIndex
CREATE INDEX "QuestionSourceAppearance_materialId_questionNo_idx" ON "QuestionSourceAppearance"("materialId", "questionNo");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionSourceAppearance_materialId_locatorFingerprint_key" ON "QuestionSourceAppearance"("materialId", "locatorFingerprint");

-- CreateIndex
CREATE INDEX "QuestionVersion_originalImageAssetId_idx" ON "QuestionVersion"("originalImageAssetId");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionVersion_questionId_versionNumber_key" ON "QuestionVersion"("questionId", "versionNumber");

-- CreateIndex
CREATE INDEX "QuestionAnnotation_questionId_isActive_idx" ON "QuestionAnnotation"("questionId", "isActive");

-- CreateIndex
CREATE INDEX "QuestionAnnotation_dimension_tag_isActive_idx" ON "QuestionAnnotation"("dimension", "tag", "isActive");

-- CreateIndex
CREATE INDEX "QuestionAnnotation_supersedesId_idx" ON "QuestionAnnotation"("supersedesId");

-- CreateIndex
CREATE UNIQUE INDEX "StudentQuestionResponse_idempotencyKey_key" ON "StudentQuestionResponse"("idempotencyKey");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_questionId_questionVersionId_idx" ON "StudentQuestionResponse"("questionId", "questionVersionId");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_studentId_occurredAt_idx" ON "StudentQuestionResponse"("studentId", "occurredAt");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_classId_sessionId_idx" ON "StudentQuestionResponse"("classId", "sessionId");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_sessionId_questionId_idx" ON "StudentQuestionResponse"("sessionId", "questionId");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_classification_idx" ON "StudentQuestionResponse"("classification");

-- CreateIndex
CREATE INDEX "StudentQuestionResponse_sourceAppearanceId_idx" ON "StudentQuestionResponse"("sourceAppearanceId");

-- CreateIndex
CREATE INDEX "LessonQuestionShortlistItem_targetSessionId_status_idx" ON "LessonQuestionShortlistItem"("targetSessionId", "status");

-- CreateIndex
CREATE INDEX "LessonQuestionShortlistItem_questionId_idx" ON "LessonQuestionShortlistItem"("questionId");

-- CreateIndex
CREATE INDEX "LessonQuestionShortlistItem_pinnedVersionId_idx" ON "LessonQuestionShortlistItem"("pinnedVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "LessonQuestionShortlistItem_targetSessionId_questionId_key" ON "LessonQuestionShortlistItem"("targetSessionId", "questionId");

-- CreateIndex
CREATE INDEX "QuestionUsageRecord_questionId_occurredAt_idx" ON "QuestionUsageRecord"("questionId", "occurredAt");

-- CreateIndex
CREATE INDEX "QuestionUsageRecord_sessionId_usageKind_idx" ON "QuestionUsageRecord"("sessionId", "usageKind");

-- CreateIndex
CREATE INDEX "QuestionUsageRecord_questionVersionId_idx" ON "QuestionUsageRecord"("questionVersionId");

-- CreateIndex
CREATE INDEX "ReportSelectionSnapshot_reportKind_createdAt_idx" ON "ReportSelectionSnapshot"("reportKind", "createdAt");

-- CreateIndex
CREATE INDEX "ReportSelectionSnapshot_dataFingerprint_idx" ON "ReportSelectionSnapshot"("dataFingerprint");

