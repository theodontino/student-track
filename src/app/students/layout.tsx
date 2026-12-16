import { Suspense } from "react";
import StudentsWorkspace from "@/features/students/StudentsWorkspace";

export default function StudentsLayout({ children }: { children: React.ReactNode }) {
  return <><Suspense fallback={null}><StudentsWorkspace /></Suspense>{children}</>;
}
