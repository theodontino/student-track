import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QuestionContent } from "@/features/questions/QuestionContent";
import type { SemanticIRResult } from "@/lib/question-bank/semantic-ir";

declare const EXAMPLE_IR: SemanticIRResult;

// A2UI 1.0, one local catalog, one root. No remote catalog resolution or actions.
type Row = { lesson: number; submitted: number };
type Surface = { version: string; createSurface: { surfaceId: string; catalogId: string } };
type Update = {
  version: string;
  updateComponents: {
    surfaceId: string;
    components: {
      id: string;
      component: string;
      rows: Row[];
    }[];
  };
};
declare const EXAMPLE_MESSAGES: [Surface, Update];

function ExampleReport({ rows }: { rows: Row[] }) {
  const [recent, setRecent] = useState(false);
  const visible = recent ? rows.slice(-2) : rows;
  return (
    <main>
      <h1>作答趋势 · 合成样例</h1>
      <label>
        <input type="checkbox" checked={recent} onChange={(e) => setRecent(e.target.checked)} />
        仅最近两课
      </label>
      <svg viewBox="0 0 300 90" role="img" aria-label={visible.map((r) => r.submitted).join(" → ")}>
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          points={visible.map((r) => r.lesson * 90 + "," + (85 - 18 * r.submitted)).join(" ")}
        />
      </svg>
      <table>
        <thead>
          <tr>
            <th>课次</th>
            <th>已交人次</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((r) => (
            <tr key={r.lesson}>
              <td>第 {r.lesson} 课</td>
              <td>{r.submitted}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <label>
        待办进度 <progress value={2} max={3} /> 2 / 3
      </label>
      <details>
        <summary>查看第 3 课题面</summary>
        <QuestionContent ir={EXAMPLE_IR} />
      </details>
    </main>
  );
}

function render() {
  const [{ createSurface }, { updateComponents }] = EXAMPLE_MESSAGES;
  const [root] = updateComponents.components;
  const supported =
    EXAMPLE_MESSAGES.every((m) => m.version === "1.0") &&
    createSurface.catalogId === "student-track:example-v1" &&
    createSurface.surfaceId === updateComponents.surfaceId &&
    updateComponents.components.length === 1 &&
    root?.id === "root" &&
    root.component === "ExampleReport" &&
    Array.isArray(root.rows) &&
    root.rows.length === 3 &&
    root.rows.every((r, i) => r.lesson === i + 1 && Number.isSafeInteger(r.submitted) && r.submitted >= 0);
  if (supported) createRoot(document.getElementById("report")!).render(<ExampleReport rows={root.rows} />);
}

if (window.parent === window) render();
else {
  // The sandbox proxy is the sole peer. No tool calls, navigation or host data access.
  const protocolVersion = "2026-01-26";
  function initialize(event: MessageEvent) {
    if (event.source !== window.parent || event.data?.jsonrpc !== "2.0" || event.data.id !== 1) return;
    window.removeEventListener("message", initialize);
    if (event.data.result?.protocolVersion !== protocolVersion) return;
    window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    render();
  }
  window.addEventListener("message", initialize);
  window.parent.postMessage(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "ui/initialize",
      params: { protocolVersion, appInfo: { name: "st-example", version: "1.0.0" }, appCapabilities: {} },
    },
    "*",
  );
}
