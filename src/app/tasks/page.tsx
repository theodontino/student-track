import { Suspense } from "react";
import TaskDesk from "@/features/tasks/TaskDesk";
export default function Tasks(){
  return <Suspense fallback={<p>正在读取任务…</p>}><TaskDesk/></Suspense>;
}
