---
name: student-track-after-class
description: Use a local Student Track agent connection to import or update student rosters and complete post-class work. Use for a teacher's Student Track tasks; do not treat WCG draft filling as sending.
---

# Student Track 课后事务

Use `st-agent catalog` to discover operations, then `st-agent catalog <operation>` for its current input schema. Send one JSON operation through `st-agent call` on stdin, or use the `student_track_catalog` and `student_track_call` MCP tools. Keep the Bearer Token in the process environment, never in a prompt, command argument, task body or log.

Before a business call, explain to the teacher that returned student information and draft text may enter the agent's configured model and leave this computer. Only after that disclosure set `STUDENT_TRACK_AGENT_DATA_DISCLOSURE_ACKNOWLEDGED=1`. Before inbox scanning, transcript analysis, teaching-summary generation or feedback generation, obtain the operation-specific teacher authorization required by the API. A scheduled trigger does not supply this authorization by itself.

For a student roster, normalize the teacher-provided spreadsheet or table into rows with `studentNumber`, `name`, `classCode`, and optional `gender` and `className`. Call `preview_student_roster_import` first and present its summary and changes in teacher language: new classes, new students, profile updates, transfers, and inactive students that will become active. Do not commit a blocked preview or silently discard rows. Only after the teacher confirms that preview, call `commit_student_roster_import` with the same rows and both fingerprints returned by the preview. A conflict means the source or current roster changed; preview again instead of forcing the old decision.

For a class session, use `list_work` to locate pending work. Read the session and material state before changing it. `prepare_intake` can scan the inbox or reuse confirmed facts. If `get_intake` reports an identity, score, attendance or PDF conflict, stop that decision and present the issue to the teacher in Student Track; do not guess a match or silently exclude a student. For a clean run, confirm the explicit student scope, create or reuse a plan with a stable `requestKey`, then start generation. Poll `get_plan` without text until the work stops; use `continue_generation` after interruption and `retry_generation` only for failed items.

When the teacher supplies ordinary classroom notes, locate the intended regular session first and call `parse_classroom_text` with a stable `requestKey`. This creates a pending draft, not confirmed teaching facts. Read it with `get_draft`, show the original text, matched students, scores, attendance, events, communications, corrections and review warnings, then use `review_draft` only after the teacher confirms or edits that structure. A retry with the same key and text resumes the same draft; never use a new key merely because the response was uncertain.

Read each generated item with `get_plan_item`. The agent may organize evidence and revise an unapproved draft, but the teacher reviews and approves the specific final text in Student Track. After approval, `get_wcg_draft_package` can produce the existing Full-edition no-send package.

If the local WCG agent client is available, discover `draft-package` through `wcg-agent capabilities` and pass the raw package JSON on stdin for preview. Show which items are ready, missing a student-to-conversation mapping, or ambiguous. Do not guess mappings. Only after the teacher authorizes this exact package and either all items or a named subset, call `draft-package --apply` with the unchanged package, optional `itemIds`, and `FILL_DRAFT_PACKAGE:<packageId>` confirmation on stdin. Report each item as filled or needing attention. A filled item exists only in an empty WeCom composer for final teacher review; it is not sent or delivered, and the current WCG agent client cannot send automatically.

Keep stable run, plan and item IDs and the original `requestKey` in the host's private task state. After an uncertain response, read the resource by ID before retrying. Do not persist student text in scheduler configuration. A task is complete only when its returned business state is complete; `needs_attention` requires teacher action and `blocked` requires reading the current resource or correcting input.
