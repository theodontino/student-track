-- CreateTable
CREATE TABLE "SavedReportView" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "reportKind" TEXT NOT NULL,
    "viewMode" TEXT NOT NULL,
    "filtersJson" TEXT NOT NULL,
    "denominatorMode" TEXT NOT NULL DEFAULT 'submitted',
    "selectionSnapshotId" TEXT,
    "frozenSnapshotJson" TEXT,
    "dataFingerprint" TEXT,
    "snapshotTakenAt" DATETIME,
    "createdBy" TEXT NOT NULL DEFAULT 'teacher',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SavedReportView_selectionSnapshotId_fkey" FOREIGN KEY ("selectionSnapshotId") REFERENCES "ReportSelectionSnapshot" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "SavedReportView_reportKind_viewMode_createdAt_idx" ON "SavedReportView"("reportKind", "viewMode", "createdAt");

-- CreateIndex
CREATE INDEX "SavedReportView_selectionSnapshotId_idx" ON "SavedReportView"("selectionSnapshotId");
