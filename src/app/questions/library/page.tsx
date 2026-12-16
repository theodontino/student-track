import PaperLibrary from "@/features/questions/PaperLibrary";

export default async function QuestionLibraryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, entry);
  }
  return <PaperLibrary key={params.toString()} initialQuery={params.toString()} />;
}
