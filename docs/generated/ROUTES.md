# API 路由

> 自动生成，请勿手动修改。来源：`src/app/api/**/route.ts`。

| 路由 | 方法 |
|---|---|
| `/api/agent/v1` | `GET`, `POST` |
| `/api/alerts` | `GET` |
| `/api/attendance` | `GET`, `PUT` |
| `/api/b4/approvals` | `GET`, `POST` |
| `/api/b4/assessments` | `DELETE`, `GET`, `POST` |
| `/api/b4/business` | `GET`, `POST` |
| `/api/b4/dashboard` | `GET` |
| `/api/b4/ledgers` | `GET`, `POST` |
| `/api/b4/lesson-prep/actions` | `GET`, `POST` |
| `/api/b4/lesson-prep/preview` | `GET`, `POST` |
| `/api/b4/reports/query` | `POST` |
| `/api/b4/ui-protocol` | `GET`, `POST` |
| `/api/b4/workspace/state` | `GET`, `POST` |
| `/api/class-groups/[id]/lessons` | `POST` |
| `/api/class-groups/[id]` | `DELETE`, `PUT` |
| `/api/classes/[id]/restore` | `POST` |
| `/api/classes/[id]` | `DELETE`, `GET`, `PUT` |
| `/api/classes/[id]/step-roster` | `GET` |
| `/api/diarize/tasks/[id]/retry` | `POST` |
| `/api/diarize/tasks/[id]` | `DELETE`, `GET` |
| `/api/diarize/tasks` | `GET`, `POST` |
| `/api/export` | `POST` |
| `/api/feedback/assessment-pdf` | `POST` |
| `/api/feedback/assistant-roster` | `POST` |
| `/api/feedback/intake/group-scan` | `POST` |
| `/api/feedback/intake/group-upload` | `POST` |
| `/api/feedback/intake/runs/[id]` | `GET`, `POST` |
| `/api/feedback/intake/scan` | `POST` |
| `/api/feedback/intake/upload` | `POST` |
| `/api/feedback/script-library` | `GET`, `POST` |
| `/api/feedback/script-library/template` | `GET` |
| `/api/group-lessons/[id]/common-material` | `PUT` |
| `/api/group-lessons/[id]/confirm` | `POST` |
| `/api/group-lessons/[id]` | `DELETE`, `POST`, `PUT` |
| `/api/group-lessons/[id]/sessions` | `DELETE`, `POST` |
| `/api/input/parse` | `POST` |
| `/api/integrations/wecomcatch/v1/directory` | `GET` |
| `/api/integrations/wecomcatch/v1/student-photos` | `GET`, `POST` |
| `/api/question-assets/[id]/content` | `GET` |
| `/api/questions/[id]/annotations` | `GET`, `POST` |
| `/api/questions/[id]` | `GET` |
| `/api/questions/batches/[id]` | `GET`, `POST` |
| `/api/questions/batches` | `GET`, `POST` |
| `/api/questions/capture` | `POST` |
| `/api/questions/duplicates` | `GET`, `POST` |
| `/api/questions/library` | `GET`, `POST` |
| `/api/questions/library/word` | `POST` |
| `/api/questions/materials/[id]` | `GET`, `POST` |
| `/api/questions/materials` | `GET`, `POST` |
| `/api/questions/matrix` | `GET` |
| `/api/questions/network` | `GET`, `POST` |
| `/api/questions/paper-assets` | `GET`, `POST` |
| `/api/questions` | `GET` |
| `/api/questions/selections/[id]` | `GET` |
| `/api/questions/selections` | `GET`, `POST` |
| `/api/questions/shortlist` | `DELETE`, `GET`, `POST` |
| `/api/questions/shortlist/word` | `POST` |
| `/api/quick-score` | `GET`, `POST` |
| `/api/recordings/[id]/process` | `POST` |
| `/api/recordings/[id]` | `GET` |
| `/api/recycle-bin/impact` | `GET` |
| `/api/recycle-bin/purge-expired` | `POST` |
| `/api/recycle-bin` | `GET` |
| `/api/report/daily` | `POST` |
| `/api/report/feedback-context` | `GET` |
| `/api/report/feedback-plan-batches/[id]` | `GET`, `PATCH`, `POST` |
| `/api/report/feedback-plan-batches` | `GET`, `POST` |
| `/api/report/feedback-plans/[id]/attachments` | `DELETE`, `POST` |
| `/api/report/feedback-plans/[id]` | `DELETE`, `GET`, `PATCH`, `POST` |
| `/api/report/feedback-plans` | `GET`, `POST` |
| `/api/report/feedback-plans/task/[id]` | `PATCH` |
| `/api/report/teaching-summary` | `GET`, `POST` |
| `/api/reports/fixed` | `GET`, `POST` |
| `/api/reports/views/[id]` | `DELETE`, `GET` |
| `/api/reports/views` | `GET`, `POST` |
| `/api/review` | `GET`, `POST` |
| `/api/semesters/[id]/class-groups` | `GET`, `POST` |
| `/api/semesters/[id]/classes` | `GET`, `POST` |
| `/api/semesters/[id]/restore` | `POST` |
| `/api/semesters/[id]` | `DELETE`, `GET`, `PUT` |
| `/api/semesters/[id]/session` | `DELETE`, `GET`, `POST` |
| `/api/semesters` | `GET`, `POST` |
| `/api/sessions/[id]/assessments` | `GET`, `POST`, `PUT` |
| `/api/sessions/[id]/assistant-roster-template` | `GET` |
| `/api/sessions/[id]/common-material` | `GET`, `PUT` |
| `/api/sessions/[id]/configuration` | `PATCH` |
| `/api/sessions/[id]/facts` | `DELETE`, `GET` |
| `/api/sessions/[id]/group-progress` | `GET`, `PUT` |
| `/api/sessions/[id]/recordings` | `GET` |
| `/api/sessions/[id]/transcript` | `GET`, `PATCH`, `POST` |
| `/api/sessions` | `GET` |
| `/api/settings/llm` | `DELETE`, `GET`, `PATCH`, `POST`, `PUT` |
| `/api/step-bridge/host/audio` | `POST` |
| `/api/step-bridge/host/avatars` | `POST` |
| `/api/step-bridge/host/control` | `GET`, `POST` |
| `/api/step-bridge/host/outgoing` | `GET`, `POST` |
| `/api/step-bridge/host/photos` | `POST` |
| `/api/step-bridge/host/receipts` | `GET` |
| `/api/step-bridge/host/results` | `POST` |
| `/api/step-bridge/inbox/[sessionId]` | `GET` |
| `/api/step-bridge/inbox` | `GET` |
| `/api/step-bridge/sessions/[id]/preset` | `GET`, `POST` |
| `/api/step-bridge/status` | `GET`, `POST` |
| `/api/step-bridge/transfers/[id]` | `GET` |
| `/api/step-bridge/usb/pull` | `POST` |
| `/api/step-bridge/usb/push` | `POST` |
| `/api/students/[id]/communication-preference/candidates/[candidateId]` | `PATCH` |
| `/api/students/[id]/communication-preference` | `GET`, `POST` |
| `/api/students/[id]/enrollment` | `PATCH` |
| `/api/students/[id]/history` | `GET` |
| `/api/students/[id]/photos/[photoId]/review` | `POST` |
| `/api/students/[id]/photos` | `GET`, `POST` |
| `/api/students/[id]/profile-analytics` | `GET`, `POST` |
| `/api/students/[id]` | `DELETE`, `GET`, `PUT` |
| `/api/students/[id]/status` | `PATCH` |
| `/api/students/import` | `POST` |
| `/api/students` | `GET`, `POST` |
| `/api/system/archive` | `POST` |
| `/api/system/diagnostics/export` | `GET` |
| `/api/system/llm-cache` | `DELETE`, `GET` |
| `/api/system/local-tools` | `GET` |
| `/api/system/logs` | `GET` |
| `/api/system/mcp` | `GET`, `POST` |
| `/api/tasks` | `GET` |
| `/api/teacher-observations/[id]` | `PATCH` |
| `/api/teacher-observations` | `GET` |
| `/api/teacher-tasks` | `GET` |
| `/api/teaching-memory` | `GET`, `PATCH`, `POST` |
| `/api/teaching/documents` | `GET`, `POST` |
| `/api/teaching/skill-runs` | `GET`, `POST` |
| `/api/teaching/skills` | `GET`, `POST` |
| `/api/v1/system/health` | `GET` |
| `/api/wecom/handoff/[id]` | `GET`, `PATCH` |
| `/api/wecom/handoff/alignment-recovery` | `GET`, `POST` |
| `/api/wecom/handoff/batch-retry` | `POST` |
| `/api/wecom/handoff/receipt-repair` | `GET`, `POST` |
| `/api/wecom/handoff` | `GET`, `POST` |
| `/api/wecom/review-drafts/accept-confidence` | `POST` |
| `/api/wecom/review-drafts/bulk` | `POST` |
| `/api/wecom/review-drafts/preview` | `POST` |
| `/api/wecom/review-drafts/preview/status` | `GET`, `POST` |
| `/api/wecom/review-drafts` | `GET`, `PATCH`, `POST` |
