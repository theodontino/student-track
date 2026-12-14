-- AlterTable
ALTER TABLE "LessonQuestionShortlistItem" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "LessonQuestionShortlistItem_targetSessionId_status_sortOrder_idx" ON "LessonQuestionShortlistItem"("targetSessionId", "status", "sortOrder");
