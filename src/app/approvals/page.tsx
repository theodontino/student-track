import { Suspense } from "react";
import { DomainWorkspace } from "@/features/b4-ui/DomainWorkspace";

export default function Page() {
  return <Suspense fallback={<p>加载中…</p>}><DomainWorkspace domain="approvals"/></Suspense>;
}
