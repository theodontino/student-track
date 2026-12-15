import { parseReportDefinition, type ReportDefinition } from "@/lib/b4-ui/catalog";
import { REGISTERED_UI_ACTIONS } from "@/services/b4-ui/report-query-registry";

export const AGENT_UI_CATALOG_VERSION = "st-b4-v1" as const;
export const AGENT_UI_COMPONENT_KINDS = [
  "metric_card",
  "alert_banner",
  "data_table",
  "question_preview",
  "dimension_group",
  "event_timeline",
] as const;

export type AgentHostSurface = "web_dashboard" | "mcp_apps" | "markdown_chat" | "cli_json";

export interface AgentUiHostCapabilities {
  protocolVersion: typeof AGENT_UI_CATALOG_VERSION;
  allowedComponentKinds: readonly string[];
  registeredQueries: readonly string[];
  registeredActions: Record<string, { requiresTeacherConfirm: boolean }>;
  supportedSurfaces: readonly AgentHostSurface[];
  safetyInvariants: {
    noArbitraryCodeExecution: true;
    teacherOnlyFormalApproval: true;
    noAutoExternalSend: true;
    wcgNoSendOnly: true;
  };
}

export function getAgentUiProtocolManifest(): AgentUiHostCapabilities {
  return {
    protocolVersion: AGENT_UI_CATALOG_VERSION,
    allowedComponentKinds: AGENT_UI_COMPONENT_KINDS,
    registeredQueries: [
      "b4.metrics.overview",
      "b4.pop.student_live",
      "b4.question_bank.selection_to_lesson",
    ],
    registeredActions: REGISTERED_UI_ACTIONS,
    supportedSurfaces: ["web_dashboard", "mcp_apps", "markdown_chat", "cli_json"],
    safetyInvariants: {
      noArbitraryCodeExecution: true,
      teacherOnlyFormalApproval: true,
      noAutoExternalSend: true,
      wcgNoSendOnly: true,
    },
  };
}

/**
 * Deterministic Markdown degradation renderer for text-only Agent hosts (CLI / chat without MCP Apps).
 * Validates against the st-b4-v1 allowlist before rendering and never leaks hidden answers.
 */
export function renderReportDefinitionToMarkdown(rawDefinition: unknown): {
  ok: true;
  markdown: string;
} | {
  ok: false;
  error: string;
} {
  const parsed = parseReportDefinition(rawDefinition);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const def: ReportDefinition = parsed.value;
  const lines: string[] = [`### ${def.title}`];
  lines.push(`> 模式：${def.mode} · 布局：${def.layoutSize}`);
  lines.push("");

  for (const comp of def.components) {
    switch (comp.kind) {
      case "metric_card": {
        const displayVal = comp.status === "ok" && comp.value !== null ? String(comp.value) : "未知";
        lines.push(`- **${comp.label}**: ${displayVal}${comp.hint ? ` (${comp.hint})` : ""}`);
        break;
      }
      case "alert_banner": {
        lines.push(`> [${comp.tone.toUpperCase()}] ${comp.message}`);
        break;
      }
      case "data_table": {
        lines.push(`#### ${comp.title}`);
        const headers = comp.columns.map((c) => c.label);
        lines.push(`| ${headers.join(" | ")} |`);
        lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
        for (const row of comp.rows.slice(0, 20)) {
          const vals = comp.columns.map((c) => {
            const v = row[c.key];
            return v === null || v === undefined ? "—" : String(v).replace(/\|/g, "\\|");
          });
          lines.push(`| ${vals.join(" | ")} |`);
        }
        lines.push("");
        break;
      }
      case "question_preview": {
        lines.push(`- **题目 ${comp.questionId}**: ${comp.stem}`);
        break;
      }
      case "dimension_group": {
        lines.push(`#### ${comp.title}`);
        for (const item of comp.items) {
          const val =
            item.status === "published" && item.score !== null
              ? `${item.score}`
              : item.status === "not_started"
                ? "0 (未开始)"
                : "未知";
          lines.push(`- ${item.label}: ${val} (证据 ${item.evidenceCount})`);
        }
        lines.push("");
        break;
      }
      case "event_timeline": {
        lines.push(`#### ${comp.title}`);
        for (const ev of comp.events.slice(0, 15)) {
          lines.push(`- [${ev.occurredLabel}] ${ev.title} (${ev.dimensionLabel})`);
        }
        lines.push("");
        break;
      }
      default: {
        lines.push(`- [组件 ${(comp as { kind: string }).kind}]`);
      }
    }
  }

  if (def.actionRefs.length > 0) {
    lines.push("#### 可用后续动作（受服务端权限与教师确认门禁约束）");
    for (const act of def.actionRefs) {
      const gate = REGISTERED_UI_ACTIONS[act.actionId];
      lines.push(
        `- ${act.label} (\`${act.actionId}\`${gate?.requiresTeacherConfirm ? " · 需教师确认" : ""})`,
      );
    }
  }

  return { ok: true, markdown: lines.join("\n") };
}
