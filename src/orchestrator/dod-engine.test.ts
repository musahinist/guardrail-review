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

  it("should detect DoD-4 violation when branch logic is added without edge-case tests", () => {
    const branchDiffWithoutEdgeTest = `
+ export function process(items: string[]) {
+   if (items.length === 0 || items === null) {
+     throw new Error("Empty items");
+   }
+ }
+ describe("process", () => { test("happy path", () => { process(["a"]); }); });
`;
    const result = validateDoDCompliance(branchDiffWithoutEdgeTest, "");
    const dod4 = result.ruleResults.find(r => r.rule.id === "DoD-4");
    expect(dod4?.status).toBe("VIOLATED");
    expect(dod4?.reason).toContain("boundary/edge-case");
  });

  it("should pass DoD-4 when edge-case tests exist for branch logic", () => {
    const branchDiffWithEdgeTest = `
+ export function process(items: string[]) {
+   if (items.length === 0 || items === null) {
+     throw new Error("Empty items");
+   }
+ }
+ describe("process", () => {
+   test("handles empty array or null boundary", () => { expect(() => process([])).toThrow(); });
+ });
`;
    const result = validateDoDCompliance(branchDiffWithEdgeTest, "");
    const dod4 = result.ruleResults.find(r => r.rule.id === "DoD-4");
    expect(dod4?.status).toBe("PASSED");
  });

  it("should detect DoD-4 violation when tests exist but lack edge-case keywords", () => {
    const diffWithTestsNoEdge = `
+ export function process(items: string[]) {
+   if (items.length === 0 || items === null) {
+     throw new Error("Generic failure");
+   }
+ }
+ describe("process", () => {
+   test("basic case", () => { expect(process(["a"])).toBeUndefined(); });
+ });
`;
    const result = validateDoDCompliance(diffWithTestsNoEdge, "");
    const dod4 = result.ruleResults.find(r => r.rule.id === "DoD-4");
    expect(dod4?.status).toBe("VIOLATED");
    expect(dod4?.reason).toContain("boundary/edge-case");
  });
});
