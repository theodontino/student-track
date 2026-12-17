# Schema 与 ER 图

> 自动生成，请勿手动修改。来源：Prisma 编译后的 SQLite Schema。

## ER 图

```mermaid
erDiagram
  AgentCheckpoint {
    TEXT jobId PK
    INTEGER revision PK
    TEXT requestKey
    TEXT snapshot
    DATETIME createdAt
  }
  ApprovalBatch {
    TEXT id PK
    TEXT batchType
    TEXT title
    TEXT batchHash
    TEXT frozenItemsJson
    INTEGER itemCount
    TEXT status
    BOOLEAN requiresHumanSend
    BOOLEAN noSendOnly
    TEXT createdBy
    TEXT frozenBy
    DATETIME frozenAt
    TEXT approvedBy
    DATETIME approvedAt
    TEXT rejectedBy
    DATETIME rejectedAt
    TEXT rejectionReason
    TEXT executionKey UK
    TEXT executedBy
    DATETIME executedAt
    TEXT executionResultJson
  }
  Attendance {
    TEXT id PK
    TEXT sessionId FK
    TEXT studentId FK
    BOOLEAN present
    DATETIME createdAt
  }
  BankIntake {
    TEXT id PK
    TEXT materialId
    TEXT fingerprint
    TEXT originalJson
    TEXT imagesJson
    TEXT issues
    TEXT questionId UK
    TEXT draft
    INTEGER revision
  }
  BankSourceRecord {
    TEXT materialId PK
    TEXT originalJson
  }
  Class {
    TEXT id PK
    TEXT semesterId FK
    TEXT code
    TEXT name
    DATETIME deletedAt
    INTEGER nextLessonNumber
  }
  ClassGroup {
    TEXT id PK
    TEXT semesterId FK
    TEXT leadClassId FK
    TEXT name
    DATETIME createdAt
    DATETIME updatedAt
  }
  ClassGroupMembership {
    TEXT id PK
    TEXT groupId FK
    TEXT classId UK,FK
    DATETIME createdAt
  }
  ClassSession {
    TEXT id PK
    TEXT code UK
    TEXT creationRequestKey UK
    TEXT creationRequestSnapshot
    TEXT semesterId FK
    INTEGER semesterNumber
    TEXT type
    INTEGER lessonNumber
    TEXT displayLabel
    TEXT disabledMetrics
    TEXT metricDescriptors
    TEXT date
    TEXT classId FK
    TEXT commonMaterialSnapshot
    DATETIME commonMaterialConfirmedAt
    TEXT transcriptFactsSnapshot
    DATETIME createdAt
  }
  ClassSessionConfigHistory {
    TEXT id PK
    TEXT sessionId FK
    TEXT beforeSnapshot
    TEXT afterSnapshot
    DATETIME createdAt
  }
  CommitmentMilestone {
    TEXT commitmentId PK,FK
    TEXT stage PK
    TEXT reference
    DATETIME createdAt
  }
  Communication {
    TEXT id PK
    TEXT studentId FK
    TEXT sessionId FK
    TEXT target
    TEXT summary
    TEXT occurredAt
    TEXT sourceKey UK
    DATETIME createdAt
  }
  CommunicationAssessment {
    TEXT id PK
    TEXT studentId FK
    TEXT communicationId FK
    TEXT rulesId FK
    INTEGER revision
    TEXT status
    INTEGER grade
    BOOLEAN invalidated
    TEXT sourceHash
    TEXT evidenceRef
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  CommunicationPreference {
    TEXT id PK
    TEXT studentId UK,FK
    TEXT preferenceSnapshot
    TEXT sourceCandidateId UK,FK
    DATETIME confirmedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  CommunicationPreferenceCandidate {
    TEXT id PK
    TEXT studentId FK
    TEXT sourceType
    TEXT sourceId
    TEXT preferenceSnapshot
    TEXT evidenceSnapshot
    TEXT status
    DATETIME createdAt
    DATETIME reviewedAt
  }
  CommunicationRevision {
    TEXT id PK
    TEXT communicationId FK
    TEXT draftId FK
    TEXT handoffPackageId FK
    TEXT previousTarget
    TEXT nextTarget
    TEXT previousSummary
    TEXT nextSummary
    TEXT previousOccurredAt
    TEXT nextOccurredAt
    TEXT previousSessionId
    TEXT nextSessionId
    DATETIME confirmedAt
    DATETIME createdAt
  }
  CreditLedgerEntry {
    TEXT id PK
    TEXT studentId FK
    TEXT commitmentId FK
    TEXT entryKind
    INTEGER delta
    INTEGER faceValue
    TEXT ruleVersion
    TEXT idempotencyKey UK
    TEXT reversalOfId UK,FK
    DATETIME occurredAt
    TEXT confirmedBy
    DATETIME confirmedAt
    TEXT note
    TEXT approvalBatchId FK
  }
  DraftRecord {
    TEXT id PK
    TEXT rawText
    TEXT parsedResult
    TEXT reviewResult
    TEXT status
    TEXT kind
    TEXT sessionCode
    TEXT studentId
    TEXT supersedesDraftId FK
    TEXT communicationId FK
    TEXT handoffPackageId FK
    TEXT intakeRunId
    DATETIME createdAt
  }
  ElementResetExecution {
    TEXT id PK
    TEXT quarterKey
    TEXT nodeId
    TEXT scopeKey
    TEXT mode
    DATETIME cutoffAt
    DATETIME completedAt
    TEXT configHash
    TEXT previewHash
    TEXT idempotencyKey UK
    TEXT authorizedBy
    DATETIME authorizedAt
    TEXT approvalBatchId FK
  }
  ElementResetStudentEntry {
    TEXT id PK
    TEXT executionId FK
    TEXT studentId FK
    TEXT entryKind
    INTEGER balanceBefore
    INTEGER clearedAmount
    INTEGER balanceAfter
    TEXT reversalOfId UK,FK
    TEXT idempotencyKey UK
    DATETIME createdAt
  }
  EvaluationEpisodeLink {
    TEXT id PK
    TEXT studentId FK
    TEXT groupKey
    INTEGER revision
    TEXT status
    TEXT canonicalKey
    TEXT membersJson
    BOOLEAN invalidated
    TEXT evidenceRef
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  EvaluationOpportunityWindow {
    TEXT id PK
    TEXT studentId FK
    TEXT dimension
    INTEGER revision
    TEXT status
    TEXT semesterId
    TEXT classId
    TEXT from
    TEXT through
    TEXT manifestJson
    TEXT scopeFingerprint
    TEXT evidenceRef
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  Event {
    TEXT id PK
    TEXT studentId FK
    TEXT sessionId FK
    TEXT type
    TEXT description
    TEXT rawText
    TEXT stepBridgeSessionId
    INTEGER stepBridgeRevision
    TEXT recordingId FK
    INTEGER audioOffsetMs
    TEXT transcriptDraftId
    TEXT transcriptCandidateId
    DATETIME createdAt
  }
  EventAssessment {
    TEXT id PK
    TEXT studentId FK
    TEXT episodeKey FK
    TEXT eventId FK
    TEXT responseId FK
    TEXT sourceHash
    TEXT sourceVersion
    TEXT dimension FK
    INTEGER revision
    TEXT rulesId FK
    TEXT rubricVersion
    INTEGER signedGrade
    REAL baseWeight
    REAL proposedMultiplier
    REAL effectiveMultiplier
    TEXT assessorKind
    TEXT status
    TEXT supersedesId FK
    INTEGER previousRevision FK
    BIGINT createdAt
    BIGINT effectiveAt
    BIGINT revokedAt
    BIGINT rejectedAt
    TEXT approvalRef
    TEXT closureRef
    BOOLEAN invalidated
    TEXT productionJson
    TEXT effectiveReason
  }
  ExamAttribution {
    TEXT id PK
    TEXT appearanceId FK
    INTEGER revision
    TEXT versionId
    TEXT paperKey
    TEXT school
    TEXT district
    INTEGER year
    TEXT kind
    DATETIME createdAt
  }
  FeedbackAttachment {
    TEXT id PK
    TEXT planId FK
    TEXT planItemId FK
    TEXT displayName
    TEXT mimeType
    INTEGER sizeBytes
    TEXT sha256
    TEXT relativeLocator
    TEXT status
    DATETIME createdAt
    DATETIME deletedAt
  }
  FeedbackExportRun {
    TEXT id PK
    TEXT planId FK
    TEXT mode
    TEXT itemManifest
    TEXT manifestHash
    BOOLEAN isRepeat
    TEXT batchExportRunId FK
    DATETIME createdAt
  }
  FeedbackIntakeRun {
    TEXT id PK
    TEXT sessionCode FK
    TEXT sourceFingerprint UK
    TEXT sourceManifest
    TEXT status
    TEXT appliedSummary
    TEXT issues
    TEXT planId
    DATETIME createdAt
    DATETIME updatedAt
  }
  FeedbackPlan {
    INTEGER structureVersion
    TEXT id PK
    TEXT displayName
    TEXT basedOnPlanId FK
    TEXT type
    TEXT outputRequirement
    TEXT status
    TEXT semesterId FK
    TEXT classId FK
    TEXT sessionId FK
    TEXT rangeStartSessionId FK
    TEXT rangeEndSessionId FK
    TEXT inputFingerprint
    TEXT inputSnapshot
    TEXT generationMode
    TEXT generationApproach
    DATETIME generationStartedAt
    DATETIME generationCompletedAt
    INTEGER generationElapsedMs
    DATETIME generationRunStartedAt
    INTEGER planRevision
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME approvedAt
    DATETIME exportedAt
    DATETIME archivedAt
    TEXT batchId FK
    INTEGER batchOrder
  }
  FeedbackPlanBatch {
    TEXT id PK
    TEXT displayName
    TEXT basedOnBatchId FK
    TEXT requestKey UK
    TEXT semesterId FK
    TEXT type
    TEXT outputRequirement
    TEXT generationMode
    TEXT generationApproach
    TEXT status
    TEXT currentPlanId
    TEXT failedPlanId
    TEXT sharedLessonRevisionId FK
    INTEGER planRevision
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME archivedAt
  }
  FeedbackPlanBatchExportRun {
    TEXT id PK
    TEXT batchId FK
    TEXT mode
    TEXT itemManifest
    TEXT manifestHash
    TEXT workbookSha256
    BOOLEAN isRepeat
    DATETIME createdAt
  }
  FeedbackPlanItem {
    TEXT id PK
    TEXT planId FK
    TEXT studentId FK
    TEXT classId
    TEXT sessionId
    TEXT contextSnapshot
    TEXT status
    TEXT generationError
    TEXT generationConfigSnapshot
    TEXT generationExecutionSnapshot
    TEXT evidenceSnapshot
    TEXT compositionSnapshot
    TEXT auditSnapshot
    TEXT finalText
    TEXT finalTextHash
    TEXT selectedGenerationId FK
    TEXT reviewMode
    DATETIME generationStartedAt
    DATETIME generationCompletedAt
    INTEGER generationDurationMs
    INTEGER itemRevision
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME approvedAt
    DATETIME exportedAt
  }
  FeedbackRecordingReview {
    TEXT itemId PK,FK
    TEXT recordingId PK,FK
    INTEGER itemRevision PK
    DATETIME recordingUpdatedAt PK
    TEXT decision
    DATETIME createdAt
  }
  FeedbackTextRevision {
    TEXT itemId PK,FK
    INTEGER revision PK
    TEXT reviewMode
    TEXT finalText
    TEXT finalTextHash
    TEXT status
    DATETIME savedAt
  }
  GenerationRecord {
    TEXT id PK
    TEXT taskType
    TEXT stage
    TEXT lifecycle
    TEXT semesterId
    TEXT classId
    TEXT sessionId
    TEXT studentId
    TEXT operationKey
    TEXT sourceRefs
    TEXT sourceFingerprint
    TEXT promptVersion
    TEXT modelName
    TEXT modelRole
    TEXT modelProfileId
    TEXT modelSettings
    TEXT inputRevision
    TEXT parentGenerationId FK
    TEXT feedbackPlanItemId FK
    TEXT variantKey UK
    TEXT inputSnapshot
    TEXT outputSnapshot
    TEXT finalText
    TEXT warmSnapshot
    DATETIME generatedAt
    DATETIME adoptedAt
    DATETIME compactedAt
    DATETIME purgedAt
    DATETIME staleAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  GroupLesson {
    TEXT id PK
    TEXT groupId FK
    TEXT title
    INTEGER sequence
    TEXT materialSnapshot
    INTEGER revision
    DATETIME confirmedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  GroupLessonRevision {
    TEXT id PK
    TEXT groupLessonId FK
    INTEGER revision
    TEXT materialSnapshot
    DATETIME confirmedAt
  }
  GroupLessonSession {
    TEXT id PK
    TEXT groupLessonId FK
    TEXT sessionId UK,FK
    TEXT syncStatus
    TEXT differenceSummary
    BOOLEAN comparable
    DATETIME confirmedAt
    DATETIME updatedAt
  }
  Label {
    TEXT id PK
    TEXT name UK
  }
  LessonQuestionShortlistItem {
    TEXT id PK
    TEXT targetSessionId FK
    TEXT questionId FK
    TEXT pinnedVersionId FK
    TEXT status
    INTEGER sortOrder
    TEXT selectionReason
    TEXT selectionSourceRef
    DATETIME createdAt
    DATETIME updatedAt
  }
  MemoryCompactionRun {
    TEXT id PK
    TEXT classId
    TEXT semesterId
    TEXT fromSessionId
    TEXT toSessionId
    TEXT phase
    TEXT status
    TEXT sourceFingerprint
    INTEGER affectedCount
    TEXT resultJson
    TEXT rollbackPayload
    DATETIME undoUntil
    TEXT failureCode
    DATETIME createdAt
    DATETIME completedAt
    DATETIME updatedAt
  }
  OpportunityWindowInvalidation {
    TEXT windowId PK,FK
    DATETIME invalidatedAt
    TEXT reason
  }
  PaperIntakeBatch {
    TEXT id PK
    TEXT idempotencyKey UK
    TEXT title
    TEXT sourceMaterialId FK
    TEXT classId FK
    TEXT sessionId FK
    TEXT status
    TEXT splitCheckpointJson
    TEXT createdBy
    DATETIME createdAt
    DATETIME updatedAt
  }
  PaperSetRevision {
    TEXT id PK
    TEXT paperKey
    INTEGER revision
    TEXT requestKey UK
    TEXT requestHash
    TEXT title
    TEXT basketRevisionId FK
    TEXT basketContentHash
    TEXT ownerKey
    TEXT approvedBy
    DATETIME approvedAt
  }
  Question {
    TEXT id PK
    TEXT subject
    TEXT level
    TEXT currentVersionId
    TEXT parentQuestionId FK
    TEXT analysisStatus
    DATETIME createdAt
    DATETIME updatedAt
  }
  QuestionAnnotation {
    TEXT id PK
    TEXT questionId FK
    TEXT questionVersionId FK
    TEXT dimension
    TEXT tag
    TEXT description
    TEXT evidence
    TEXT targetPart
    TEXT source
    TEXT supersedesId FK
    BOOLEAN isActive
    DATETIME createdAt
  }
  QuestionAsset {
    TEXT id PK
    TEXT assetKind
    TEXT mimeType
    INTEGER sizeBytes
    INTEGER width
    INTEGER height
    TEXT sha256 UK
    TEXT relativeLocator
    TEXT derivedFromAssetId FK
    TEXT derivationMetaJson
    DATETIME createdAt
  }
  QuestionBasketItem {
    TEXT id PK
    TEXT basketRevisionId FK
    INTEGER position
    TEXT questionId FK
    TEXT versionId FK
    TEXT versionHash
    TEXT sourceRefsJson
  }
  QuestionBasketRevision {
    TEXT id PK
    TEXT basketKey
    INTEGER revision
    TEXT requestKey UK
    TEXT requestHash
    TEXT title
    TEXT selectionJson
    TEXT contentHash
    TEXT ownerKey
    DATETIME createdAt
  }
  QuestionCaptureDraft {
    TEXT id PK
    TEXT materialId FK
    TEXT questionNo
    TEXT status
    TEXT candidateJson
    TEXT reason
    DATETIME createdAt
    DATETIME updatedAt
  }
  QuestionConcept {
    TEXT id PK
    TEXT dimension
    TEXT tag
    TEXT definition
    TEXT aliasesJson
    INTEGER revision
    DATETIME createdAt
  }
  QuestionResearchLink {
    TEXT id PK
    TEXT kind
    TEXT leftKey
    TEXT rightKey
    INTEGER revision
    BOOLEAN active
    TEXT note
    DATETIME createdAt
  }
  QuestionSourceAppearance {
    TEXT id PK
    TEXT materialId FK
    TEXT questionId FK
    TEXT locatorFingerprint
    TEXT questionNo
    TEXT sectionTitle
    INTEGER pageStart
    INTEGER pageEnd
    BOOLEAN hasCrossPage
    BOOLEAN hasSharedStem
    TEXT regionsJson
    REAL maxScore
    DATETIME createdAt
  }
  QuestionTagProposal {
    TEXT id PK
    TEXT batch
    TEXT questionId
    TEXT versionId
    TEXT dimension
    TEXT tag
    TEXT part
    TEXT evidence
    TEXT status
    DATETIME createdAt
    DATETIME reviewedAt
    TEXT acceptedTag
    TEXT peerQuestionId
    TEXT peerVersionId
    TEXT annotationId
  }
  QuestionUsageRecord {
    TEXT id PK
    TEXT questionId FK
    TEXT questionVersionId FK
    TEXT sessionId FK
    TEXT usageKind
    TEXT occurredAt
    DATETIME createdAt
  }
  QuestionVersion {
    TEXT id PK
    TEXT questionId FK
    INTEGER versionNumber
    TEXT changeKind
    TEXT sharedStemText
    TEXT stemText
    TEXT optionsJson
    TEXT answerText
    TEXT analysisText
    TEXT analysisStatus
    TEXT originalImageAssetId FK
    TEXT diagramAssetIdsJson
    TEXT createdBy
    TEXT changeNote
    DATETIME createdAt
  }
  RecordingTranscript {
    TEXT recordingId PK,FK
    TEXT transcript
    DATETIME createdAt
  }
  RenewalCycle {
    TEXT id PK
    TEXT requestKey UK
    TEXT requestHash
    TEXT semesterId
    TEXT name
    TEXT startsOn
    TEXT endsOn
    INTEGER targetCount
    TEXT scopeJson
    TEXT rosterFingerprint
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  RenewalRecord {
    TEXT id PK
    TEXT cycleId FK
    TEXT studentId FK
    TEXT classId
    INTEGER revision
    BOOLEAN included
    TEXT intent
    TEXT paymentStatus
    TEXT intentRef
    TEXT paymentRef
    TEXT changeReason
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  RenewalTargetRevision {
    TEXT id PK
    TEXT cycleId FK
    INTEGER revision
    INTEGER targetCount
    TEXT reason
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  ReportSelectionSnapshot {
    TEXT id PK
    TEXT reportKind
    TEXT filtersJson
    TEXT selectedIdsJson
    TEXT denominatorMode
    TEXT dataFingerprint
    TEXT snapshotSummaryJson
    DATETIME createdAt
  }
  RewardEntry {
    TEXT settlementId FK
    TEXT sourceEventId UK
    TEXT id PK
    TEXT studentId FK
    TEXT period
    TEXT sourceKey
    TEXT ruleSnapshot
    INTEGER points
    TEXT reversalOf UK
    DATETIME createdAt
  }
  RewardSettlement {
    TEXT id PK
    TEXT classId
    TEXT period
    TEXT ruleVersion
    TEXT ruleSnapshot
    TEXT previewHash UK
    DATETIME confirmedAt
  }
  SavedReportView {
    TEXT id PK
    TEXT name
    TEXT reportKind
    TEXT viewMode
    TEXT filtersJson
    TEXT denominatorMode
    TEXT selectionSnapshotId FK
    TEXT frozenSnapshotJson
    TEXT dataFingerprint
    DATETIME snapshotTakenAt
    TEXT createdBy
    DATETIME createdAt
    DATETIME updatedAt
  }
  School {
    TEXT id PK
    TEXT name
    TEXT region
  }
  SchoolExamResult {
    TEXT id PK
    TEXT studentId FK
    TEXT identityId FK
    TEXT examKey
    INTEGER revision
    TEXT status
    TEXT examDate
    TEXT examType
    TEXT subject
    TEXT cohortScope
    TEXT cohortKey
    TEXT rankConvention
    INTEGER rank
    INTEGER participantCount
    REAL rawScore
    REAL rawMaxScore
    REAL assignedScore
    REAL assignedMaxScore
    TEXT evidenceRef
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  ScoringRuleActivation {
    TEXT id PK
    TEXT scopeKey UK
    TEXT rulesId FK
    TEXT activatedBy
    DATETIME activatedAt
    TEXT note
  }
  ScoringRuleActivationHistory {
    TEXT id PK
    TEXT scopeKey
    TEXT rulesId FK
    TEXT activatedBy
    DATETIME activatedAt
    TEXT note
  }
  ScoringRuleVersion {
    TEXT id PK
    TEXT version UK
    TEXT algorithmVersion
    TEXT configJson
    TEXT contentHash
    DATETIME createdAt
  }
  Semester {
    TEXT id PK
    TEXT name
    TEXT startDate
    TEXT endDate
    DATETIME createdAt
    DATETIME deletedAt
    INTEGER nextSchoolLessonNumber
    TEXT feedbackScriptLibraryName
    TEXT feedbackScriptLibraryJson
    DATETIME feedbackScriptLibraryUpdatedAt
  }
  SessionMetric {
    TEXT id PK
    TEXT studentId FK
    TEXT date
    REAL scoreA
    INTEGER scoreB
    INTEGER scoreC
    INTEGER scoreD
    REAL rawScore
    REAL maxScore
    TEXT assessmentStatus
    TEXT conversionRuleVersion
    TEXT operator
    TEXT sessionId FK
    DATETIME createdAt
  }
  SessionMetricHistory {
    TEXT id PK
    TEXT metricId
    TEXT studentId
    TEXT date
    REAL scoreA
    INTEGER scoreB
    INTEGER scoreC
    INTEGER scoreD
    REAL rawScore
    REAL maxScore
    TEXT assessmentStatus
    TEXT conversionRuleVersion
    TEXT sessionConfigSnapshot
    TEXT operator
    TEXT sessionId
    DATETIME archivedAt
    TEXT changeType
  }
  SessionRecording {
    TEXT id PK
    TEXT sessionId FK
    TEXT sourceType
    TEXT sourceSessionId
    TEXT transferId
    INTEGER revision
    TEXT status
    INTEGER totalSegments
    INTEGER receivedSegments
    INTEGER totalBytes
    TEXT manifestSha256
    TEXT diarizeTaskIds
    TEXT transcriptDraftId UK,FK
    TEXT processingErrorCode
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME completedAt
  }
  SessionRecordingSegment {
    TEXT id PK
    TEXT recordingId FK
    INTEGER segmentIndex
    INTEGER startedOffsetMs
    INTEGER durationMs
    TEXT mimeType
    INTEGER sizeBytes
    TEXT sha256
    TEXT relativeLocator
    DATETIME createdAt
  }
  SourceMaterial {
    TEXT id PK
    TEXT sha256 UK
    TEXT title
    TEXT sourceKind
    TEXT fileAssetId FK
    TEXT mimeType
    INTEGER pageCount
    TEXT usageScope
    TEXT originNote
    TEXT pagesJson
    DATETIME createdAt
  }
  StepBridgeTransfer {
    TEXT id PK
    TEXT direction
    TEXT channel
    TEXT bundleSha256
    TEXT pairId
    TEXT transferId
    INTEGER revision
    TEXT stepSessionId
    TEXT sessionId FK
    TEXT presetSnapshot
    TEXT draftId UK,FK
    TEXT status
    TEXT resultCode
    INTEGER studentCount
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME committedAt
  }
  StepCardAssignment {
    TEXT sessionId PK,FK
    TEXT assignmentId PK
    TEXT studentId
    TEXT cardId
    INTEGER atomicNumber
    TEXT assignedAt
    TEXT replacedAt
    TEXT returnedAt
    TEXT issuedAt
    INTEGER sourceRevision
  }
  StepElementEncounter {
    INTEGER teacherRevision
    TEXT teacherEditHistory
    TEXT assignmentId
    INTEGER sourceRevision
    INTEGER segmentIndex
    INTEGER segmentOffsetMs
    TEXT deletedAt
    TEXT id PK
    TEXT sessionId FK
    TEXT studentId FK
    TEXT studentNumber
    TEXT studentName
    TEXT stepSessionId
    TEXT transferId
    TEXT encounterId
    INTEGER elementNumber
    TEXT elementSymbol
    TEXT elementName
    TEXT action
    TEXT cardUid
    TEXT occurredAt
    TEXT endedAt
    TEXT knowledgePointName
    TEXT recordingId FK
    INTEGER audioOffsetMs
    INTEGER endedAudioOffsetMs
    DATETIME createdAt
  }
  Student {
    TEXT id PK
    TEXT name
    TEXT studentId UK
    TEXT gender
    DATETIME createdAt
    DATETIME updatedAt
  }
  StudentClassEnrollment {
    TEXT id PK
    TEXT studentId FK
    TEXT semesterId FK
    TEXT classId FK
    TEXT rosterStatus
    DATETIME statusEffectiveAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  StudentLabel {
    TEXT studentId FK
    TEXT labelId FK
  }
  StudentPaperReceipt {
    TEXT id PK
    TEXT batchId FK
    TEXT studentId FK
    TEXT claimedName
    TEXT status
    TEXT fileAssetId FK
    INTEGER expectedPages
    TEXT receivedPagesJson
    TEXT missingPagesJson
    TEXT issueNote
    INTEGER archivedResponseCount
    DATETIME createdAt
    DATETIME updatedAt
  }
  StudentPhoto {
    TEXT id PK
    TEXT studentId FK
    TEXT sourceType
    TEXT sourceId
    TEXT mimeType
    INTEGER sizeBytes
    INTEGER width
    INTEGER height
    TEXT sha256
    TEXT relativeLocator
    TEXT avatarSha256
    TEXT avatarRelativeLocator
    TEXT status
    DATETIME createdAt
    DATETIME updatedAt
    DATETIME reviewedAt
    DATETIME deletedAt
  }
  StudentQuestionResponse {
    TEXT requestHash
    TEXT id PK
    TEXT idempotencyKey UK
    TEXT questionId FK
    TEXT questionVersionId FK
    TEXT sourceAppearanceId FK
    TEXT studentId FK
    TEXT classId FK
    TEXT sessionId FK
    TEXT occurredAt
    TEXT submissionStatus
    TEXT assistLevel
    TEXT outcome
    TEXT classification
    TEXT initialAnswerText
    TEXT initialImageAssetId FK
    TEXT initialLocatorJson
    TEXT promptsJson
    TEXT revisedAnswerText
    TEXT revisedImageAssetId FK
    REAL score
    REAL maxScore
    TEXT aiDiagnosisJson
    TEXT teacherComment
    DATETIME createdAt
    DATETIME updatedAt
  }
  StudentSchoolIdentity {
    TEXT id PK
    TEXT studentId FK
    TEXT schoolId FK
    TEXT grade
    TEXT administrativeClass
    TEXT effectiveFrom
    TEXT effectiveThrough
    TEXT evidenceRef
    TEXT confirmedBy
    DATETIME confirmedAt
  }
  SystemLog {
    TEXT id PK
    TEXT action
    TEXT targetType
    TEXT targetId
    TEXT targetName
    TEXT detail
    DATETIME createdAt
  }
  TeacherObservation {
    TEXT id PK
    TEXT studentId FK
    TEXT kind
    TEXT topic
    TEXT title
    TEXT evidenceSummary
    TEXT status
    TEXT analysisVersion
    DATETIME firstDetectedAt
    DATETIME lastDetectedAt
    DATETIME statusChangedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  TeacherObservationSource {
    TEXT observationId PK,FK
    TEXT communicationId PK,FK
    TEXT relatedSessionId FK
    DATETIME createdAt
  }
  TeacherTask {
    TEXT id PK
    TEXT planId FK
    TEXT planItemId FK
    TEXT studentId FK
    TEXT classId FK
    TEXT action
    TEXT promiseExcerpt
    TEXT dueType
    TEXT dueDate
    TEXT dueSessionId FK
    INTEGER estimatedMinutes
    TEXT status
    TEXT sourceHash
    DATETIME createdAt
    DATETIME approvedAt
    DATETIME completedAt
    DATETIME updatedAt
  }
  TeachingCommitment {
    TEXT id PK
    TEXT sourceKey UK
    TEXT studentId FK
    TEXT action
    TEXT dueDate
    TEXT status
    INTEGER faceValue
    TEXT deliverableKind
    TEXT recipientKind
    DATETIME promisedAt
    DATETIME promiseConfirmedAt
    TEXT promiseConfirmedBy
    TEXT promiseEvidenceRef
    TEXT deliveryEvidenceRef
    TEXT cancelledBy
    TEXT ruleVersion
    DATETIME effectiveDueAt
    TEXT renegotiationHistoryJson
    DATETIME deliveredAt
    DATETIME confirmedAt
    TEXT confirmedBy
    DATETIME cancelledAt
    TEXT cancelReason
    DATETIME createdAt
  }
  TeachingDecision {
    TEXT id PK
    TEXT kind
    TEXT scopeKey
    INTEGER revision
    TEXT factsJson
    TEXT batchId
    TEXT approvedBy
    DATETIME approvedAt
    DATETIME recordedAt
  }
  TeachingDocument {
    TEXT id PK
    TEXT sha256
    TEXT kind
    TEXT title
    TEXT originalAssetId
    DATETIME createdAt
  }
  TeachingMemory {
    TEXT id PK
    TEXT scopeType
    TEXT scopeId
    TEXT semesterKey
    TEXT semesterId
    TEXT memoryTier
    TEXT status
    TEXT content
    TEXT sourceRefs
    TEXT sourceFingerprint
    TEXT effectiveThrough
    DATETIME generatedAt
    DATETIME confirmedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  TeachingSection {
    TEXT id PK
    TEXT documentId FK
    INTEGER ordinal
    TEXT locator
    TEXT originalText
  }
  TeachingSectionRevision {
    TEXT id PK
    TEXT sectionId FK
    INTEGER revision
    TEXT title
    TEXT body
    INTEGER depth
    TEXT status
    TEXT tagsJson
    TEXT questionsJson
    DATETIME createdAt
  }
  TeachingSkillRun {
    TEXT id PK
    TEXT requestKey UK
    TEXT inputHash
    TEXT semesterId
    TEXT classId
    INTEGER revision
    TEXT recordJson
    DATETIME createdAt
    DATETIME updatedAt
  }
  TeachingSummaryCache {
    TEXT id PK
    TEXT scopeType
    TEXT scopeKey
    BOOLEAN includeCommunications
    TEXT sourceFingerprint
    TEXT resultJson
    TEXT promptVersion
    TEXT modelName
    DATETIME generatedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  TeachingWorkRecord {
    TEXT id PK
    TEXT workKey
    INTEGER revision
    TEXT semesterId
    TEXT studentId FK
    TEXT kind
    TEXT status
    TEXT title
    TEXT plan
    DATETIME dueAt
    DATETIME actualStart
    DATETIME actualEnd
    TEXT executionRef
    TEXT reviewRef
    TEXT outcome
    TEXT changeReason
    TEXT actorKind
    TEXT actorId
    DATETIME recordedAt
  }
  WeComHandoffPackage {
    TEXT id PK
    TEXT sourceId
    TEXT conversationId
    TEXT packageId
    TEXT packageSha256
    TEXT status
    TEXT outcome
    TEXT code
    INTEGER messageCount
    TEXT selectedStudentId FK
    TEXT rootPackageId
    TEXT parentPackageId
    INTEGER revisionNumber
    TEXT receiptId
    DATETIME producedAt
    DATETIME firstSeenAt
    DATETIME lastAttemptAt
    DATETIME processedAt
    DATETIME createdAt
    DATETIME updatedAt
  }
  WeComImportChange {
    TEXT id PK
    TEXT operationId FK
    TEXT entityType
    TEXT entityId
    TEXT studentId
    TEXT labelId
    DATETIME createdAt
  }
  WeComImportOperation {
    TEXT id PK
    TEXT runId FK
    TEXT batchKey
    TEXT conversationId
    TEXT conversationTitle
    TEXT status
    INTEGER messageCount
    TEXT candidateStudentIds
    INTEGER communicationCount
    INTEGER labelCount
    TEXT candidateJson
    DATETIME extractedAt
    INTEGER attemptCount
    TEXT failureCode
    TEXT reviewReasonCodes
    TEXT modelName
    TEXT finishReason
    TEXT promptVersion
    INTEGER promptTokens
    INTEGER reasoningTokens
    INTEGER completionTokens
    INTEGER responseCharacters
    DATETIME startedAt
    DATETIME completedAt
    DATETIME rolledBackAt
  }
  WeComImportRun {
    TEXT id PK
    TEXT status
    DATETIME windowStartedAt
    DATETIME windowEndedAt
    INTEGER conversationCount
    INTEGER messageCount
    INTEGER batchCount
    INTEGER communicationCount
    INTEGER labelCount
    DATETIME startedAt
    DATETIME completedAt
    DATETIME rolledBackAt
    DATETIME cancelRequestedAt
    TEXT cancelMode
  }
  WeComImportState {
    TEXT id PK
    DATETIME initializedAfter
    DATETIME lastSucceededUntil
    TEXT activeRunId
    DATETIME activeRunStartedAt
    DATETIME updatedAt
  }
  WeComMessageReceipt {
    TEXT messageId PK
    TEXT conversationId PK
    DATETIME sentAt
    TEXT contentHash
    TEXT status
    TEXT promptVersion
    TEXT operationId FK
    DATETIME processedAt
    TEXT lastError
    DATETIME createdAt
    DATETIME updatedAt
  }
  WorkspaceDashboardTile {
    TEXT id PK
    TEXT ownerKey
    INTEGER tabIndex
    INTEGER slotIndex
    INTEGER width
    INTEGER height
    TEXT title
    TEXT queryId
    TEXT scopeParamsJson
    TEXT savedViewId FK
    DATETIME createdAt
    DATETIME updatedAt
  }
  WorkspaceOutlinerPreference {
    TEXT ownerKey PK
    TEXT prefsJson
    DATETIME updatedAt
  }
  ApprovalBatch o|--o{ CreditLedgerEntry : "approvalBatchId"
  ApprovalBatch o|--o{ ElementResetExecution : "approvalBatchId"
  Class o|--o{ ClassGroup : "leadClassId"
  Class o|--o{ ClassSession : "classId"
  Class o|--o{ FeedbackPlan : "classId"
  Class o|--o{ PaperIntakeBatch : "classId"
  Class o|--o{ StudentQuestionResponse : "classId"
  Class ||--o{ StudentClassEnrollment : "classId"
  Class ||--o{ TeacherTask : "classId"
  Class ||--o| ClassGroupMembership : "classId"
  ClassGroup ||--o{ ClassGroupMembership : "groupId"
  ClassGroup ||--o{ GroupLesson : "groupId"
  ClassSession o|--o{ FeedbackPlan : "rangeEndSessionId"
  ClassSession o|--o{ FeedbackPlan : "rangeStartSessionId"
  ClassSession o|--o{ FeedbackPlan : "sessionId"
  ClassSession o|--o{ PaperIntakeBatch : "sessionId"
  ClassSession o|--o{ QuestionUsageRecord : "sessionId"
  ClassSession o|--o{ SessionMetric : "sessionId"
  ClassSession o|--o{ StudentQuestionResponse : "sessionId"
  ClassSession o|--o{ TeacherObservationSource : "relatedSessionId"
  ClassSession o|--o{ TeacherTask : "dueSessionId"
  ClassSession ||--o{ Attendance : "sessionId"
  ClassSession ||--o{ ClassSessionConfigHistory : "sessionId"
  ClassSession ||--o{ Communication : "sessionId"
  ClassSession ||--o{ Event : "sessionId"
  ClassSession ||--o{ FeedbackIntakeRun : "sessionCode"
  ClassSession ||--o{ LessonQuestionShortlistItem : "targetSessionId"
  ClassSession ||--o{ SessionRecording : "sessionId"
  ClassSession ||--o{ StepBridgeTransfer : "sessionId"
  ClassSession ||--o{ StepCardAssignment : "sessionId"
  ClassSession ||--o{ StepElementEncounter : "sessionId"
  ClassSession ||--o| GroupLessonSession : "sessionId"
  Communication o|--o{ DraftRecord : "communicationId"
  Communication ||--o{ CommunicationAssessment : "communicationId"
  Communication ||--o{ CommunicationRevision : "communicationId"
  Communication ||--o{ TeacherObservationSource : "communicationId"
  CommunicationPreferenceCandidate o|--o| CommunicationPreference : "sourceCandidateId"
  CreditLedgerEntry o|--o| CreditLedgerEntry : "reversalOfId"
  DraftRecord o|--o{ CommunicationRevision : "draftId"
  DraftRecord o|--o{ DraftRecord : "supersedesDraftId"
  DraftRecord o|--o| SessionRecording : "transcriptDraftId"
  DraftRecord o|--o| StepBridgeTransfer : "draftId"
  ElementResetExecution ||--o{ ElementResetStudentEntry : "executionId"
  ElementResetStudentEntry o|--o| ElementResetStudentEntry : "reversalOfId"
  EvaluationOpportunityWindow ||--o| OpportunityWindowInvalidation : "windowId"
  Event o|--o{ EventAssessment : "eventId"
  EventAssessment o|--o{ EventAssessment : "previousRevision"
  EventAssessment o|--o{ EventAssessment : "supersedesId"
  EventAssessment ||--o{ EventAssessment : "dimension"
  EventAssessment ||--o{ EventAssessment : "episodeKey"
  EventAssessment ||--o{ EventAssessment : "rulesId"
  EventAssessment ||--o{ EventAssessment : "studentId"
  FeedbackPlan o|--o{ FeedbackPlan : "basedOnPlanId"
  FeedbackPlan ||--o{ FeedbackAttachment : "planId"
  FeedbackPlan ||--o{ FeedbackExportRun : "planId"
  FeedbackPlan ||--o{ FeedbackPlanItem : "planId"
  FeedbackPlan ||--o{ TeacherTask : "planId"
  FeedbackPlanBatch o|--o{ FeedbackPlan : "batchId"
  FeedbackPlanBatch o|--o{ FeedbackPlanBatch : "basedOnBatchId"
  FeedbackPlanBatch ||--o{ FeedbackPlanBatchExportRun : "batchId"
  FeedbackPlanBatchExportRun o|--o{ FeedbackExportRun : "batchExportRunId"
  FeedbackPlanItem o|--o{ FeedbackAttachment : "planItemId"
  FeedbackPlanItem o|--o{ GenerationRecord : "feedbackPlanItemId"
  FeedbackPlanItem o|--o{ TeacherTask : "planItemId"
  FeedbackPlanItem ||--o{ FeedbackRecordingReview : "itemId"
  FeedbackPlanItem ||--o{ FeedbackTextRevision : "itemId"
  GenerationRecord o|--o{ FeedbackPlanItem : "selectedGenerationId"
  GenerationRecord o|--o{ GenerationRecord : "parentGenerationId"
  GroupLesson ||--o{ GroupLessonRevision : "groupLessonId"
  GroupLesson ||--o{ GroupLessonSession : "groupLessonId"
  GroupLessonRevision o|--o{ FeedbackPlanBatch : "sharedLessonRevisionId"
  Label ||--o{ StudentLabel : "labelId"
  PaperIntakeBatch ||--o{ StudentPaperReceipt : "batchId"
  Question o|--o{ Question : "parentQuestionId"
  Question ||--o{ LessonQuestionShortlistItem : "questionId"
  Question ||--o{ QuestionAnnotation : "questionId"
  Question ||--o{ QuestionBasketItem : "questionId"
  Question ||--o{ QuestionSourceAppearance : "questionId"
  Question ||--o{ QuestionUsageRecord : "questionId"
  Question ||--o{ QuestionVersion : "questionId"
  Question ||--o{ StudentQuestionResponse : "questionId"
  QuestionAnnotation o|--o{ QuestionAnnotation : "supersedesId"
  QuestionAsset o|--o{ QuestionAsset : "derivedFromAssetId"
  QuestionAsset o|--o{ QuestionVersion : "originalImageAssetId"
  QuestionAsset o|--o{ StudentPaperReceipt : "fileAssetId"
  QuestionAsset o|--o{ StudentQuestionResponse : "initialImageAssetId"
  QuestionAsset o|--o{ StudentQuestionResponse : "revisedImageAssetId"
  QuestionAsset ||--o{ SourceMaterial : "fileAssetId"
  QuestionBasketRevision ||--o{ PaperSetRevision : "basketRevisionId"
  QuestionBasketRevision ||--o{ QuestionBasketItem : "basketRevisionId"
  QuestionSourceAppearance o|--o{ StudentQuestionResponse : "sourceAppearanceId"
  QuestionSourceAppearance ||--o{ ExamAttribution : "appearanceId"
  QuestionVersion o|--o{ LessonQuestionShortlistItem : "pinnedVersionId"
  QuestionVersion o|--o{ QuestionAnnotation : "questionVersionId"
  QuestionVersion o|--o{ QuestionUsageRecord : "questionVersionId"
  QuestionVersion ||--o{ QuestionBasketItem : "versionId"
  QuestionVersion ||--o{ StudentQuestionResponse : "questionVersionId"
  RenewalCycle ||--o{ RenewalRecord : "cycleId"
  RenewalCycle ||--o{ RenewalTargetRevision : "cycleId"
  ReportSelectionSnapshot o|--o{ SavedReportView : "selectionSnapshotId"
  RewardSettlement o|--o{ RewardEntry : "settlementId"
  SavedReportView o|--o{ WorkspaceDashboardTile : "savedViewId"
  School ||--o{ StudentSchoolIdentity : "schoolId"
  ScoringRuleVersion ||--o{ CommunicationAssessment : "rulesId"
  ScoringRuleVersion ||--o{ EventAssessment : "rulesId"
  ScoringRuleVersion ||--o{ ScoringRuleActivation : "rulesId"
  ScoringRuleVersion ||--o{ ScoringRuleActivationHistory : "rulesId"
  Semester ||--o{ Class : "semesterId"
  Semester ||--o{ ClassGroup : "semesterId"
  Semester ||--o{ ClassSession : "semesterId"
  Semester ||--o{ FeedbackPlan : "semesterId"
  Semester ||--o{ FeedbackPlanBatch : "semesterId"
  Semester ||--o{ StudentClassEnrollment : "semesterId"
  SessionRecording o|--o{ Event : "recordingId"
  SessionRecording o|--o{ StepElementEncounter : "recordingId"
  SessionRecording ||--o{ FeedbackRecordingReview : "recordingId"
  SessionRecording ||--o{ SessionRecordingSegment : "recordingId"
  SessionRecording ||--o| RecordingTranscript : "recordingId"
  SourceMaterial ||--o{ PaperIntakeBatch : "sourceMaterialId"
  SourceMaterial ||--o{ QuestionCaptureDraft : "materialId"
  SourceMaterial ||--o{ QuestionSourceAppearance : "materialId"
  Student o|--o{ FeedbackPlanItem : "studentId"
  Student o|--o{ StepElementEncounter : "studentId"
  Student o|--o{ StudentPaperReceipt : "studentId"
  Student o|--o{ TeacherTask : "studentId"
  Student o|--o{ WeComHandoffPackage : "selectedStudentId"
  Student ||--o{ Attendance : "studentId"
  Student ||--o{ Communication : "studentId"
  Student ||--o{ CommunicationAssessment : "studentId"
  Student ||--o{ CommunicationPreferenceCandidate : "studentId"
  Student ||--o{ CreditLedgerEntry : "studentId"
  Student ||--o{ ElementResetStudentEntry : "studentId"
  Student ||--o{ EvaluationEpisodeLink : "studentId"
  Student ||--o{ EvaluationOpportunityWindow : "studentId"
  Student ||--o{ Event : "studentId"
  Student ||--o{ EventAssessment : "studentId"
  Student ||--o{ RenewalRecord : "studentId"
  Student ||--o{ RewardEntry : "studentId"
  Student ||--o{ SchoolExamResult : "studentId"
  Student ||--o{ SessionMetric : "studentId"
  Student ||--o{ StudentClassEnrollment : "studentId"
  Student ||--o{ StudentLabel : "studentId"
  Student ||--o{ StudentPhoto : "studentId"
  Student ||--o{ StudentQuestionResponse : "studentId"
  Student ||--o{ StudentSchoolIdentity : "studentId"
  Student ||--o{ TeacherObservation : "studentId"
  Student ||--o{ TeachingCommitment : "studentId"
  Student ||--o{ TeachingWorkRecord : "studentId"
  Student ||--o| CommunicationPreference : "studentId"
  StudentQuestionResponse o|--o{ EventAssessment : "responseId"
  StudentSchoolIdentity ||--o{ SchoolExamResult : "identityId"
  TeacherObservation ||--o{ TeacherObservationSource : "observationId"
  TeachingCommitment o|--o{ CreditLedgerEntry : "commitmentId"
  TeachingCommitment ||--o{ CommitmentMilestone : "commitmentId"
  TeachingDocument ||--o{ TeachingSection : "documentId"
  TeachingSection ||--o{ TeachingSectionRevision : "sectionId"
  WeComHandoffPackage o|--o{ CommunicationRevision : "handoffPackageId"
  WeComHandoffPackage o|--o{ DraftRecord : "handoffPackageId"
  WeComImportOperation o|--o{ WeComMessageReceipt : "operationId"
  WeComImportOperation ||--o{ WeComImportChange : "operationId"
  WeComImportRun ||--o{ WeComImportOperation : "runId"
```

## 模型字段

### AgentCheckpoint

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `jobId` | `TEXT` | 是 | PK |
| `revision` | `INTEGER` | 是 | PK |
| `requestKey` | `TEXT` | 是 |  |
| `snapshot` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`jobId + requestKey`、`jobId + revision`。

### ApprovalBatch

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `batchType` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `batchHash` | `TEXT` | 是 |  |
| `frozenItemsJson` | `TEXT` | 是 |  |
| `itemCount` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 | default: 'frozen' |
| `requiresHumanSend` | `BOOLEAN` | 是 | default: false |
| `noSendOnly` | `BOOLEAN` | 是 | default: false |
| `createdBy` | `TEXT` | 是 |  |
| `frozenBy` | `TEXT` | 是 |  |
| `frozenAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `approvedBy` | `TEXT` | 否 |  |
| `approvedAt` | `DATETIME` | 否 |  |
| `rejectedBy` | `TEXT` | 否 |  |
| `rejectedAt` | `DATETIME` | 否 |  |
| `rejectionReason` | `TEXT` | 否 |  |
| `executionKey` | `TEXT` | 否 | unique |
| `executedBy` | `TEXT` | 否 |  |
| `executedAt` | `DATETIME` | 否 |  |
| `executionResultJson` | `TEXT` | 否 |  |


### Attendance

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sessionId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 是 | FK |
| `present` | `BOOLEAN` | 是 | default: true |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`sessionId + studentId`。

### BankIntake

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `materialId` | `TEXT` | 是 |  |
| `fingerprint` | `TEXT` | 是 |  |
| `originalJson` | `TEXT` | 是 |  |
| `imagesJson` | `TEXT` | 是 |  |
| `issues` | `TEXT` | 是 |  |
| `questionId` | `TEXT` | 否 | unique |
| `draft` | `TEXT` | 否 |  |
| `revision` | `INTEGER` | 是 | default: 0 |

复合唯一约束：`materialId + fingerprint`。

### BankSourceRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `materialId` | `TEXT` | 是 | PK |
| `originalJson` | `TEXT` | 是 |  |


### Class

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `semesterId` | `TEXT` | 是 | FK |
| `code` | `TEXT` | 是 |  |
| `name` | `TEXT` | 否 |  |
| `deletedAt` | `DATETIME` | 否 |  |
| `nextLessonNumber` | `INTEGER` | 是 | default: 1 |

复合唯一约束：`semesterId + code`。

### ClassGroup

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `semesterId` | `TEXT` | 是 | FK |
| `leadClassId` | `TEXT` | 否 | FK |
| `name` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`semesterId + name`。

### ClassGroupMembership

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `groupId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 是 | unique, FK |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`groupId + classId`。

### ClassSession

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `code` | `TEXT` | 是 | unique |
| `creationRequestKey` | `TEXT` | 否 | unique |
| `creationRequestSnapshot` | `TEXT` | 否 |  |
| `semesterId` | `TEXT` | 是 | FK |
| `semesterNumber` | `INTEGER` | 是 |  |
| `type` | `TEXT` | 是 | default: 'REGULAR' |
| `lessonNumber` | `INTEGER` | 否 |  |
| `displayLabel` | `TEXT` | 否 |  |
| `disabledMetrics` | `TEXT` | 是 | default: '[]' |
| `metricDescriptors` | `TEXT` | 是 | default: '{}' |
| `date` | `TEXT` | 是 |  |
| `classId` | `TEXT` | 否 | FK |
| `commonMaterialSnapshot` | `TEXT` | 否 |  |
| `commonMaterialConfirmedAt` | `DATETIME` | 否 |  |
| `transcriptFactsSnapshot` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`semesterId + classId + lessonNumber`。

### ClassSessionConfigHistory

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sessionId` | `TEXT` | 是 | FK |
| `beforeSnapshot` | `TEXT` | 是 |  |
| `afterSnapshot` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### CommitmentMilestone

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `commitmentId` | `TEXT` | 是 | PK, FK |
| `stage` | `TEXT` | 是 | PK |
| `reference` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`commitmentId + stage`。

### Communication

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `sessionId` | `TEXT` | 是 | FK |
| `target` | `TEXT` | 是 |  |
| `summary` | `TEXT` | 是 |  |
| `occurredAt` | `TEXT` | 是 | default: '' |
| `sourceKey` | `TEXT` | 否 | unique |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + sessionId + summary + occurredAt`。

### CommunicationAssessment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `communicationId` | `TEXT` | 是 | FK |
| `rulesId` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `grade` | `INTEGER` | 否 |  |
| `invalidated` | `BOOLEAN` | 是 | default: false |
| `sourceHash` | `TEXT` | 是 |  |
| `evidenceRef` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`communicationId + rulesId + revision`。

### CommunicationPreference

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | unique, FK |
| `preferenceSnapshot` | `TEXT` | 是 | default: '{}' |
| `sourceCandidateId` | `TEXT` | 否 | unique, FK |
| `confirmedAt` | `DATETIME` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### CommunicationPreferenceCandidate

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `sourceType` | `TEXT` | 是 |  |
| `sourceId` | `TEXT` | 否 |  |
| `preferenceSnapshot` | `TEXT` | 是 | default: '{}' |
| `evidenceSnapshot` | `TEXT` | 是 | default: '{}' |
| `status` | `TEXT` | 是 | default: 'pending' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `reviewedAt` | `DATETIME` | 否 |  |


### CommunicationRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `communicationId` | `TEXT` | 是 | FK |
| `draftId` | `TEXT` | 否 | FK |
| `handoffPackageId` | `TEXT` | 否 | FK |
| `previousTarget` | `TEXT` | 是 |  |
| `nextTarget` | `TEXT` | 是 |  |
| `previousSummary` | `TEXT` | 是 |  |
| `nextSummary` | `TEXT` | 是 |  |
| `previousOccurredAt` | `TEXT` | 否 |  |
| `nextOccurredAt` | `TEXT` | 否 |  |
| `previousSessionId` | `TEXT` | 是 |  |
| `nextSessionId` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`communicationId + draftId`。

### CreditLedgerEntry

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `commitmentId` | `TEXT` | 否 | FK |
| `entryKind` | `TEXT` | 是 |  |
| `delta` | `INTEGER` | 是 |  |
| `faceValue` | `INTEGER` | 否 |  |
| `ruleVersion` | `TEXT` | 是 |  |
| `idempotencyKey` | `TEXT` | 是 | unique |
| `reversalOfId` | `TEXT` | 否 | unique, FK |
| `occurredAt` | `DATETIME` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `note` | `TEXT` | 否 |  |
| `approvalBatchId` | `TEXT` | 否 | FK |


### DraftRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `rawText` | `TEXT` | 是 |  |
| `parsedResult` | `TEXT` | 是 |  |
| `reviewResult` | `TEXT` | 否 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `kind` | `TEXT` | 是 | default: 'standard' |
| `sessionCode` | `TEXT` | 否 |  |
| `studentId` | `TEXT` | 否 |  |
| `supersedesDraftId` | `TEXT` | 否 | FK |
| `communicationId` | `TEXT` | 否 | FK |
| `handoffPackageId` | `TEXT` | 否 | FK |
| `intakeRunId` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### ElementResetExecution

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `quarterKey` | `TEXT` | 是 |  |
| `nodeId` | `TEXT` | 是 |  |
| `scopeKey` | `TEXT` | 是 |  |
| `mode` | `TEXT` | 是 |  |
| `cutoffAt` | `DATETIME` | 是 |  |
| `completedAt` | `DATETIME` | 是 |  |
| `configHash` | `TEXT` | 是 |  |
| `previewHash` | `TEXT` | 是 |  |
| `idempotencyKey` | `TEXT` | 是 | unique |
| `authorizedBy` | `TEXT` | 是 |  |
| `authorizedAt` | `DATETIME` | 是 |  |
| `approvalBatchId` | `TEXT` | 否 | FK |

复合唯一约束：`quarterKey + nodeId + scopeKey`。

### ElementResetStudentEntry

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `executionId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 是 | FK |
| `entryKind` | `TEXT` | 是 |  |
| `balanceBefore` | `INTEGER` | 是 |  |
| `clearedAmount` | `INTEGER` | 是 |  |
| `balanceAfter` | `INTEGER` | 是 |  |
| `reversalOfId` | `TEXT` | 否 | unique, FK |
| `idempotencyKey` | `TEXT` | 是 | unique |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### EvaluationEpisodeLink

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `groupKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `canonicalKey` | `TEXT` | 是 |  |
| `membersJson` | `TEXT` | 是 |  |
| `invalidated` | `BOOLEAN` | 是 | default: false |
| `evidenceRef` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + groupKey + revision`。

### EvaluationOpportunityWindow

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `dimension` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `semesterId` | `TEXT` | 是 |  |
| `classId` | `TEXT` | 是 |  |
| `from` | `TEXT` | 是 |  |
| `through` | `TEXT` | 是 |  |
| `manifestJson` | `TEXT` | 是 |  |
| `scopeFingerprint` | `TEXT` | 是 |  |
| `evidenceRef` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + dimension + revision`。

### Event

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `sessionId` | `TEXT` | 是 | FK |
| `type` | `TEXT` | 是 |  |
| `description` | `TEXT` | 是 |  |
| `rawText` | `TEXT` | 是 |  |
| `stepBridgeSessionId` | `TEXT` | 否 |  |
| `stepBridgeRevision` | `INTEGER` | 否 |  |
| `recordingId` | `TEXT` | 否 | FK |
| `audioOffsetMs` | `INTEGER` | 否 |  |
| `transcriptDraftId` | `TEXT` | 否 |  |
| `transcriptCandidateId` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`transcriptDraftId + transcriptCandidateId`、`studentId + sessionId + description`。

### EventAssessment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `episodeKey` | `TEXT` | 是 | FK |
| `eventId` | `TEXT` | 否 | FK |
| `responseId` | `TEXT` | 否 | FK |
| `sourceHash` | `TEXT` | 是 |  |
| `sourceVersion` | `TEXT` | 是 |  |
| `dimension` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `rulesId` | `TEXT` | 是 | FK |
| `rubricVersion` | `TEXT` | 是 |  |
| `signedGrade` | `INTEGER` | 否 |  |
| `baseWeight` | `REAL` | 是 | default: 1 |
| `proposedMultiplier` | `REAL` | 否 |  |
| `effectiveMultiplier` | `REAL` | 否 |  |
| `assessorKind` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `supersedesId` | `TEXT` | 否 | FK |
| `previousRevision` | `INTEGER` | 否 | FK |
| `createdAt` | `BIGINT` | 是 |  |
| `effectiveAt` | `BIGINT` | 否 |  |
| `revokedAt` | `BIGINT` | 否 |  |
| `rejectedAt` | `BIGINT` | 否 |  |
| `approvalRef` | `TEXT` | 否 |  |
| `closureRef` | `TEXT` | 否 |  |
| `invalidated` | `BOOLEAN` | 是 | default: false |
| `productionJson` | `TEXT` | 否 |  |
| `effectiveReason` | `TEXT` | 否 |  |

复合唯一约束：`id + studentId + episodeKey + dimension + rulesId + revision`、`studentId + episodeKey + dimension + rulesId + revision`。

### ExamAttribution

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `appearanceId` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `versionId` | `TEXT` | 是 |  |
| `paperKey` | `TEXT` | 是 |  |
| `school` | `TEXT` | 是 |  |
| `district` | `TEXT` | 是 |  |
| `year` | `INTEGER` | 是 |  |
| `kind` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`appearanceId + revision`。

### FeedbackAttachment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `planId` | `TEXT` | 是 | FK |
| `planItemId` | `TEXT` | 否 | FK |
| `displayName` | `TEXT` | 是 |  |
| `mimeType` | `TEXT` | 是 |  |
| `sizeBytes` | `INTEGER` | 是 |  |
| `sha256` | `TEXT` | 是 |  |
| `relativeLocator` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'available' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `deletedAt` | `DATETIME` | 否 |  |


### FeedbackExportRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `planId` | `TEXT` | 是 | FK |
| `mode` | `TEXT` | 是 |  |
| `itemManifest` | `TEXT` | 是 | default: '[]' |
| `manifestHash` | `TEXT` | 是 |  |
| `isRepeat` | `BOOLEAN` | 是 | default: false |
| `batchExportRunId` | `TEXT` | 否 | FK |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### FeedbackIntakeRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sessionCode` | `TEXT` | 是 | FK |
| `sourceFingerprint` | `TEXT` | 是 | unique |
| `sourceManifest` | `TEXT` | 是 | default: '[]' |
| `status` | `TEXT` | 是 | default: 'ready' |
| `appliedSummary` | `TEXT` | 是 | default: '{}' |
| `issues` | `TEXT` | 是 | default: '[]' |
| `planId` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### FeedbackPlan

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `structureVersion` | `INTEGER` | 是 | default: 1 |
| `id` | `TEXT` | 是 | PK |
| `displayName` | `TEXT` | 否 |  |
| `basedOnPlanId` | `TEXT` | 否 | FK |
| `type` | `TEXT` | 是 |  |
| `outputRequirement` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'draft' |
| `semesterId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 否 | FK |
| `sessionId` | `TEXT` | 否 | FK |
| `rangeStartSessionId` | `TEXT` | 否 | FK |
| `rangeEndSessionId` | `TEXT` | 否 | FK |
| `inputFingerprint` | `TEXT` | 是 |  |
| `inputSnapshot` | `TEXT` | 是 | default: '{}' |
| `generationMode` | `TEXT` | 是 | default: 'standard' |
| `generationApproach` | `TEXT` | 是 | default: 'legacy' |
| `generationStartedAt` | `DATETIME` | 否 |  |
| `generationCompletedAt` | `DATETIME` | 否 |  |
| `generationElapsedMs` | `INTEGER` | 是 | default: 0 |
| `generationRunStartedAt` | `DATETIME` | 否 |  |
| `planRevision` | `INTEGER` | 是 | default: 1 |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `approvedAt` | `DATETIME` | 否 |  |
| `exportedAt` | `DATETIME` | 否 |  |
| `archivedAt` | `DATETIME` | 否 |  |
| `batchId` | `TEXT` | 否 | FK |
| `batchOrder` | `INTEGER` | 否 |  |

复合唯一约束：`batchId + classId`、`batchId + batchOrder`。

### FeedbackPlanBatch

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `displayName` | `TEXT` | 否 |  |
| `basedOnBatchId` | `TEXT` | 否 | FK |
| `requestKey` | `TEXT` | 是 | unique |
| `semesterId` | `TEXT` | 是 | FK |
| `type` | `TEXT` | 是 |  |
| `outputRequirement` | `TEXT` | 是 |  |
| `generationMode` | `TEXT` | 是 | default: 'standard' |
| `generationApproach` | `TEXT` | 是 | default: 'legacy' |
| `status` | `TEXT` | 是 | default: 'draft' |
| `currentPlanId` | `TEXT` | 否 |  |
| `failedPlanId` | `TEXT` | 否 |  |
| `sharedLessonRevisionId` | `TEXT` | 否 | FK |
| `planRevision` | `INTEGER` | 是 | default: 1 |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `archivedAt` | `DATETIME` | 否 |  |


### FeedbackPlanBatchExportRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `batchId` | `TEXT` | 是 | FK |
| `mode` | `TEXT` | 是 |  |
| `itemManifest` | `TEXT` | 是 | default: '[]' |
| `manifestHash` | `TEXT` | 是 |  |
| `workbookSha256` | `TEXT` | 是 |  |
| `isRepeat` | `BOOLEAN` | 是 | default: false |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### FeedbackPlanItem

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `planId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 否 | FK |
| `classId` | `TEXT` | 否 |  |
| `sessionId` | `TEXT` | 否 |  |
| `contextSnapshot` | `TEXT` | 是 | default: '{}' |
| `status` | `TEXT` | 是 | default: 'evidence_ready' |
| `generationError` | `TEXT` | 否 |  |
| `generationConfigSnapshot` | `TEXT` | 是 | default: '{}' |
| `generationExecutionSnapshot` | `TEXT` | 是 | default: '{}' |
| `evidenceSnapshot` | `TEXT` | 是 | default: '{}' |
| `compositionSnapshot` | `TEXT` | 是 | default: '{}' |
| `auditSnapshot` | `TEXT` | 是 | default: '{}' |
| `finalText` | `TEXT` | 否 |  |
| `finalTextHash` | `TEXT` | 否 |  |
| `selectedGenerationId` | `TEXT` | 否 | FK |
| `reviewMode` | `TEXT` | 是 | default: 'model' |
| `generationStartedAt` | `DATETIME` | 否 |  |
| `generationCompletedAt` | `DATETIME` | 否 |  |
| `generationDurationMs` | `INTEGER` | 否 |  |
| `itemRevision` | `INTEGER` | 是 | default: 1 |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `approvedAt` | `DATETIME` | 否 |  |
| `exportedAt` | `DATETIME` | 否 |  |

复合唯一约束：`planId + studentId`。

### FeedbackRecordingReview

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `itemId` | `TEXT` | 是 | PK, FK |
| `recordingId` | `TEXT` | 是 | PK, FK |
| `itemRevision` | `INTEGER` | 是 | PK |
| `recordingUpdatedAt` | `DATETIME` | 是 | PK |
| `decision` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`itemId + recordingId + itemRevision + recordingUpdatedAt`。

### FeedbackTextRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `itemId` | `TEXT` | 是 | PK, FK |
| `revision` | `INTEGER` | 是 | PK |
| `reviewMode` | `TEXT` | 是 |  |
| `finalText` | `TEXT` | 是 |  |
| `finalTextHash` | `TEXT` | 否 |  |
| `status` | `TEXT` | 是 |  |
| `savedAt` | `DATETIME` | 是 |  |

复合唯一约束：`itemId + revision`。

### GenerationRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `taskType` | `TEXT` | 是 |  |
| `stage` | `TEXT` | 是 |  |
| `lifecycle` | `TEXT` | 是 | default: 'hot' |
| `semesterId` | `TEXT` | 否 |  |
| `classId` | `TEXT` | 否 |  |
| `sessionId` | `TEXT` | 否 |  |
| `studentId` | `TEXT` | 否 |  |
| `operationKey` | `TEXT` | 否 |  |
| `sourceRefs` | `TEXT` | 是 | default: '[]' |
| `sourceFingerprint` | `TEXT` | 是 |  |
| `promptVersion` | `TEXT` | 是 |  |
| `modelName` | `TEXT` | 是 |  |
| `modelRole` | `TEXT` | 否 |  |
| `modelProfileId` | `TEXT` | 否 |  |
| `modelSettings` | `TEXT` | 是 | default: '{}' |
| `inputRevision` | `TEXT` | 否 |  |
| `parentGenerationId` | `TEXT` | 否 | FK |
| `feedbackPlanItemId` | `TEXT` | 否 | FK |
| `variantKey` | `TEXT` | 否 | unique |
| `inputSnapshot` | `TEXT` | 否 |  |
| `outputSnapshot` | `TEXT` | 否 |  |
| `finalText` | `TEXT` | 否 |  |
| `warmSnapshot` | `TEXT` | 否 |  |
| `generatedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `adoptedAt` | `DATETIME` | 否 |  |
| `compactedAt` | `DATETIME` | 否 |  |
| `purgedAt` | `DATETIME` | 否 |  |
| `staleAt` | `DATETIME` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### GroupLesson

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `groupId` | `TEXT` | 是 | FK |
| `title` | `TEXT` | 是 |  |
| `sequence` | `INTEGER` | 是 |  |
| `materialSnapshot` | `TEXT` | 是 | default: '{}' |
| `revision` | `INTEGER` | 是 | default: 0 |
| `confirmedAt` | `DATETIME` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`groupId + sequence`。

### GroupLessonRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `groupLessonId` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `materialSnapshot` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`groupLessonId + revision`。

### GroupLessonSession

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `groupLessonId` | `TEXT` | 是 | FK |
| `sessionId` | `TEXT` | 是 | unique, FK |
| `syncStatus` | `TEXT` | 是 |  |
| `differenceSummary` | `TEXT` | 否 |  |
| `comparable` | `BOOLEAN` | 是 | default: true |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`groupLessonId + sessionId`。

### Label

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `name` | `TEXT` | 是 | unique |


### LessonQuestionShortlistItem

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `targetSessionId` | `TEXT` | 是 | FK |
| `questionId` | `TEXT` | 是 | FK |
| `pinnedVersionId` | `TEXT` | 否 | FK |
| `status` | `TEXT` | 是 | default: 'shortlisted' |
| `sortOrder` | `INTEGER` | 是 | default: 0 |
| `selectionReason` | `TEXT` | 否 |  |
| `selectionSourceRef` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`targetSessionId + questionId`。

### MemoryCompactionRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `classId` | `TEXT` | 是 |  |
| `semesterId` | `TEXT` | 否 |  |
| `fromSessionId` | `TEXT` | 否 |  |
| `toSessionId` | `TEXT` | 否 |  |
| `phase` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `sourceFingerprint` | `TEXT` | 是 |  |
| `affectedCount` | `INTEGER` | 是 | default: 0 |
| `resultJson` | `TEXT` | 否 |  |
| `rollbackPayload` | `TEXT` | 否 |  |
| `undoUntil` | `DATETIME` | 否 |  |
| `failureCode` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `completedAt` | `DATETIME` | 否 |  |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`classId + phase + sourceFingerprint`。

### OpportunityWindowInvalidation

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `windowId` | `TEXT` | 是 | PK, FK |
| `invalidatedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `reason` | `TEXT` | 是 |  |


### PaperIntakeBatch

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `idempotencyKey` | `TEXT` | 是 | unique |
| `title` | `TEXT` | 是 |  |
| `sourceMaterialId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 否 | FK |
| `sessionId` | `TEXT` | 否 | FK |
| `status` | `TEXT` | 是 | default: 'open' |
| `splitCheckpointJson` | `TEXT` | 是 | default: '{}' |
| `createdBy` | `TEXT` | 是 | default: 'teacher' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### PaperSetRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `paperKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `requestKey` | `TEXT` | 是 | unique |
| `requestHash` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `basketRevisionId` | `TEXT` | 是 | FK |
| `basketContentHash` | `TEXT` | 是 |  |
| `ownerKey` | `TEXT` | 是 |  |
| `approvedBy` | `TEXT` | 是 |  |
| `approvedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`paperKey + revision`。

### Question

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `subject` | `TEXT` | 是 | default: 'chemistry' |
| `level` | `TEXT` | 是 | default: 'L0' |
| `currentVersionId` | `TEXT` | 否 |  |
| `parentQuestionId` | `TEXT` | 否 | FK |
| `analysisStatus` | `TEXT` | 是 | default: 'complete' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### QuestionAnnotation

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `questionId` | `TEXT` | 是 | FK |
| `questionVersionId` | `TEXT` | 否 | FK |
| `dimension` | `TEXT` | 是 |  |
| `tag` | `TEXT` | 是 |  |
| `description` | `TEXT` | 否 |  |
| `evidence` | `TEXT` | 否 |  |
| `targetPart` | `TEXT` | 否 |  |
| `source` | `TEXT` | 是 |  |
| `supersedesId` | `TEXT` | 否 | FK |
| `isActive` | `BOOLEAN` | 是 | default: true |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### QuestionAsset

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `assetKind` | `TEXT` | 是 |  |
| `mimeType` | `TEXT` | 是 |  |
| `sizeBytes` | `INTEGER` | 是 |  |
| `width` | `INTEGER` | 否 |  |
| `height` | `INTEGER` | 否 |  |
| `sha256` | `TEXT` | 是 | unique |
| `relativeLocator` | `TEXT` | 是 |  |
| `derivedFromAssetId` | `TEXT` | 否 | FK |
| `derivationMetaJson` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### QuestionBasketItem

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `basketRevisionId` | `TEXT` | 是 | FK |
| `position` | `INTEGER` | 是 |  |
| `questionId` | `TEXT` | 是 | FK |
| `versionId` | `TEXT` | 是 | FK |
| `versionHash` | `TEXT` | 是 |  |
| `sourceRefsJson` | `TEXT` | 是 |  |

复合唯一约束：`basketRevisionId + questionId`、`basketRevisionId + position`。

### QuestionBasketRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `basketKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `requestKey` | `TEXT` | 是 | unique |
| `requestHash` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `selectionJson` | `TEXT` | 是 |  |
| `contentHash` | `TEXT` | 是 |  |
| `ownerKey` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`basketKey + revision`。

### QuestionCaptureDraft

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `materialId` | `TEXT` | 是 | FK |
| `questionNo` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `candidateJson` | `TEXT` | 是 |  |
| `reason` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### QuestionConcept

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `dimension` | `TEXT` | 是 |  |
| `tag` | `TEXT` | 是 |  |
| `definition` | `TEXT` | 是 |  |
| `aliasesJson` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`dimension + tag + revision`。

### QuestionResearchLink

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `kind` | `TEXT` | 是 |  |
| `leftKey` | `TEXT` | 是 |  |
| `rightKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `active` | `BOOLEAN` | 是 | default: true |
| `note` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`kind + leftKey + rightKey + revision`。

### QuestionSourceAppearance

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `materialId` | `TEXT` | 是 | FK |
| `questionId` | `TEXT` | 是 | FK |
| `locatorFingerprint` | `TEXT` | 是 |  |
| `questionNo` | `TEXT` | 是 |  |
| `sectionTitle` | `TEXT` | 否 |  |
| `pageStart` | `INTEGER` | 否 |  |
| `pageEnd` | `INTEGER` | 否 |  |
| `hasCrossPage` | `BOOLEAN` | 是 | default: false |
| `hasSharedStem` | `BOOLEAN` | 是 | default: false |
| `regionsJson` | `TEXT` | 是 | default: '[]' |
| `maxScore` | `REAL` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`materialId + locatorFingerprint`。

### QuestionTagProposal

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `batch` | `TEXT` | 是 |  |
| `questionId` | `TEXT` | 是 |  |
| `versionId` | `TEXT` | 是 |  |
| `dimension` | `TEXT` | 是 |  |
| `tag` | `TEXT` | 是 |  |
| `part` | `TEXT` | 否 |  |
| `evidence` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `reviewedAt` | `DATETIME` | 否 |  |
| `acceptedTag` | `TEXT` | 否 |  |
| `peerQuestionId` | `TEXT` | 否 |  |
| `peerVersionId` | `TEXT` | 否 |  |
| `annotationId` | `TEXT` | 否 |  |


### QuestionUsageRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `questionId` | `TEXT` | 是 | FK |
| `questionVersionId` | `TEXT` | 否 | FK |
| `sessionId` | `TEXT` | 否 | FK |
| `usageKind` | `TEXT` | 是 |  |
| `occurredAt` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### QuestionVersion

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `questionId` | `TEXT` | 是 | FK |
| `versionNumber` | `INTEGER` | 是 |  |
| `changeKind` | `TEXT` | 是 |  |
| `sharedStemText` | `TEXT` | 否 |  |
| `stemText` | `TEXT` | 是 |  |
| `optionsJson` | `TEXT` | 是 | default: '[]' |
| `answerText` | `TEXT` | 否 |  |
| `analysisText` | `TEXT` | 否 |  |
| `analysisStatus` | `TEXT` | 是 | default: 'complete' |
| `originalImageAssetId` | `TEXT` | 否 | FK |
| `diagramAssetIdsJson` | `TEXT` | 是 | default: '[]' |
| `createdBy` | `TEXT` | 是 |  |
| `changeNote` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`questionId + versionNumber`。

### RecordingTranscript

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `recordingId` | `TEXT` | 是 | PK, FK |
| `transcript` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### RenewalCycle

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `requestKey` | `TEXT` | 是 | unique |
| `requestHash` | `TEXT` | 是 |  |
| `semesterId` | `TEXT` | 是 |  |
| `name` | `TEXT` | 是 |  |
| `startsOn` | `TEXT` | 是 |  |
| `endsOn` | `TEXT` | 是 |  |
| `targetCount` | `INTEGER` | 是 |  |
| `scopeJson` | `TEXT` | 是 |  |
| `rosterFingerprint` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### RenewalRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `cycleId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `included` | `BOOLEAN` | 是 |  |
| `intent` | `TEXT` | 是 |  |
| `paymentStatus` | `TEXT` | 是 |  |
| `intentRef` | `TEXT` | 否 |  |
| `paymentRef` | `TEXT` | 否 |  |
| `changeReason` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`cycleId + studentId + revision`。

### RenewalTargetRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `cycleId` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `targetCount` | `INTEGER` | 是 |  |
| `reason` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`cycleId + revision`。

### ReportSelectionSnapshot

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `reportKind` | `TEXT` | 是 |  |
| `filtersJson` | `TEXT` | 是 |  |
| `selectedIdsJson` | `TEXT` | 是 |  |
| `denominatorMode` | `TEXT` | 是 |  |
| `dataFingerprint` | `TEXT` | 是 |  |
| `snapshotSummaryJson` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### RewardEntry

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `settlementId` | `TEXT` | 否 | FK |
| `sourceEventId` | `TEXT` | 否 | unique |
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `period` | `TEXT` | 是 |  |
| `sourceKey` | `TEXT` | 是 |  |
| `ruleSnapshot` | `TEXT` | 是 |  |
| `points` | `INTEGER` | 是 |  |
| `reversalOf` | `TEXT` | 否 | unique |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + period + sourceKey`。

### RewardSettlement

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `classId` | `TEXT` | 是 |  |
| `period` | `TEXT` | 是 |  |
| `ruleVersion` | `TEXT` | 是 |  |
| `ruleSnapshot` | `TEXT` | 是 |  |
| `previewHash` | `TEXT` | 是 | unique |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`classId + period`。

### SavedReportView

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `name` | `TEXT` | 是 |  |
| `reportKind` | `TEXT` | 是 |  |
| `viewMode` | `TEXT` | 是 |  |
| `filtersJson` | `TEXT` | 是 |  |
| `denominatorMode` | `TEXT` | 是 | default: 'submitted' |
| `selectionSnapshotId` | `TEXT` | 否 | FK |
| `frozenSnapshotJson` | `TEXT` | 否 |  |
| `dataFingerprint` | `TEXT` | 否 |  |
| `snapshotTakenAt` | `DATETIME` | 否 |  |
| `createdBy` | `TEXT` | 是 | default: 'teacher' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### School

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `name` | `TEXT` | 是 |  |
| `region` | `TEXT` | 是 |  |

复合唯一约束：`region + name`。

### SchoolExamResult

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `identityId` | `TEXT` | 是 | FK |
| `examKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `examDate` | `TEXT` | 是 |  |
| `examType` | `TEXT` | 是 |  |
| `subject` | `TEXT` | 是 |  |
| `cohortScope` | `TEXT` | 否 |  |
| `cohortKey` | `TEXT` | 否 |  |
| `rankConvention` | `TEXT` | 否 |  |
| `rank` | `INTEGER` | 否 |  |
| `participantCount` | `INTEGER` | 否 |  |
| `rawScore` | `REAL` | 否 |  |
| `rawMaxScore` | `REAL` | 否 |  |
| `assignedScore` | `REAL` | 否 |  |
| `assignedMaxScore` | `REAL` | 否 |  |
| `evidenceRef` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + examKey + revision`。

### ScoringRuleActivation

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `scopeKey` | `TEXT` | 是 | unique |
| `rulesId` | `TEXT` | 是 | FK |
| `activatedBy` | `TEXT` | 是 |  |
| `activatedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `note` | `TEXT` | 否 |  |


### ScoringRuleActivationHistory

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `scopeKey` | `TEXT` | 是 |  |
| `rulesId` | `TEXT` | 是 | FK |
| `activatedBy` | `TEXT` | 是 |  |
| `activatedAt` | `DATETIME` | 是 |  |
| `note` | `TEXT` | 否 |  |


### ScoringRuleVersion

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `version` | `TEXT` | 是 | unique |
| `algorithmVersion` | `TEXT` | 是 |  |
| `configJson` | `TEXT` | 是 |  |
| `contentHash` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### Semester

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `name` | `TEXT` | 是 |  |
| `startDate` | `TEXT` | 是 |  |
| `endDate` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `deletedAt` | `DATETIME` | 否 |  |
| `nextSchoolLessonNumber` | `INTEGER` | 是 | default: 1 |
| `feedbackScriptLibraryName` | `TEXT` | 否 |  |
| `feedbackScriptLibraryJson` | `TEXT` | 否 |  |
| `feedbackScriptLibraryUpdatedAt` | `DATETIME` | 否 |  |


### SessionMetric

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `date` | `TEXT` | 是 |  |
| `scoreA` | `REAL` | 否 |  |
| `scoreB` | `INTEGER` | 否 |  |
| `scoreC` | `INTEGER` | 否 |  |
| `scoreD` | `INTEGER` | 否 |  |
| `rawScore` | `REAL` | 否 |  |
| `maxScore` | `REAL` | 否 |  |
| `assessmentStatus` | `TEXT` | 否 |  |
| `conversionRuleVersion` | `TEXT` | 否 |  |
| `operator` | `TEXT` | 是 |  |
| `sessionId` | `TEXT` | 否 | FK |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`studentId + sessionId`。

### SessionMetricHistory

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `metricId` | `TEXT` | 是 |  |
| `studentId` | `TEXT` | 是 |  |
| `date` | `TEXT` | 是 |  |
| `scoreA` | `REAL` | 否 |  |
| `scoreB` | `INTEGER` | 否 |  |
| `scoreC` | `INTEGER` | 否 |  |
| `scoreD` | `INTEGER` | 否 |  |
| `rawScore` | `REAL` | 否 |  |
| `maxScore` | `REAL` | 否 |  |
| `assessmentStatus` | `TEXT` | 否 |  |
| `conversionRuleVersion` | `TEXT` | 否 |  |
| `sessionConfigSnapshot` | `TEXT` | 否 |  |
| `operator` | `TEXT` | 是 |  |
| `sessionId` | `TEXT` | 否 |  |
| `archivedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `changeType` | `TEXT` | 是 |  |


### SessionRecording

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sessionId` | `TEXT` | 是 | FK |
| `sourceType` | `TEXT` | 是 | default: 'step' |
| `sourceSessionId` | `TEXT` | 否 |  |
| `transferId` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 | default: 'receiving' |
| `totalSegments` | `INTEGER` | 是 |  |
| `receivedSegments` | `INTEGER` | 是 | default: 0 |
| `totalBytes` | `INTEGER` | 是 | default: 0 |
| `manifestSha256` | `TEXT` | 否 |  |
| `diarizeTaskIds` | `TEXT` | 是 | default: '[]' |
| `transcriptDraftId` | `TEXT` | 否 | unique, FK |
| `processingErrorCode` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `completedAt` | `DATETIME` | 否 |  |

复合唯一约束：`sourceType + transferId + revision`。

### SessionRecordingSegment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `recordingId` | `TEXT` | 是 | FK |
| `segmentIndex` | `INTEGER` | 是 |  |
| `startedOffsetMs` | `INTEGER` | 是 |  |
| `durationMs` | `INTEGER` | 是 |  |
| `mimeType` | `TEXT` | 是 |  |
| `sizeBytes` | `INTEGER` | 是 |  |
| `sha256` | `TEXT` | 是 |  |
| `relativeLocator` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`recordingId + segmentIndex`。

### SourceMaterial

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sha256` | `TEXT` | 是 | unique |
| `title` | `TEXT` | 是 |  |
| `sourceKind` | `TEXT` | 是 |  |
| `fileAssetId` | `TEXT` | 是 | FK |
| `mimeType` | `TEXT` | 是 |  |
| `pageCount` | `INTEGER` | 否 |  |
| `usageScope` | `TEXT` | 是 | default: 'private_teaching' |
| `originNote` | `TEXT` | 否 |  |
| `pagesJson` | `TEXT` | 是 | default: '[]' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### StepBridgeTransfer

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `direction` | `TEXT` | 是 |  |
| `channel` | `TEXT` | 是 | default: 'ios_nearby' |
| `bundleSha256` | `TEXT` | 否 |  |
| `pairId` | `TEXT` | 否 |  |
| `transferId` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `stepSessionId` | `TEXT` | 否 |  |
| `sessionId` | `TEXT` | 是 | FK |
| `presetSnapshot` | `TEXT` | 否 |  |
| `draftId` | `TEXT` | 否 | unique, FK |
| `status` | `TEXT` | 是 |  |
| `resultCode` | `TEXT` | 否 |  |
| `studentCount` | `INTEGER` | 是 | default: 0 |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `committedAt` | `DATETIME` | 否 |  |

复合唯一约束：`direction + transferId + revision`。

### StepCardAssignment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `sessionId` | `TEXT` | 是 | PK, FK |
| `assignmentId` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 否 |  |
| `cardId` | `TEXT` | 是 |  |
| `atomicNumber` | `INTEGER` | 是 |  |
| `assignedAt` | `TEXT` | 是 |  |
| `replacedAt` | `TEXT` | 否 |  |
| `returnedAt` | `TEXT` | 否 |  |
| `issuedAt` | `TEXT` | 否 |  |
| `sourceRevision` | `INTEGER` | 是 |  |

复合唯一约束：`sessionId + assignmentId`。

### StepElementEncounter

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `teacherRevision` | `INTEGER` | 是 | default: 0 |
| `teacherEditHistory` | `TEXT` | 是 | default: '[]' |
| `assignmentId` | `TEXT` | 否 |  |
| `sourceRevision` | `INTEGER` | 是 | default: 0 |
| `segmentIndex` | `INTEGER` | 否 |  |
| `segmentOffsetMs` | `INTEGER` | 否 |  |
| `deletedAt` | `TEXT` | 否 |  |
| `id` | `TEXT` | 是 | PK |
| `sessionId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 否 | FK |
| `studentNumber` | `TEXT` | 否 |  |
| `studentName` | `TEXT` | 否 |  |
| `stepSessionId` | `TEXT` | 否 |  |
| `transferId` | `TEXT` | 否 |  |
| `encounterId` | `TEXT` | 是 |  |
| `elementNumber` | `INTEGER` | 是 |  |
| `elementSymbol` | `TEXT` | 是 |  |
| `elementName` | `TEXT` | 是 |  |
| `action` | `TEXT` | 是 |  |
| `cardUid` | `TEXT` | 否 |  |
| `occurredAt` | `TEXT` | 是 |  |
| `endedAt` | `TEXT` | 否 |  |
| `knowledgePointName` | `TEXT` | 否 |  |
| `recordingId` | `TEXT` | 否 | FK |
| `audioOffsetMs` | `INTEGER` | 否 |  |
| `endedAudioOffsetMs` | `INTEGER` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`sessionId + encounterId`。

### Student

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `name` | `TEXT` | 是 |  |
| `studentId` | `TEXT` | 是 | unique |
| `gender` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### StudentClassEnrollment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `semesterId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 是 | FK |
| `rosterStatus` | `TEXT` | 是 | default: 'ACTIVE' |
| `statusEffectiveAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`studentId + semesterId`。

### StudentLabel

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `studentId` | `TEXT` | 是 | FK |
| `labelId` | `TEXT` | 是 | FK |

复合唯一约束：`studentId + labelId`。

### StudentPaperReceipt

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `batchId` | `TEXT` | 是 | FK |
| `studentId` | `TEXT` | 否 | FK |
| `claimedName` | `TEXT` | 否 |  |
| `status` | `TEXT` | 是 |  |
| `fileAssetId` | `TEXT` | 否 | FK |
| `expectedPages` | `INTEGER` | 否 |  |
| `receivedPagesJson` | `TEXT` | 是 | default: '[]' |
| `missingPagesJson` | `TEXT` | 是 | default: '[]' |
| `issueNote` | `TEXT` | 否 |  |
| `archivedResponseCount` | `INTEGER` | 是 | default: 0 |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### StudentPhoto

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `sourceType` | `TEXT` | 是 |  |
| `sourceId` | `TEXT` | 否 |  |
| `mimeType` | `TEXT` | 是 |  |
| `sizeBytes` | `INTEGER` | 是 |  |
| `width` | `INTEGER` | 否 |  |
| `height` | `INTEGER` | 否 |  |
| `sha256` | `TEXT` | 是 |  |
| `relativeLocator` | `TEXT` | 是 |  |
| `avatarSha256` | `TEXT` | 是 |  |
| `avatarRelativeLocator` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |
| `reviewedAt` | `DATETIME` | 否 |  |
| `deletedAt` | `DATETIME` | 否 |  |

复合唯一约束：`studentId + sha256`。

### StudentQuestionResponse

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `requestHash` | `TEXT` | 否 |  |
| `id` | `TEXT` | 是 | PK |
| `idempotencyKey` | `TEXT` | 是 | unique |
| `questionId` | `TEXT` | 是 | FK |
| `questionVersionId` | `TEXT` | 是 | FK |
| `sourceAppearanceId` | `TEXT` | 否 | FK |
| `studentId` | `TEXT` | 是 | FK |
| `classId` | `TEXT` | 否 | FK |
| `sessionId` | `TEXT` | 否 | FK |
| `occurredAt` | `TEXT` | 是 |  |
| `submissionStatus` | `TEXT` | 是 |  |
| `assistLevel` | `TEXT` | 是 |  |
| `outcome` | `TEXT` | 是 |  |
| `classification` | `TEXT` | 是 |  |
| `initialAnswerText` | `TEXT` | 否 |  |
| `initialImageAssetId` | `TEXT` | 否 | FK |
| `initialLocatorJson` | `TEXT` | 否 |  |
| `promptsJson` | `TEXT` | 是 | default: '[]' |
| `revisedAnswerText` | `TEXT` | 否 |  |
| `revisedImageAssetId` | `TEXT` | 否 | FK |
| `score` | `REAL` | 否 |  |
| `maxScore` | `REAL` | 否 |  |
| `aiDiagnosisJson` | `TEXT` | 否 |  |
| `teacherComment` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### StudentSchoolIdentity

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `schoolId` | `TEXT` | 是 | FK |
| `grade` | `TEXT` | 是 |  |
| `administrativeClass` | `TEXT` | 是 |  |
| `effectiveFrom` | `TEXT` | 是 |  |
| `effectiveThrough` | `TEXT` | 是 |  |
| `evidenceRef` | `TEXT` | 是 |  |
| `confirmedBy` | `TEXT` | 是 |  |
| `confirmedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### SystemLog

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `action` | `TEXT` | 是 |  |
| `targetType` | `TEXT` | 是 |  |
| `targetId` | `TEXT` | 否 |  |
| `targetName` | `TEXT` | 否 |  |
| `detail` | `TEXT` | 是 | default: '{}' |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### TeacherObservation

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `studentId` | `TEXT` | 是 | FK |
| `kind` | `TEXT` | 是 |  |
| `topic` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `evidenceSummary` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'new' |
| `analysisVersion` | `TEXT` | 是 |  |
| `firstDetectedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `lastDetectedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `statusChangedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`studentId + kind + topic`。

### TeacherObservationSource

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `observationId` | `TEXT` | 是 | PK, FK |
| `communicationId` | `TEXT` | 是 | PK, FK |
| `relatedSessionId` | `TEXT` | 否 | FK |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`observationId + communicationId`。

### TeacherTask

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `planId` | `TEXT` | 是 | FK |
| `planItemId` | `TEXT` | 否 | FK |
| `studentId` | `TEXT` | 否 | FK |
| `classId` | `TEXT` | 是 | FK |
| `action` | `TEXT` | 是 |  |
| `promiseExcerpt` | `TEXT` | 否 |  |
| `dueType` | `TEXT` | 是 |  |
| `dueDate` | `TEXT` | 否 |  |
| `dueSessionId` | `TEXT` | 否 | FK |
| `estimatedMinutes` | `INTEGER` | 否 |  |
| `status` | `TEXT` | 是 | default: 'pending' |
| `sourceHash` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `approvedAt` | `DATETIME` | 否 |  |
| `completedAt` | `DATETIME` | 否 |  |
| `updatedAt` | `DATETIME` | 是 |  |


### TeachingCommitment

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sourceKey` | `TEXT` | 是 | unique |
| `studentId` | `TEXT` | 是 | FK |
| `action` | `TEXT` | 是 |  |
| `dueDate` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'active' |
| `faceValue` | `INTEGER` | 否 |  |
| `deliverableKind` | `TEXT` | 否 |  |
| `recipientKind` | `TEXT` | 否 |  |
| `promisedAt` | `DATETIME` | 否 |  |
| `promiseConfirmedAt` | `DATETIME` | 否 |  |
| `promiseConfirmedBy` | `TEXT` | 否 |  |
| `promiseEvidenceRef` | `TEXT` | 否 |  |
| `deliveryEvidenceRef` | `TEXT` | 否 |  |
| `cancelledBy` | `TEXT` | 否 |  |
| `ruleVersion` | `TEXT` | 否 |  |
| `effectiveDueAt` | `DATETIME` | 否 |  |
| `renegotiationHistoryJson` | `TEXT` | 是 | default: '[]' |
| `deliveredAt` | `DATETIME` | 否 |  |
| `confirmedAt` | `DATETIME` | 否 |  |
| `confirmedBy` | `TEXT` | 否 |  |
| `cancelledAt` | `DATETIME` | 否 |  |
| `cancelReason` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |


### TeachingDecision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `kind` | `TEXT` | 是 |  |
| `scopeKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `factsJson` | `TEXT` | 是 |  |
| `batchId` | `TEXT` | 是 |  |
| `approvedBy` | `TEXT` | 是 |  |
| `approvedAt` | `DATETIME` | 是 |  |
| `recordedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`kind + scopeKey + revision`。

### TeachingDocument

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sha256` | `TEXT` | 是 |  |
| `kind` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `originalAssetId` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`sha256 + kind`。

### TeachingMemory

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `scopeType` | `TEXT` | 是 |  |
| `scopeId` | `TEXT` | 是 |  |
| `semesterKey` | `TEXT` | 是 |  |
| `semesterId` | `TEXT` | 否 |  |
| `memoryTier` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 | default: 'confirmed' |
| `content` | `TEXT` | 是 |  |
| `sourceRefs` | `TEXT` | 是 | default: '[]' |
| `sourceFingerprint` | `TEXT` | 是 |  |
| `effectiveThrough` | `TEXT` | 否 |  |
| `generatedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `confirmedAt` | `DATETIME` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`scopeType + scopeId + semesterKey + memoryTier`。

### TeachingSection

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `documentId` | `TEXT` | 是 | FK |
| `ordinal` | `INTEGER` | 是 |  |
| `locator` | `TEXT` | 是 |  |
| `originalText` | `TEXT` | 是 |  |

复合唯一约束：`documentId + ordinal`。

### TeachingSectionRevision

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sectionId` | `TEXT` | 是 | FK |
| `revision` | `INTEGER` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `body` | `TEXT` | 是 |  |
| `depth` | `INTEGER` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `tagsJson` | `TEXT` | 是 |  |
| `questionsJson` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`sectionId + revision`。

### TeachingSkillRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `requestKey` | `TEXT` | 是 | unique |
| `inputHash` | `TEXT` | 是 |  |
| `semesterId` | `TEXT` | 是 |  |
| `classId` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `recordJson` | `TEXT` | 是 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### TeachingSummaryCache

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `scopeType` | `TEXT` | 是 |  |
| `scopeKey` | `TEXT` | 是 |  |
| `includeCommunications` | `BOOLEAN` | 是 |  |
| `sourceFingerprint` | `TEXT` | 是 |  |
| `resultJson` | `TEXT` | 是 |  |
| `promptVersion` | `TEXT` | 是 |  |
| `modelName` | `TEXT` | 是 |  |
| `generatedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`scopeType + scopeKey + includeCommunications`。

### TeachingWorkRecord

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `workKey` | `TEXT` | 是 |  |
| `revision` | `INTEGER` | 是 |  |
| `semesterId` | `TEXT` | 是 |  |
| `studentId` | `TEXT` | 是 | FK |
| `kind` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `title` | `TEXT` | 是 |  |
| `plan` | `TEXT` | 是 |  |
| `dueAt` | `DATETIME` | 否 |  |
| `actualStart` | `DATETIME` | 否 |  |
| `actualEnd` | `DATETIME` | 否 |  |
| `executionRef` | `TEXT` | 否 |  |
| `reviewRef` | `TEXT` | 否 |  |
| `outcome` | `TEXT` | 否 |  |
| `changeReason` | `TEXT` | 是 |  |
| `actorKind` | `TEXT` | 是 |  |
| `actorId` | `TEXT` | 是 |  |
| `recordedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`workKey + revision`。

### WeComHandoffPackage

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `sourceId` | `TEXT` | 是 |  |
| `conversationId` | `TEXT` | 否 |  |
| `packageId` | `TEXT` | 是 |  |
| `packageSha256` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `outcome` | `TEXT` | 否 |  |
| `code` | `TEXT` | 否 |  |
| `messageCount` | `INTEGER` | 是 |  |
| `selectedStudentId` | `TEXT` | 否 | FK |
| `rootPackageId` | `TEXT` | 否 |  |
| `parentPackageId` | `TEXT` | 否 |  |
| `revisionNumber` | `INTEGER` | 是 | default: 1 |
| `receiptId` | `TEXT` | 否 |  |
| `producedAt` | `DATETIME` | 是 |  |
| `firstSeenAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `lastAttemptAt` | `DATETIME` | 否 |  |
| `processedAt` | `DATETIME` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`sourceId + packageId + packageSha256`。

### WeComImportChange

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `operationId` | `TEXT` | 是 | FK |
| `entityType` | `TEXT` | 是 |  |
| `entityId` | `TEXT` | 是 |  |
| `studentId` | `TEXT` | 否 |  |
| `labelId` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |

复合唯一约束：`operationId + entityType + entityId`。

### WeComImportOperation

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `runId` | `TEXT` | 是 | FK |
| `batchKey` | `TEXT` | 是 |  |
| `conversationId` | `TEXT` | 是 |  |
| `conversationTitle` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `messageCount` | `INTEGER` | 是 |  |
| `candidateStudentIds` | `TEXT` | 是 | default: '[]' |
| `communicationCount` | `INTEGER` | 是 | default: 0 |
| `labelCount` | `INTEGER` | 是 | default: 0 |
| `candidateJson` | `TEXT` | 否 |  |
| `extractedAt` | `DATETIME` | 否 |  |
| `attemptCount` | `INTEGER` | 是 | default: 0 |
| `failureCode` | `TEXT` | 否 |  |
| `reviewReasonCodes` | `TEXT` | 否 |  |
| `modelName` | `TEXT` | 否 |  |
| `finishReason` | `TEXT` | 否 |  |
| `promptVersion` | `TEXT` | 否 |  |
| `promptTokens` | `INTEGER` | 否 |  |
| `reasoningTokens` | `INTEGER` | 否 |  |
| `completionTokens` | `INTEGER` | 否 |  |
| `responseCharacters` | `INTEGER` | 否 |  |
| `startedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `completedAt` | `DATETIME` | 否 |  |
| `rolledBackAt` | `DATETIME` | 否 |  |

复合唯一约束：`runId + batchKey`。

### WeComImportRun

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `status` | `TEXT` | 是 |  |
| `windowStartedAt` | `DATETIME` | 是 |  |
| `windowEndedAt` | `DATETIME` | 是 |  |
| `conversationCount` | `INTEGER` | 是 | default: 0 |
| `messageCount` | `INTEGER` | 是 | default: 0 |
| `batchCount` | `INTEGER` | 是 | default: 0 |
| `communicationCount` | `INTEGER` | 是 | default: 0 |
| `labelCount` | `INTEGER` | 是 | default: 0 |
| `startedAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `completedAt` | `DATETIME` | 否 |  |
| `rolledBackAt` | `DATETIME` | 否 |  |
| `cancelRequestedAt` | `DATETIME` | 否 |  |
| `cancelMode` | `TEXT` | 否 |  |


### WeComImportState

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `initializedAfter` | `DATETIME` | 是 |  |
| `lastSucceededUntil` | `DATETIME` | 否 |  |
| `activeRunId` | `TEXT` | 否 |  |
| `activeRunStartedAt` | `DATETIME` | 否 |  |
| `updatedAt` | `DATETIME` | 是 |  |


### WeComMessageReceipt

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `messageId` | `TEXT` | 是 | PK |
| `conversationId` | `TEXT` | 是 | PK |
| `sentAt` | `DATETIME` | 否 |  |
| `contentHash` | `TEXT` | 是 |  |
| `status` | `TEXT` | 是 |  |
| `promptVersion` | `TEXT` | 是 |  |
| `operationId` | `TEXT` | 否 | FK |
| `processedAt` | `DATETIME` | 否 |  |
| `lastError` | `TEXT` | 否 |  |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |

复合唯一约束：`conversationId + messageId`。

### WorkspaceDashboardTile

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `id` | `TEXT` | 是 | PK |
| `ownerKey` | `TEXT` | 是 | default: 'local_teacher' |
| `tabIndex` | `INTEGER` | 是 | default: 0 |
| `slotIndex` | `INTEGER` | 是 |  |
| `width` | `INTEGER` | 是 | default: 1 |
| `height` | `INTEGER` | 是 | default: 1 |
| `title` | `TEXT` | 是 |  |
| `queryId` | `TEXT` | 是 |  |
| `scopeParamsJson` | `TEXT` | 是 |  |
| `savedViewId` | `TEXT` | 否 | FK |
| `createdAt` | `DATETIME` | 是 | default: CURRENT_TIMESTAMP |
| `updatedAt` | `DATETIME` | 是 |  |


### WorkspaceOutlinerPreference

| 字段 | SQLite 类型 | 必填 | 约束 / 默认值 |
|---|---|---|---|
| `ownerKey` | `TEXT` | 是 | PK, default: 'local_teacher' |
| `prefsJson` | `TEXT` | 是 |  |
| `updatedAt` | `DATETIME` | 是 |  |

