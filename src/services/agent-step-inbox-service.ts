import type { AgentOperation } from "@/lib/agent-operations";
import { getStepSessionBundle, listStepInboxSessions } from "@/services/step-inbox-service";
import {
  getAndroidUsbStatus,
  pullAndIngestAndroidUsb,
  pushPresetToAndroidUsb,
} from "@/services/step-usb-ingest-service";

export type AgentStepInboxOperation = Extract<
  AgentOperation,
  {
    operation:
      | "step_usb_status"
      | "step_usb_pull_and_ingest"
      | "step_usb_push_preset"
      | "list_step_inbox_sessions"
      | "get_step_session_bundle";
  }
>;

export async function runAgentStepInboxOperation(input: AgentStepInboxOperation) {
  switch (input.operation) {
    case "step_usb_status":
      return {
        state: "completed" as const,
        resource: { kind: "step_usb_status" as const, usb: getAndroidUsbStatus() },
        next: ["step_usb_pull_and_ingest", "list_step_inbox_sessions"],
      };
    case "step_usb_pull_and_ingest": {
      const result = await pullAndIngestAndroidUsb({
        date: input.date,
        targetSessionId: input.targetSessionId,
      });
      return {
        state: "completed" as const,
        resource: { kind: "step_usb_ingest" as const, ...result },
        next: ["list_step_inbox_sessions", "get_step_session_bundle", "list_drafts"],
      };
    }
    case "step_usb_push_preset": {
      const result = await pushPresetToAndroidUsb(input.sessionId);
      return {
        state: "completed" as const,
        resource: { kind: "step_usb_push" as const, ...result },
        next: ["step_usb_status", "list_step_inbox_sessions"],
      };
    }
    case "list_step_inbox_sessions": {
      const sessions = await listStepInboxSessions({
        limit: input.limit,
        semesterId: input.semesterId,
      });
      return {
        state: "completed" as const,
        resource: { kind: "step_inbox_sessions" as const, items: sessions },
        next: ["get_step_session_bundle", "step_usb_pull_and_ingest"],
      };
    }
    case "get_step_session_bundle": {
      const bundle = await getStepSessionBundle(input.sessionId);
      return {
        state: "completed" as const,
        resource: { kind: "step_session_bundle" as const, bundle },
        next: ["get_draft", "list_session_recordings", "process_session_recording"],
      };
    }
  }
}
