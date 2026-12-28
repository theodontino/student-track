import { describe, expect, it } from "vitest";
import { privacyFindings } from "../../scripts/privacy-rules";

describe("roster data in tracked text", () => {
  const fixture = "src/tests/example.test.ts";
  it("detects class and student identifiers without returning the matched value", () => {
    for (const length of [5, 9]) {
      const value = "UH" + "0".repeat(length);
      const findings = privacyFindings(fixture, JSON.stringify({ value }));
      expect(findings).toContain("roster identifier");
      expect(findings.join(" ")).not.toContain(value);
    }
  });
  it("accepts synthetic roster data", () => {
    expect(privacyFindings(fixture, "TEST-GROUP-A TEST-STUDENT-01")).toEqual([]);
  });
});
