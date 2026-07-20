import { describe, it, expect } from "vitest";
import { validateDoDCompliance, DEFAULT_DOD_RULES } from "./dod-engine.js";

describe("Definition of Done (DoD) Engine", () => {
  it("should have 5 core DoD rules configured", () => {
    expect(DEFAULT_DOD_RULES.length).toBe(5);
    expect(DEFAULT_DOD_RULES.map(r => r.id)).toEqual(["DoD-1", "DoD-2", "DoD-3", "DoD-4", "DoD-5"]);
  });

  it("should pass compliance check for clean code without violations", () => {
    const cleanDiff = `
+ export function add(a: number, b: number): number {
+   return a + b;
+ }
+ describe("add", () => { test("adds numbers", () => { expect(add(1, 2)).toBe(3); }); });
`;
    const result = validateDoDCompliance(cleanDiff, "Code is clean. No issues found.");
    expect(result.overallStatus).toBe("PASSED");
    expect(result.ruleResults.every(r => r.status === "PASSED")).toBe(true);
  });

  it("should detect DoD-1 violation for empty catch block in diff", () => {
    const emptyCatchDiff = `
+ try {
+   doSomething();
+ } catch (e) { }
`;
    const result = validateDoDCompliance(emptyCatchDiff, "");
    expect(result.ruleResults.find(r => r.rule.id === "DoD-1")?.status).toBe("VIOLATED");
  });

  it("should detect DoD-3 violation for unclosed process allocation", () => {
    const unclosedDiff = `
+ const proc = spawn("node", ["script.js"]);
`;
    const result = validateDoDCompliance(unclosedDiff, "");
    expect(result.ruleResults.find(r => r.rule.id === "DoD-3")?.status).toBe("VIOLATED");
  });
});
