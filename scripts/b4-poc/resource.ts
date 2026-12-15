import { buildSync } from "esbuild";
import { questionIR } from "./question";

export const uri = "ui://st-example/report.html";
export const mimeType = "text/html;profile=mcp-app";
export const fallback =
  "合成示例 · 三课已交 2 → 3 → 4，待办 2/3。ST 入口 http://127.0.0.1:3000/questions 。可复制任务：核对第 3 课题面并补齐缺图。";

const surfaceId = "example";
const messages = [
  { version: "1.0", createSurface: { surfaceId, catalogId: "student-track:example-v1" } },
  {
    version: "1.0",
    updateComponents: {
      surfaceId,
      components: [
        {
          id: "root",
          component: "ExampleReport",
          rows: [2, 3, 4].map((submitted, i) => ({ lesson: i + 1, submitted })),
        },
      ],
    },
  },
];

// Build only the fixed fixture. Neither model text nor production rows enter this bundle.
export function resource() {
  const js = buildSync({
    entryPoints: ["scripts/b4-poc/report.tsx"],
    bundle: true,
    write: false,
    minify: true,
    platform: "browser",
    jsx: "automatic",
    define: { EXAMPLE_IR: JSON.stringify(questionIR), EXAMPLE_MESSAGES: JSON.stringify(messages) },
  }).outputFiles[0].text;
  const text = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:16px/1.6 system-ui;margin:1rem;overflow-wrap:anywhere}main{max-width:32rem;margin:auto}h1{font-size:1.2rem}svg{display:block;width:100%;color:teal}table{width:100%;margin:1rem 0;border-collapse:collapse}td,th{text-align:left;border-bottom:1px solid #8886}summary{cursor:pointer;margin-top:1rem}p{white-space:pre-wrap}</style>
<div id="report">${fallback}</div><script>${js.replace(/<\/script/gi, "<\\/script")}</script></html>`;
  return { uri, mimeType, text, _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } } };
}
