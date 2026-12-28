import ReviewPageClient from "./ReviewPageClient";

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ draftId?: string }> }) {
  const { draftId } = await searchParams;
  return <ReviewPageClient initialDraftId={draftId?.trim() || undefined} />;
}
