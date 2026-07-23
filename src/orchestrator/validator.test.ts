import { describe, it, expect } from "vitest";
import { parseDiffHunkRanges, isLineInDiffBounds, validateFindingBounds } from "./validator.js";

describe("validator (Mediated Validation Protocol)", () => {
  const sampleDiff = `diff --git a/src/orchestrator/cluster.ts b/src/orchestrator/cluster.ts
index 1234567..89abcdef 100644
--- a/src/orchestrator/cluster.ts
+++ b/src/orchestrator/cluster.ts
@@ -20,5 +25,10 @@ export function testFunc() {
-  console.log("old");
+  console.log("new");
+  return true;
 }
`;

  it("should parse diff hunk ranges correctly", () => {
    const ranges = parseDiffHunkRanges(sampleDiff);
    expect(ranges).toHaveLength(1);
    expect(ranges[0].file).toBe("src/orchestrator/cluster.ts");
    expect(ranges[0].startLine).toBe(25);
    expect(ranges[0].endLine).toBe(34);
  });

  it("should validate line bounds within diff hunks", () => {
    const ranges = parseDiffHunkRanges(sampleDiff);
    expect(isLineInDiffBounds("src/orchestrator/cluster.ts", 27, ranges)).toBe(true);
    expect(isLineInDiffBounds("src/orchestrator/cluster.ts", 100, ranges)).toBe(false);
    expect(isLineInDiffBounds("src/other/file.ts", 27, ranges)).toBe(false);
  });

  it("should filter out hallucinated finding lines outside diff bounds", () => {
    const reportText = `
### Finding 1
* **File:** src/orchestrator/cluster.ts:27 - Valid change inside diff hunk.
* **File:** src/orchestrator/cluster.ts:150 - Out of bounds hallucinated line!
`;

    const validated = validateFindingBounds(sampleDiff, reportText);
    expect(validated).toContain("src/orchestrator/cluster.ts:27");
    expect(validated).not.toContain("src/orchestrator/cluster.ts:150");
  });
});
