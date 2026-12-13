---
name: student-track-after-class
description: Use a local Student Track agent connection to enable/verify local access, import or update student rosters, prepare regular/group sessions (including after recording gaps), and complete post-class work. Use for a teacher's Student Track tasks; do not treat WCG draft filling as sending.
---

# Student Track 课前与课后事务

## Connection & Permission Gates

Use `st-agent catalog` to discover operations, then `st-agent catalog <operation>` for its current input schema. Send one JSON operation through `st-agent call` on stdin (e.g. `node --env-file=.env bin/st-agent.mjs call`), or use the `student_track_catalog` and `student_track_call` MCP tools. Keep the Bearer Token in the process environment or gitignored `.env`, never in a prompt, command argument, task body, or log.

The local Agent API (`http://127.0.0.1:3000/api/agent/v1`) is disabled by default and has no GUI switch. Before the first call:
1. Check whether `STUDENT_TRACK_AGENT_ENABLED=1` and a 32+ char `STUDENT_TRACK_AGENT_TOKEN` exist in the environment or local `.env` **without printing the token value**.
2. If not configured, ask the teacher for permission before writing `STUDENT_TRACK_AGENT_ENABLED="1"` and a locally generated random token to the gitignored `.env` (`chmod 600`). In production or packaged builds, remind the teacher to restart Student Track so the new env takes effect.
3. Never bypass an unreachable or disabled Agent API by reading or writing `dev.db` directly.
4. Before the first business `POST`, explain to the teacher that returned student information and draft text may enter the agent's configured external model and leave this computer. Only after the teacher agrees, set `STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED=1`.
5. Before inbox scanning, transcript analysis, teaching-summary generation, or feedback generation, obtain the operation-specific teacher authorization required by the API (`teacherAcknowledgedExternalProcessing: true`). A scheduled trigger does not supply this authorization by itself.

## Optional MCP Shortcut Setup

If the host already exposes the Student Track MCP tools (`student_track_catalog`, `student_track_call`, `student_track_get_feedback_items`, `student_track_submit_feedback_drafts`), prefer them over shell CLI calls. If MCP is not configured yet, fall back to the CLI (`node --env-file=.env bin/st-agent.mjs`) so the teacher is never blocked.

When the teacher wants to configure a local Stdio MCP server for future sessions:
1. Resolve paths dynamically for the teacher's machine — use the current Student Track directory (never hard-code another user's absolute path). If global `node` is unavailable (e.g., offline bundle installs) or not on the GUI app's `PATH`, point `command` to the actual `node` binary path (or the bundle's portable `node`).
2. Pass `["--env-file=<project-dir>/.env", "<project-dir>/bin/st-agent.mjs", "mcp"]` so the Bearer Token stays in `.env` and is **never** written in plaintext into `mcp_config.json` (e.g. `$HOME/.gemini/config/mcp_config.json` for Antigravity, or the host's equivalent MCP config).
3. Only add `"STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED": "1"` to the MCP `env` block after the teacher explicitly agrees to persistent disclosure for that host, and remind them they can disable access anytime by setting `STUDENT_TRACK_AGENT_ENABLED="0"` in `.env` and restarting Student Track.

## Student Roster Import

Normalize the teacher-provided spreadsheet or table into rows with `studentNumber`, `name`, `classCode`, and optional `gender` and `className`. Call `preview_student_roster_import` first and present its summary and changes in teacher language: new classes, new students, profile updates, transfers, and inactive students that will become active. Do not commit a blocked preview or silently discard rows. Only after the teacher confirms that preview, call `commit_student_roster_import` with the same rows and both fingerprints returned by the preview. A conflict means the source or current roster changed; preview again instead of forcing the old decision.

## Session Preparation, Gap Recovery & Group Lessons

Before creating sessions, read the real state with `list_semesters`, `list_class_groups`, `list_sessions`, and `get_script_library`. Do not guess lesson topics or assume the last recorded lesson number.

- **After a recording gap (do not create placeholder sessions)**: `lessonNumber` increments automatically per class and never reuses deleted numbers. Never create empty placeholder sessions just to force `lessonNumber` to match a target teaching lesson — empty sessions pollute attendance records, recent metric windows, alerts, and teaching summaries. Instead, create the session on its real date, label the actual teaching lesson in `displayLabel`, and explicitly align materials via `GroupLesson.sequence` or `commonMaterialLessonNumber`. If assistant score sheets are used, export the template from Student Track so its lesson number matches the session's real `lessonNumber`.
- **Class-group synchronized sessions**: Always call `preview_session_creation` first. When classes belong to a class group and the recommendation is `choice_required` (e.g. the previous session was independent) or targets a specific lesson number, create the shared lesson first with `create_group_lesson` (pass empty material fields so the server auto-fills the matching lesson from the semester script library, then verify with `get_group_lesson`). Leave the shared lesson as an unconfirmed draft until the teacher explicitly asks to confirm (`confirm_group_lesson`). Then call `create_session` for each class in the group — **lead class first** so daily session codes stay ordered — passing a distinct stable `requestKey` per class and `groupProgressIntent: { type: "lesson", groupLessonId }`.
- **Shared lesson material semantics & recording-driven updates**: Keep the three core material fields distinct and non-overlapping when editing or extracting from classroom transcripts (`update_group_lesson` with `expectedUpdatedAt`):
  - `classroomExplanation`: **Curriculum role** — where this lesson sits in the subject's knowledge system (what it builds on and what later topics/problems it prepares for).
  - `classroomFocus`: **Key exam/learning points & mastery requirements** — concrete concepts or skills, optionally prefixed with the teacher's own mastery-level labels (if defined in the teacher's local private rules; do not invent proprietary institutional frameworks).
  - `classroomContent`: **Actual lesson brief (transcript brief)** — pre-class may hold a brief outline or stay empty; post-class, treat the confirmed classroom recording/transcript as the authoritative source summarizing what was actually taught, key examples, and pacing.
  - When multiple classes in a group have recordings, refine the shared `GroupLesson` draft from the lead class's confirmed transcript for teacher review; record class-specific deviations in that class's own transcript facts or `set_group_lesson_link_details` rather than overwriting the other class.

## Post-Class Intake, Drafts & Feedback Plans

When asked to collect lessons only, use `get_collection_status` with the selected session IDs. For linked classes, use `prepare_group_intake` with the group lesson ID and selected session codes. Keep unassigned files for review and continue clean runs. Inspect STEP bundles and intake issues separately for each class. Continue unaffected work. Leave ambiguous identities unresolved. Stop before creating plans or drafts. For authorized transcription without model analysis, use `process_session_recording` with `transcribeOnly: true` and request `includeTranscript: true` on `get_session_recording` only if needed. Treat transcripts as unconfirmed material.

For a class session, use `list_work` to locate pending work. Read the session and material state before changing it. `prepare_intake` can scan the inbox or reuse confirmed facts. If `get_intake` reports an identity, score, attendance, or PDF conflict, stop that decision and present the issue to the teacher in Student Track; do not guess a match or silently exclude a student. Only when feedback is requested, confirm the explicit student scope and create or reuse a plan with a stable `requestKey`.

- **Harness-first external drafting (preferred when running via an external agent/subagents)**:
  1. Skip `start_generation` (do not invoke Student Track's internal LLM; no ST model API Key is required). For multiple parallel classes using confirmed classroom records, run `prepare_intake` -> `confirm_intake` per class, then call `create_plan` with `runIds: [...]` (or `runId` for a single session) and a stable `requestKey` to create one frozen plan.
  2. Call `student_track_get_feedback_items` (or operation `get_feedback_items`, optionally filtering `itemIds` or `statuses`) to fetch deduplicated materials and evidence in one call.
  3. **Strict per-student context isolation**: When drafting for one student `item`, assemble context using **only** `sessionsById[item.sessionKey]` (that class's session & actual `transcriptFacts`), `materialsByKey[session.materialKey]` (shared material, if `materialKey !== "none"`), and that student's own `item.personalEvidence` + `item.effectiveConfig`. Never mix another class's `transcriptFacts` or another student's `personalEvidence` into the draft. Leave host model selection, worker count, and batching strategy to the host.
  4. Submit 1..200 drafts via `student_track_submit_feedback_drafts` with a stable `requestKey` (which locks `reviewMode: "model"`, protects `teacher_edited` drafts, verifies idempotency on retry, and runs Student Track's deterministic program audit). Inspect per-item outcomes (`saved`, `saved_audit_blocked`, `conflict`, `failed`), use `remainingUnfinishedItemIds` or `statuses: ["evidence_ready"]` to resume only unfinished items.
  5. When a draft needs revision, show the teacher the student, full current draft, and concrete issue in this conversation before rewriting. Fetch saved text using `get_feedback_items` with the affected item IDs and `includeFinalText: true`. For a rejected unsaved item, label the submitted text as unsaved; if empty, say there is no draft. Wait for the teacher’s direction, then revise only the affected items and show the revised text for review. A persistent blocker must be reported; never enter an automatic rewrite loop.
  6. Saving drafts back to Student Track and reporting per-item status completes external drafting. Present-version WCG (`get_wcg_draft_package`) still accepts **only teacher-approved items**; never claim or fabricate teacher approval.
- **Built-in LLM fallback**: Only call `start_generation` if the teacher explicitly asks to use Student Track's built-in LLM pipeline; then poll `get_plan` without text until work stops, using `continue_generation` after interruption and `retry_generation` only for failed items.

When the teacher supplies ordinary classroom notes, locate the intended regular session first and call `parse_classroom_text` with a stable `requestKey`. This creates a pending draft, not confirmed teaching facts. Read it with `get_draft`, show the original text, matched students, scores, attendance, events, communications, corrections, and review warnings, then use `review_draft` only after the teacher confirms or edits that structure. A retry with the same key and text resumes the same draft; never use a new key merely because the response was uncertain.

The agent may organize evidence and submit or revise an unapproved draft, but the teacher always reviews and approves the specific final text in Student Track. After approval, `get_wcg_draft_package` can produce the existing Full-edition no-send package.

## WCG No-Send Draft Filling

If the local WCG agent client is available, discover `draft-package` through `wcg-agent capabilities` and pass the raw package JSON on stdin for preview. Show which items are ready, missing a student-to-conversation mapping, or ambiguous. Do not guess mappings. Only after the teacher authorizes this exact package and either all items or a named subset, call `draft-package --apply` with the unchanged package, optional `itemIds`, and `FILL_DRAFT_PACKAGE:<packageId>` confirmation on stdin. Report each item as filled or needing attention. A filled item exists only in an empty WeCom composer for final teacher review; it is not sent or delivered, and the current WCG agent client cannot send automatically.

## Recovery & State Hygiene

Use `save_checkpoint` at handoff with a stable job ID, a unique request key per revision, current scope, versioned results, open questions and next steps. Start at expected revision zero. Use `list_checkpoints` to find the job and `get_checkpoint` to resume. Check live item revisions and confirmed preferences. Mark uncertain external results `verify_receipt` and reconcile before taking further action. When `get_feedback_items` reports `evidenceUpdatePending`, inspect the added recording for that session before revising any draft. Use `get_feedback_history` to compare versions. After checking the recording, use `review_feedback_recording` for each current item revision, recording whether it needed no change or the new information was incorporated. Never replace a teacher edit or a prefilled message automatically.

Use `record_commitment` with a stable source key, student ID and due date even without a session. Read `list_commitments` and record generated, delivered and answered milestones separately using `record_commitment_stage` with actual evidence references. For rewards, use the teacher's explicit rule and period. Preview first and request confirmation before posting or reversing. For a class use `preview_reward_batch`, `confirm_reward_batch` and `get_class_rewards`. Reconcile individual failures. A card contact alone provides no basis for awarding points. Read `get_card_history` for unreturned cards and unresolved contacts. Only use `correct_step_encounter` after the teacher confirms both owner and topic. Use `list_due_commitments` to find outstanding work by due date.

Keep stable run, plan, and item IDs and the original `requestKey` in the host's private task state. After an uncertain response, read the resource by ID before retrying. Do not persist student text in scheduler configuration. A task is complete only when its returned business state is complete; `needs_attention` requires teacher action and `blocked` requires reading the current resource or correcting input.

## Question Bank & Response Matrix Workflow (No FeedbackPlan Required)

Question-bank operations run independently without creating a `FeedbackPlan` and without an ST internal LLM key:
1. **Ingest & capture**: Upload real original paper/image bytes (`ingest_source_material` with `contentBase64`; never fabricate placeholders when missing), then call `capture_question`. If `state === "needs_attention"`, ask the teacher for coordinates and call `confirm_capture_region`. Never mix student answers into clean stems; use `revise_question_version` for OCR fixes while keeping older responses pinned to their original version.
2. **Record 4-layer responses**: Call `record_question_responses` with stable `idempotencyKey` per response. Keep `initialAnswerText`/`initialImageBase64`, `prompts`, and `revisedAnswerText` separate so `prompted_correct` is never collapsed into `independent_correct`.
3. **Query evidence without a plan**: Use `query_questions` (e.g. `hasPromptedCorrect: true`, `excludeUsedForStudentIds`, `searchText`), `get_question_detail`, or `get_question_matrix` (strictly keeping `independentCorrectRateBySubmitted` and `independentCorrectRateByAssigned` separate).
4. **Shortlist for future lessons**: Use `shortlist_question` for a future `targetSessionId` (check `seenSummary` and `actualUsageCount`, which stays unchanged), inspect via `get_session_shortlist`, and remove via `remove_shortlist_item` without deleting questions or responses.
5. **Discuss report selections (`sel_...`)**: When the teacher shares a `sel_...` code from `/questions`, call `resolve_report_selection` (passing `authorizedStudentIds` / `authorizedClassIds` when scoped) to read both the frozen snapshot and live updates (`dataChangedSinceSnapshot`, `changeSummary`) before recommending next steps.
