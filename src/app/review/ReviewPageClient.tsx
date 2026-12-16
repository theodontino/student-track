"use client";

import { WorkContext } from "@/features/feedback/WorkContext";

import { useAiWorkflow } from "@/features/ai-workflow";
import ReviewStep from "@/features/entry/ReviewStep";

export default function ReviewPageClient({ initialDraftId }: { initialDraftId?: string }) {
  const workflow = useAiWorkflow();
  return <main className="entry-review-page st-workspace-tool">
    <WorkContext mode="review" scopeOverride={{draftId:initialDraftId}}/><ReviewStep workflow={workflow} initialDraftId={initialDraftId} /></main>;
}
