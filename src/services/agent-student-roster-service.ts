import type { AgentOperation } from "@/lib/agent-operations";
import { prisma } from "@/lib/prisma";
import type { StudentRosterImportRow } from "@/services/student-roster-import-service";
import { commitStudentRosterWrite, previewStudentRosterWrite } from "@/services/student-roster-write-service";

export type StudentRosterAgentOperation = Extract<AgentOperation, { operation:
  "preview_student_roster_import" | "commit_student_roster_import"
}>;

function rowsFromAgent(input: StudentRosterAgentOperation): StudentRosterImportRow[] {
  return input.rows.map((row, index) => ({
    rowNumber: row.rowNumber ?? index + 1,
    studentId: row.studentNumber,
    name: row.name,
    gender: row.gender ?? "",
    classCode: row.classCode,
    className: row.className ?? "",
    subject: "",
    teacher: "",
  }));
}

export async function runAgentStudentRosterOperation(input: StudentRosterAgentOperation) {
  const rows = rowsFromAgent(input);
  if (input.operation === "preview_student_roster_import") {
    const preview = await previewStudentRosterWrite({ semesterId: input.semesterId, rows });
    return {
      operation: input.operation,
      state: preview.blocked ? "needs_attention" as const : "completed" as const,
      resource: preview,
      next: preview.blocked ? [] : ["commit_student_roster_import"],
      retryable: false,
    };
  }
  const result = await commitStudentRosterWrite({
    semesterId: input.semesterId,
    rows,
    expectedRowsFingerprint: input.expectedRowsFingerprint,
    expectedPreviewFingerprint: input.expectedPreviewFingerprint,
  });
  await prisma.systemLog.create({ data: {
    action: "agent.commit_student_roster_import",
    targetType: "Semester",
    targetId: input.semesterId,
    detail: JSON.stringify({ origin: "agent", rowCount: result.rowCount, rowsFingerprint: result.rowsFingerprint, duplicate: result.duplicate }),
  } }).catch(() => undefined);
  return {
    operation: input.operation,
    state: "completed" as const,
    resource: result,
    next: ["list_students"],
    retryable: false,
  };
}
