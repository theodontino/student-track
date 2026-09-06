import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { normalizeAssistantRosterDate, parseAssistantRosterFiles } from "@/services/assistant-roster-import-service";

function workbookBuffer(rows: unknown[][]) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Worksheet");
  return XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

describe("assistant roster import service", () => {
  it("uses the selected session year for common month-day date formats", () => {
    expect(normalizeAssistantRosterDate("8.13", "2026-08-13")).toBe("2026-08-13");
    expect(normalizeAssistantRosterDate("08-13", "2026-08-13")).toBe("2026-08-13");
    expect(normalizeAssistantRosterDate("2026/8/13", "2026-08-13")).toBe("2026-08-13");
    expect(normalizeAssistantRosterDate("8月13日", "2026-08-13")).toBe("2026-08-13");
  });

  it("parses assistant roster rows and maps score columns to A/B/C", () => {
    const rows = parseAssistantRosterFiles([{
      name: "test-roster-single.xlsx",
      buffer: workbookBuffer([
        ["日期", "3/12/24", "", "", "课次", "1", "", "备注"],
        ["姓名", "听证课号", "班级编号", "班级", "课堂纪律1-5", "课后作业1-5", "出入门测1-5", "备注"],
        ["测试甲", "TEST-STUDENT-01", "TEST-GROUP-A", "合成班甲", "3", "/", "/", "样例记录三"],
        ["测试乙", "TEST-STUDENT-02", "TEST-GROUP-A", "合成班甲", "4", "/", "3.6", "样例记录二"],
      ]),
    }]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      name: "测试甲",
      studentId: "TEST-STUDENT-01",
      classCode: "TEST-GROUP-A",
      className: "合成班甲",
      date: "2024-03-12",
      lessonNumber: "1",
      scoreA: null,
      scoreB: 3,
      scoreC: null,
      note: "样例记录三",
    });
    expect(rows[1]).toMatchObject({
      name: "测试乙",
      scoreA: 3.6,
      scoreB: 4,
      scoreC: null,
      note: "样例记录二",
    });
  });

  it("inherits merged-like class cells and ignores empty classroom rows", () => {
    const rows = parseAssistantRosterFiles([{
      name: "test-roster-merged.xlsx",
      buffer: workbookBuffer([
        ["日期", "2024-03-12", "", "", "课次", "1"],
        ["听证课号", "姓名", "班级编号", "班级", "课堂纪律1-5", "课后作业1-5", "出入门测1-5", "备注（样例）"],
        ["TEST-STUDENT-03", "测试丙", "TEST-GROUP-B", "合成班乙", "3", "/", "/", "样例记录三"],
        ["TEST-STUDENT-04", "测试丁", "", "", "3", "/", "/", "样例记录四"],
        ["TEST-STUDENT-05", "测试戊", "", "", "", "", "", ""],
      ]),
    }]);

    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      name: "测试丁",
      classCode: "TEST-GROUP-B",
      className: "合成班乙",
      scoreB: 3,
      note: "样例记录四",
    });
  });
});
