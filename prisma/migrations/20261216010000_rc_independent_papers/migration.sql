-- CreateTable
CREATE TABLE "QuestionBasketRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "basketKey" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "selectionJson" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "ownerKey" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "QuestionBasketItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "basketRevisionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "questionId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "versionHash" TEXT NOT NULL,
    "sourceRefsJson" TEXT NOT NULL,
    CONSTRAINT "QuestionBasketItem_basketRevisionId_fkey" FOREIGN KEY ("basketRevisionId") REFERENCES "QuestionBasketRevision" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "QuestionBasketItem_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "QuestionBasketItem_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "QuestionVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PaperSetRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paperKey" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "basketRevisionId" TEXT NOT NULL,
    "basketContentHash" TEXT NOT NULL,
    "ownerKey" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "approvedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaperSetRevision_basketRevisionId_fkey" FOREIGN KEY ("basketRevisionId") REFERENCES "QuestionBasketRevision" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "QuestionBasketRevision_requestKey_key" ON "QuestionBasketRevision"("requestKey");

-- CreateIndex
CREATE INDEX "QuestionBasketRevision_ownerKey_createdAt_idx" ON "QuestionBasketRevision"("ownerKey", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionBasketRevision_basketKey_revision_key" ON "QuestionBasketRevision"("basketKey", "revision");

-- CreateIndex
CREATE INDEX "QuestionBasketItem_versionId_idx" ON "QuestionBasketItem"("versionId");

-- CreateIndex
CREATE INDEX "QuestionBasketItem_questionId_idx" ON "QuestionBasketItem"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionBasketItem_basketRevisionId_position_key" ON "QuestionBasketItem"("basketRevisionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "QuestionBasketItem_basketRevisionId_questionId_key" ON "QuestionBasketItem"("basketRevisionId", "questionId");

-- CreateIndex
CREATE UNIQUE INDEX "PaperSetRevision_requestKey_key" ON "PaperSetRevision"("requestKey");

-- CreateIndex
CREATE INDEX "PaperSetRevision_ownerKey_approvedAt_idx" ON "PaperSetRevision"("ownerKey", "approvedAt");

-- CreateIndex
CREATE INDEX "PaperSetRevision_basketRevisionId_idx" ON "PaperSetRevision"("basketRevisionId");

-- CreateIndex
CREATE UNIQUE INDEX "PaperSetRevision_paperKey_revision_key" ON "PaperSetRevision"("paperKey", "revision");


-- Immutable revisions; deletion remains available through authorized asset cleanup.
CREATE TRIGGER basket_revision_immutable BEFORE UPDATE ON QuestionBasketRevision
BEGIN SELECT RAISE(ABORT,'immutable basket revision'); END;
CREATE TRIGGER basket_item_immutable BEFORE UPDATE ON QuestionBasketItem
BEGIN SELECT RAISE(ABORT,'immutable basket item'); END;
CREATE TRIGGER basket_item_version_guard BEFORE INSERT ON QuestionBasketItem
WHEN NEW.position < 1 OR NOT EXISTS (SELECT 1 FROM QuestionVersion v WHERE v.id=NEW.versionId AND v.questionId=NEW.questionId)
BEGIN SELECT RAISE(ABORT,'invalid pinned basket item'); END;
CREATE TRIGGER basket_revision_chain BEFORE INSERT ON QuestionBasketRevision
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM QuestionBasketRevision WHERE basketKey=NEW.basketKey),1)
 OR EXISTS (SELECT 1 FROM QuestionBasketRevision WHERE basketKey=NEW.basketKey AND ownerKey!=NEW.ownerKey)
BEGIN SELECT RAISE(ABORT,'invalid basket revision'); END;
CREATE TRIGGER paper_revision_immutable BEFORE UPDATE ON PaperSetRevision
BEGIN SELECT RAISE(ABORT,'immutable paper revision'); END;
CREATE TRIGGER paper_revision_guard BEFORE INSERT ON PaperSetRevision
WHEN NEW.revision != COALESCE((SELECT MAX(revision)+1 FROM PaperSetRevision WHERE paperKey=NEW.paperKey),1)
 OR NOT EXISTS (SELECT 1 FROM QuestionBasketRevision b WHERE b.id=NEW.basketRevisionId AND b.contentHash=NEW.basketContentHash AND b.ownerKey=NEW.ownerKey)
 OR EXISTS (SELECT 1 FROM PaperSetRevision WHERE paperKey=NEW.paperKey AND ownerKey!=NEW.ownerKey)
BEGIN SELECT RAISE(ABORT,'invalid paper revision'); END;
