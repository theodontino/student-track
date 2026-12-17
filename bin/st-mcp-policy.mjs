// Explicit allowlist for the synthetic teaching workspace. New ST operations
// require a deliberate choice before being offered to either desktop host.
const reads = new Set(`
list_session_recordings get_transcript_workspace read_recording_chunk submit_recording_analysis find_annotation_terms submit_question_relations get_annotation_guide read_annotation_batch submit_annotation_candidates compare_question_budget get_teaching_outline research_question_bank get_research_context get_research_dataset list_semesters get_semester list_classes get_class list_class_groups get_class_group
list_students get_student get_student_metric_history list_sessions get_session list_session_facts
get_group_lesson get_session_group_progress get_checkpoint_assessments get_teaching_summary
list_observations list_step_inbox_sessions get_step_session_bundle get_collection_status
list_teacher_tasks get_teacher_task list_work list_plans get_plan get_plan_item get_feedback_items
list_due_commitments list_commitments get_class_rewards list_rewards get_card_history
list_question_annotations query_questions get_question_detail get_session_shortlist
get_question_matrix resolve_report_selection find_duplicate_questions get_question_lineage
get_paper_intake_ledger get_student_profile_analytics get_lesson_context prepare_lesson
get_fixed_report rc_report b5_student_work b5_class_overview
list_teaching_skills compose_teaching_skills start_skill_run get_skill_run step_skill_run
`.trim().split(/\s+/));

export function available(name) {
  return reads.has(name) || name === "plan_lesson";
}
export function permitted(body) {
  return body?.operation === "plan_lesson"
    ? ["read","preview"].includes(body.action)
    : reads.has(body?.operation);
}
