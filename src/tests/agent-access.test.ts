import { describe, expect, it } from "vitest";
import { agentAccessState } from "@/lib/agent-access";
import { AgentOperationSchema, agentCapabilities } from "@/lib/agent-operations";
import packageMetadata from "../../package.json";

const token = "test-agent-token-0123456789abcdef0123456789";

describe("agent operation boundary", () => {
  it("stays closed until explicitly enabled with a long token", () => {
    expect(agentAccessState(`Bearer ${token}`, { enabled: "0", token })).toBe("disabled");
    expect(agentAccessState(`Bearer ${token}`, { enabled: "1", token: "short" })).toBe("disabled");
    expect(agentAccessState(null, { enabled: "1", token })).toBe("unauthorized");
    expect(agentAccessState(`Bearer ${token}x`, { enabled: "1", token })).toBe("unauthorized");
    expect(agentAccessState(`Bearer ${token}`, { enabled: "1", token })).toBe("allowed");
  });

  it("publishes only bounded business operations and requires stable creation identity", () => {
    expect(agentCapabilities.outOfScope).toContain("send");
    expect(agentCapabilities.productVersion).toBe(packageMetadata.version);
    expect(agentCapabilities.integrations.step).toMatchObject({
      nearbyDirect: { ios: true, android: false },
      fileImport: { android: true },
      inboundContent: { classroomFacts: true, audio: true, avatars: true },
      outboundContent: { avatars: true },
    });
    expect(agentCapabilities.errorCodes.conflict).toContain("requestKey");
    expect(agentCapabilities.operations.map((operation) => operation.name)).toContain("get_plan");
    expect(agentCapabilities.operations.map((operation) => operation.name)).toEqual(expect.arrayContaining([
      "list_session_recordings",
      "process_session_recording",
      "list_student_photos",
      "review_student_photo",
      "list_wcg_student_photo_candidates",
      "import_wcg_student_photo",
    ]));
    expect(agentCapabilities.requestSchema).toHaveProperty("oneOf");
    expect(JSON.stringify(agentCapabilities.requestSchema)).toContain('"create_session"');
    expect(agentCapabilities.operations.map((operation) => operation.name).sort())
      .toEqual(AgentOperationSchema.options.map((option) => option.shape.operation.value).sort());
    expect(AgentOperationSchema.safeParse({ operation: "create_plan", runId: "run", type: "event_micro", outputRequirement: "test", generationApproach: "free" }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({ operation: "confirm_intake", runId: "run", studentIds: [] }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({ operation: "start_generation", planId: "plan" }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({ operation: "process_session_recording", recordingId: "recording" }).success).toBe(false);
    expect(AgentOperationSchema.safeParse({ operation: "process_session_recording", recordingId: "recording", teacherAcknowledgedExternalProcessing: true }).success).toBe(true);
    expect(AgentOperationSchema.safeParse({ operation: "send", planId: "plan" }).success).toBe(false);
  });
});
