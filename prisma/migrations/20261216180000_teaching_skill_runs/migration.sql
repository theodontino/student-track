CREATE TABLE "TeachingSkillRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "requestKey" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "semesterId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "recordJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "TeachingSkillRun_requestKey_key" ON "TeachingSkillRun"("requestKey");
CREATE INDEX "TeachingSkillRun_semesterId_classId_updatedAt_idx" ON "TeachingSkillRun"("semesterId","classId","updatedAt");
