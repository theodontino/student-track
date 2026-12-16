import { expect, it } from "vitest";
import { lessonSeries } from "@/services/b4-ui/dashboard-reports";

const now = new Date("2026-07-20T10:00:00Z");
function answer(day: number, studentId = "test-one") {
  const date = "2026-07-" + String(day).padStart(2, "0");
  return {
    studentId, occurredAt: date, sessionId: "test-" + day, classId: "test-class", questionId: "test-q",
    submissionStatus: "submitted", classification: "independent_correct",
    session: { date, classId: "test-class", class: { name: "合成班", code: "test-class" }, code: "test-" + day },
  };
}

it("同课同题只取末次，提示正确计入分母，跨课保留，拒绝错班与未来记录", () => {
  const rows = [
    answer(1), answer(2), { ...answer(2), classification: "prompted_correct" },
    answer(2, "test-two"), { ...answer(3), classId: "test-other" }, answer(21),
    answer(4), { ...answer(4), submissionStatus: "missing", classification: "missing" },
  ];
  expect(lessonSeries(rows, now)).toMatchObject([[
    { id: "test-1", correct: 1, submitted: 1 }, { id: "test-2", correct: 1, submitted: 2, prompted: 1, incorrect: 0, unknown: 0 },
  ]]);
});

it("每个班按课次时间取最后八讲，不把不同班级并为一条线", () => {
  const other = answer(1);
  const series = lessonSeries([
    ...Array.from({ length: 10 }, (_, i) => answer(i + 1)),
    { ...other, classId: "test-b", sessionId: "test-b1", session: { ...other.session, classId: "test-b" } },
  ], now);
  expect(series.map(group => group.length)).toEqual([8, 1]);
  expect(series[0][0].id).toBe("test-3");
  expect(series[0][7].id).toBe("test-10");
});

it("作答构成单独统计未判定，未交不计入分母", () => {
  const rows = ["independent_wrong", "prompted_wrong", "unknown", "missing"].map((classification, i) => ({
    ...answer(1, "test-" + i), classification, submissionStatus: i === 3 ? "missing" : "submitted",
  }));
  expect(lessonSeries(rows, now)[0][0]).toMatchObject({
    submitted: 3, correct: 0, prompted: 0, incorrect: 2, unknown: 1,
  });
});
